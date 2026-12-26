import { Buffer } from "node:buffer";
import { expectRestoreStarted } from "../notice-ledger/notice-fixture";
import type { NotificationIntent } from "../../contracts/p2-shared-runtime.types";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { DecodedMaterial, Operation, XmlElement } from "../../contracts/p1-parser-boundary.types";
import type { WeatherTimeseriesCompoundField, WeatherTimeseriesValue, WeatherTimeseriesSnapshot, WeatherTimeseriesSubject, WeatherTimeseriesUnitState } from "../../contracts/p2-weather-timeseries-unit.types";
import { inspect } from "../../src/domains/weather-timeseries/weather-timeseries";
import { INPUT_BOUNDARY_MAX_BYTES, LOSS_TALLY_MAX_BYTES, UNREADABLE_CARDS_MAX_BYTES, serializedEnvelope } from "../../src/checkpoint/checkpoint";
import { decodeMaterial } from "../../src/decode-material/decode-material"; import { leafValues } from "../../src/decode-material/xml-read";
import { ingestXmlData } from "../../src/ingress/ingress";
import { callsWith } from "../unit-table/linked-calls";
import { deliveryGrowth } from "../../src/notification-delivery/delivery-growth";
import { PENDING_MARK_BYTES } from "../../src/units/expiry";
import { unreadableMarkBytes } from "../../src/units/unreadable";
import { withLongestMarks } from "../unreadable-mark/longest-mark";
import { checkpointResultOwner, initialUnits, intentUpdateOwner, receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { linkedUnitCodecs, linkedUnitTable, nodeCheckpointFileSystem } from "../../src/runtime/composition-root";
import { reduceWeatherTimeseriesUnit, timeseriesPublicSubject, toWeatherTimeseriesView, weatherTimeseriesDetail, weatherTimeseriesUnitCodec } from "../../src/units/weather-timeseries/weather-timeseries-unit";
import { fixtureDriver, fixtureState, ownerFixture, recordingNotificationAdapter } from "../checkpoint-shutdown/runtime-fixture";
import { decode, projected, projectionInput, received, startup, step } from "../snapshot-sse/projection-fixture";
import { projectSnapshot } from "../../src/view-projector/view-projector";
import { envelope, harnessedRoot, seeded, startHarness, submit } from "../execution-split/owner-harness";
import type { Harness } from "../execution-split/owner-harness";

const DATE = Date.parse("2026-06-05T17:00:00+09:00");
const clock = (wallTimeMs = DATE, monotonicMs = 1) => ({ wallTimeMs, monotonicMs });
function empty(): WeatherTimeseriesUnitState {
  return initialUnits["U-F"];
}
function fixtureBody(name: string, transform: (xml: string) => string = (xml) => xml, operation: Operation = "normal"): Buffer {
  const xml = transform(readFileSync(`test/fixtures/${name}.xml`, "utf8"));
  return Buffer.from(operation === "normal" ? xml : xml.replace("<Status>通常</Status>",
    `<Status>${operation === "training" ? "訓練" : "試験"}</Status>`));
}
function fixture(name: string, transform: (xml: string) => string = (xml) => xml, operation: Operation = "normal"): DecodedMaterial {
  const body = fixtureBody(name, transform, operation);
  const entered = ingestXmlData({ inputId: name, inputSequence: 1, receivedAt: DATE, origin: "replay", kind: "replay",
    body, headType: "VPWP50" });
  if (entered.kind !== "accepted") throw new Error(entered.diagnostic.reason);
  const decoded = decodeMaterial(entered.item);
  if (decoded.kind !== "decoded") throw new Error(decoded.diagnostic.reason);
  return decoded.material;
}
const unknown = "81_03_01_260605_VPWP50_unknown_code";
const cancel = "81_04_01_260605_VPWP50_cancel";
function receive(state: WeatherTimeseriesUnitState, material: DecodedMaterial, wallTimeMs = DATE) {
  return reduceWeatherTimeseriesUnit(state, { kind: "receive", material, clock: clock(wallTimeMs) });
}
function first(state: WeatherTimeseriesUnitState): WeatherTimeseriesSubject { return state.subjects[0]; }
// U-F の器（33,565,184）と、印の無い active の subject ごとの期限切れの保留の印の予約（P3-EF-AC10 (5)）。targetBytes は予約込みの計量。
const LIMIT = weatherTimeseriesUnitCodec.maxEnvelopeBytes!;
const marksOf = (state: Pick<WeatherTimeseriesUnitState, "subjects">) =>
  PENDING_MARK_BYTES * state.subjects.filter((item) => item.effective === "active" && item.expiryPending !== true).length;
function inflated(state: WeatherTimeseriesUnitState, targetBytes: number): WeatherTimeseriesUnitState {
  const item = first(state), at = item.areas[0].name!;
  const payload = weatherTimeseriesUnitCodec.encode(state);
  const base = serializedEnvelope({ schemaVersion: state.schemaVersion, unit: "U-F", generation: 0,
    capturedAt: 0, payload, sha256: "0".repeat(64) }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + marksOf(state);
  const added = targetBytes - base;
  if (added < 0) throw new Error("target is below base size");
  return { ...state, subjects: state.subjects.map((subject, position) => position === 0
    ? { ...subject, strings: subject.strings.map((value, index) => index === at ? value + "x".repeat(added) : value) }
    : subject) };
}

// T03/AC04: an XML oracle keys values by the contract's logical ID, independently of table indexes.
function xmlMeaning(material: DecodedMaterial): string[] {
  const children = (node: XmlElement, name?: string): XmlElement[] => node.children.filter((child): child is XmlElement =>
    child.kind === "element" && (name == null || child.name === name));
  const raw = (node: XmlElement): string => node.children.filter((child) => child.kind === "text").map((child) => child.value).join("");
  const text = (node: XmlElement, name: string): string | null => {
    const child = children(node, name)[0]; return child == null ? null : raw(child);
  };
  const attr = (node: XmlElement, name: string) => node.attributes.find((item) => item.name === name)?.value ?? null;
  const fields = (node: XmlElement): unknown[] => children(node).map((child) =>
    [child.name, child.attributes, children(child).length === 0 ? raw(child) : fields(child)]);
  const result: string[] = [];
  children(children(material.xml, "Body")[0], "MeteorologicalInfos").forEach((infos, infoPosition) => {
    children(infos, "TimeSeriesInfo").forEach((series, seriesPosition) => {
      const times = children(children(series, "TimeDefines")[0], "TimeDefine");
      for (const item of children(series, "Item")) {
        const area = children(item, "Area")[0];
        for (const kind of children(item, "Kind")) for (const property of children(kind, "Property")) {
          const visit = (parent: XmlElement, placement: string, local: readonly unknown[] | null) => {
            for (const value of children(parent)) {
              const ref = attr(value, "refID");
              if (ref == null) continue;
              const time = times.find((time) => attr(time, "timeId") === ref)!;
              const date = children(kind, "DateTime")[0];
              result.push(JSON.stringify([[infoPosition, seriesPosition, text(area, "Code"), text(property, "Type"),
                placement, local, value.name, attr(value, "type"), ref],
              [text(area, "Name"), text(kind, "Status"), date == null ? null : raw(date), date == null ? null : attr(date, "type"),
                text(time, "DateTime"), text(time, "Duration"), text(time, "Name")],
              value.attributes.filter((item) => !["refID", "type"].includes(item.name)).map((item) => [item.name, item.value]),
              value.name === "Significancy" ? [text(value, "Name"), text(value, "Code")]
                : ["PeakTime", "CriteriaPeriod"].includes(value.name) ? fields(value) : raw(value)]));
            }
          };
          visit(property, "Property", null);
          for (const part of children(property).filter((part) => part.name.endsWith("Part"))) {
            for (const base of children(part, "Base")) {
              visit(base, part.name + "/Base", null);
              children(base, "Local").forEach((local, position) => {
                const areaName = children(local, "AreaName")[0];
                const identity = [text(local, "Code"), areaName == null ? null : attr(areaName, "code"),
                  text(local, "AreaName"), text(local, "Name")];
                visit(local, part.name + "/Base/Local", [...identity,
                  identity.every((value) => value == null || value === "") ? position : null]);
              });
            }
          }
        }
      }
    });
  });
  return result.sort();
}
function storedMeaning(snapshot: WeatherTimeseriesSnapshot): string[] {
  const text = (index: number | null) => index == null ? null : snapshot.strings[index];
  const fields = (values: readonly WeatherTimeseriesCompoundField[]): unknown[] => values.map((field) =>
    [field.name, field.attributes, Array.isArray(field.value) ? fields(field.value) : raw(field.value as WeatherTimeseriesValue)]);
  const raw = (value: WeatherTimeseriesValue): unknown => value.kind === "significancy" ? [raw(value.name), raw(value.code)]
    : value.kind === "peakTime" || value.kind === "criteriaPeriod" ? fields(value.fields) : "raw" in value ? value.raw : null;
  return snapshot.periods.map((row) => {
    const series = snapshot.series[row[0]], area = snapshot.areas[row[1]], kind = snapshot.kinds[row[2]],
      time = series.timeDefines[row[8]], local = row[5] == null ? null : snapshot.locals[row[5]];
    return JSON.stringify([[series.meteorologicalInfosPosition, series.timeSeriesInfoPosition, text(area.code), text(row[3]),
      text(row[4]), local == null ? null : [text(local.code), text(local.areaNameCode), text(local.areaName), text(local.name), local.anonymousPosition],
      text(row[6]), text(row[7]), text(time.timeId)],
    [text(area.name), text(kind.status), text(kind.dateTimeRaw), text(kind.dateTimeType), text(time.dateTimeRaw), text(time.durationRaw), text(time.name)],
    snapshot.attributes[row[9]].map(([name, value]) => [text(name), text(value)]), raw(snapshot.values[row[10]])]);
  }).sort();
}

// T03: independently reindex every string reference to detect cross-snapshot index assumptions.
function reordered(snapshot: WeatherTimeseriesSnapshot): WeatherTimeseriesSnapshot {
  const index = (at: number): number => snapshot.strings.length - 1 - at;
  const optional = (at: number | null): number | null => at == null ? null : index(at);
  return { ...snapshot, strings: [...snapshot.strings].reverse(),
    attributes: snapshot.attributes.map((pairs) => pairs.map(([a, b]) => [index(a), index(b)])),
    series: snapshot.series.map((series) => ({ ...series, timeDefines: series.timeDefines.map((time) => ({ ...time,
      timeId: index(time.timeId), dateTimeRaw: index(time.dateTimeRaw), durationRaw: index(time.durationRaw), name: optional(time.name) })) })),
    areas: snapshot.areas.map((area) => ({ code: index(area.code), name: optional(area.name) })),
    locals: snapshot.locals.map((local) => ({ ...local, code: optional(local.code), areaNameCode: optional(local.areaNameCode),
      areaName: optional(local.areaName), name: optional(local.name) })),
    kinds: snapshot.kinds.map((kind) => ({ status: optional(kind.status), dateTimeRaw: optional(kind.dateTimeRaw), dateTimeType: optional(kind.dateTimeType) })),
    periods: snapshot.periods.map((row) => [row[0], row[1], row[2], index(row[3]), index(row[4]), row[5],
      index(row[6]), optional(row[7]), row[8], row[9], row[10]]) };
}

describe("P2-A6 weather timeseries", () => {
  it("A8-COST regression: real A6 delivery updates reuse subject deadlines without reading elements", () => {
    const active = receive(empty(), fixture(unknown)).state;
    const seed = first(active);
    let reads = 0;
    const subjects = new Proxy(Array.from({ length: 512 }, (_, index) => ({ ...seed, subject: `normal/VPWP50/${index}` })), {
      get(target, key, receiver) { if (typeof key === "string" && /^\d+$/.test(key)) reads++; return Reflect.get(target, key, receiver); },
    });
    const notice = { unit: "U-F", id: "delivery", disposition: "pending", expiresAt: DATE + 1_000,
      subject: seed.subject, operation: "normal", channel: "desktop", transition: "activated", source: seed.source!,
      payload: {}, createdAt: DATE, nextAttemptAt: DATE, attempts: 0, configRevision: "test", lastAttempt: null, replayed: false, priorityGroup: "other" as const } as const;
    const ready = reduceWeatherTimeseriesUnit({ ...active, subjects, intents: [notice] },
      { kind: "deadline", clock: clock() });
    reads = 0;
    const delivered = reduceWeatherTimeseriesUnit(ready.state, { kind: "intentUpdate", clock: clock(DATE + 1),
      intentUpdate: { ...notice, attempts: 1, nextAttemptAt: DATE + 1, disposition: "delivered", lossReason: null } });
    // P3-NL-AC05 (1): 終端の intent は intents から外れ、次の期限は subject の期限（cache）に戻る。
    expect(delivered.state.intents).toEqual([]);
    expect(delivered.nextDeadline?.wallTimeMs).toBeGreaterThan(DATE + 1_000);
    expect(delivered.displayChanges).toEqual([]);
    expect(reads).toBe(0);
  });
  it("A8-COST regression: an intent-only expiry keeps subjects and their cached deadline without reading elements", () => {
    const active = receive(empty(), fixture(unknown)).state;
    const seed = first(active);
    let reads = 0;
    const subjects = new Proxy(Array.from({ length: 512 }, (_, index) => index === 0 ? seed : { ...seed, subject: `normal/VPWP50/${index}` }), {
      get(target, key, receiver) { if (typeof key === "string" && /^\d+$/.test(key)) reads++; return Reflect.get(target, key, receiver); },
    });
    const notice = { unit: "U-F", id: "expiring", disposition: "pending", expiresAt: DATE + 1_000,
      subject: seed.subject, operation: "normal", channel: "desktop", transition: "activated", source: seed.source!,
      payload: {}, createdAt: DATE, nextAttemptAt: DATE, attempts: 1, configRevision: "test", lastAttempt: null, replayed: false, priorityGroup: "other" as const } as const;
    const ready = reduceWeatherTimeseriesUnit({ ...active, subjects, intents: [notice] }, { kind: "deadline", clock: clock() });
    reads = 0;
    const collected = reduceWeatherTimeseriesUnit(ready.state, { kind: "deadline", clock: clock(DATE + 1_000) });
    expect(collected.state.intents).toEqual([]);
    expect(collected.state.subjects).toBe(subjects);
    expect(collected.state.persistence.currentGeneration).toBe(ready.state.persistence.currentGeneration + 1);
    expect(collected.displayChanges).toEqual([]);
    expect(reads).toBe(0);
    expect(collected.nextDeadline?.wallTimeMs).toBeGreaterThan(DATE + 1_000);
  });
  it("P2-A6-T03 contractBoundary: every intent disposition needs a finite expiry before deadline scheduling", () => {
    const base = weatherTimeseriesUnitCodec.encode(empty());
    {
      const notice = { unit: "U-F", id: "pending", disposition: "pending", expiresAt: DATE + 1_000,
        subject: "normal/VPWP50/test", operation: "normal", channel: "desktop", transition: "activated",
        source: { inputId: "expiry-boundary", origin: "replay", operation: "normal", family: "VPWP50",
          subject: "normal/VPWP50/test", reportDateTimeRaw: new Date(DATE).toISOString(), controlDateTimeRaw: new Date(DATE).toISOString(), serialRaw: "", infoTypeRaw: "発表" },
        payload: { title: "boundary", body: "boundary" }, createdAt: DATE, nextAttemptAt: DATE,
        attempts: 0, configRevision: "test", lastAttempt: null, replayed: false, priorityGroup: "other" as const } as const;
      const valid = weatherTimeseriesUnitCodec.decode({ ...base, intents: [notice] });
      if (valid.kind !== "restored") throw new Error("finite expiry must restore");
      expect(reduceWeatherTimeseriesUnit(valid.state, { kind: "deadline", clock: clock() }).nextDeadline)
        .toEqual({ wallTimeMs: DATE + 1_000, monotonicMs: null });
      for (const invalid of [null, "later", Infinity, NaN])
        expect(weatherTimeseriesUnitCodec.decode({ ...base, intents: [{ ...notice, expiresAt: invalid }] }).kind).toBe("invalid");
      const { expiresAt: _expiresAt, ...missing } = notice;
      expect(weatherTimeseriesUnitCodec.decode({ ...base, intents: [missing] }).kind).toBe("invalid");
      // P3-NL-AC05 (1): 終端の intent は保存しない（結果は系列の印に残る）。
      for (const disposition of ["delivered", "expired", "superseded"])
        expect(weatherTimeseriesUnitCodec.decode({ ...base, intents: [{ ...notice, disposition }] }).kind, disposition).toBe("invalid");
    }

    // P3-IUR-AC01・AC02・AC06: 実 byte は上限ちょうどで予約を足すと超える pending と世代、予約の式が頼る attempts・nextAttemptAt の値域。
    const notice = (id: string, body: string) => ({ unit: "U-F", id, disposition: "pending",
      expiresAt: DATE + 1_000, subject: "normal/VPWP50/test", operation: "normal", channel: "desktop", transition: "activated",
      source: { inputId: "reserve-boundary", origin: "replay", operation: "normal", family: "VPWP50", subject: "normal/VPWP50/test",
        reportDateTimeRaw: new Date(DATE).toISOString(), controlDateTimeRaw: new Date(DATE).toISOString(), serialRaw: "", infoTypeRaw: "発表" },
      payload: { title: "boundary", body }, createdAt: DATE, nextAttemptAt: DATE, attempts: 0, configRevision: "test", lastAttempt: null, replayed: false, priorityGroup: "other" as const } as const);
    const growth = deliveryGrowth(notice("a", ""));
    const pad = 131_072 - Buffer.byteLength(JSON.stringify([notice("a", "")]));
    expect(Buffer.byteLength(JSON.stringify([notice("a", "x".repeat(pad))]))).toBe(131_072);
    expect(weatherTimeseriesUnitCodec.decode({ ...base, intents: [notice("a", "x".repeat(pad))] }).kind).toBe("invalid");
    expect(weatherTimeseriesUnitCodec.decode({ ...base, intents: [notice("a", "x".repeat(pad - growth))] }).kind).toBe("restored");
    // 終端記録は無くなった（P3-NL-AC05）ので、世代は subject の文字列辞書で埋める。
    const activeValue = weatherTimeseriesUnitCodec.encode(receive(empty(), fixture(unknown)).state), [subject] = activeValue.subjects;
    const wire = (length: number) => ({ ...activeValue, intents: [notice("a", "")],
      subjects: [{ ...subject, strings: [...subject.strings.slice(0, -1), `${subject.strings.at(-1)!}${"x".repeat(length)}`] }] });
    const generation = (length: number) => serializedEnvelope({ schemaVersion: "p2-weather-timeseries-unit-v9", unit: "U-F", generation: 0,
      capturedAt: 0, payload: wire(length), sha256: "0".repeat(64) }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES;
    expect(LIMIT).toBe(33_565_184 + 512 * unreadableMarkBytes("unreadable") + 1_048_576 + UNREADABLE_CARDS_MAX_BYTES); // P3-UM-RES-09
    const length = LIMIT - generation(0), marks = marksOf(activeValue);
    expect(generation(length)).toBe(LIMIT);
    expect(weatherTimeseriesUnitCodec.decode(wire(length - growth - marks + 1)).kind).toBe("invalid");
    expect(weatherTimeseriesUnitCodec.decode(wire(length - growth - marks)).kind).toBe("restored");
    for (const patch of [{ attempts: Number.MAX_SAFE_INTEGER + 1 }, { attempts: -1 }, { attempts: 0.5 }, { nextAttemptAt: Infinity },
      { nextAttemptAt: "soon" }, { nextAttemptAt: null }])
      expect(weatherTimeseriesUnitCodec.decode({ ...base, intents: [{ ...notice("a", ""), ...patch }] }).kind, JSON.stringify(patch)).toBe("invalid");
    // 配列などの非文字列は String() で列挙値に化けて pending の計量から外れるので、型ごと拒否する（P3-IUR-AC06）。
    for (const patch of [{ disposition: ["pending"] }, { transition: ["updated"] }, { operation: ["normal"] }])
      expect(weatherTimeseriesUnitCodec.decode({ ...base, intents: [{ ...notice("a", ""), ...patch }] }).kind, JSON.stringify(patch)).toBe("invalid");
    // 値域は狭めない: 最長の attempts・nextAttemptAt は受ける。
    expect(weatherTimeseriesUnitCodec.decode({ ...base, intents: [{ ...notice("a", ""), attempts: Number.MAX_SAFE_INTEGER,
      nextAttemptAt: -0.0000018927186924017318 }] }).kind).toBe("restored");
  });

  // 実不具合の再発防止（台帳 73）: 合成の保存物の pending が予約込みの上限でも、配送の更新の後の encode が拒否しない。
  it("P3-IUR-T06 regression / P3-IUR-AC01,AC02,AC03,AC06: synthetic pending at its budget survives delivery updates, encode and decode through the owner", () => {
    const base = weatherTimeseriesUnitCodec.encode(empty());
    const make = (pad: number) => Array.from({ length: 64 }, (_, index) => ({ unit: "U-F", id: `intent-${index}`, disposition: "pending",
      expiresAt: DATE + 1_000, subject: "normal/VPWP50/test", operation: "normal", channel: "desktop", transition: "activated",
      source: { inputId: "reserve-flow", origin: "replay", operation: "normal", family: "VPWP50", subject: "normal/VPWP50/test",
        reportDateTimeRaw: new Date(DATE).toISOString(), controlDateTimeRaw: new Date(DATE).toISOString(), serialRaw: "", infoTypeRaw: "発表" },
      payload: { title: "boundary", body: index === 0 ? "x".repeat(pad) : "" }, createdAt: DATE, nextAttemptAt: DATE,
      attempts: 0, configRevision: "test", lastAttempt: null, replayed: false, priorityGroup: "other" as const } as const));
    const reserved = (items: ReturnType<typeof make>) => items.reduce((sum, item) => sum + deliveryGrowth(item), 0);
    const pending = make(131_072 - Buffer.byteLength(JSON.stringify(make(0))) - reserved(make(0)));
    expect(Buffer.byteLength(JSON.stringify(pending)) + reserved(pending)).toBe(131_072);
    const roundTrip = (state: WeatherTimeseriesUnitState) =>
      weatherTimeseriesUnitCodec.decode(JSON.parse(JSON.stringify(weatherTimeseriesUnitCodec.encode(state))));
    const first = weatherTimeseriesUnitCodec.decode(JSON.parse(JSON.stringify({ ...base, intents: pending })));
    if (first.kind !== "restored") throw new Error("the synthetic payload does not decode");
    const now = clock();
    const owner0 = restoreOwner({ runId: "run", place: "deferred", clock: now, restored: { "U-F": { kind: "empty" }, "U-L": { kind: "empty" },
      "U-R": { kind: "empty" }, "U-B": { kind: "empty" }, "U-M": { kind: "empty" }, "U-Y": { kind: "empty" } } },
      linkedUnitTable, linkedUnitCodecs).state;
    const owner = { ...owner0, units: { ...owner0.units, "U-F": first.state } };
    const update = (from: Parameters<typeof intentUpdateOwner>[0], split: boolean) => intentUpdateOwner(from, "U-F", from.units["U-F"]!.intents.map((item, index) => ({ ...item, attempts: Number.MAX_SAFE_INTEGER,
      nextAttemptAt: -0.0000018927186924017318, disposition: split && index % 3 === 1 ? "superseded" as const : "pending" as const, lossReason: null })), now, linkedUnitTable);
    // 全 pending が最長へ伸びる更新（予約の不変条件、AC03）→ 3 件に 1 件が終端になる更新、のそれぞれの後で保存と復元ができる。
    const widened = update(owner, false);
    expect(widened.adopted).toBe(true);
    expect(roundTrip(widened.state.units["U-F"]!).kind).toBe("restored");
    const grown = update(widened.state, true);
    expect(grown.adopted).toBe(true);
    expect(roundTrip(grown.state.units["U-F"]!).kind).toBe("restored");
  });

  // acceptance（P3-VM-AC03・AC04）: 同じ時刻（Head と Control/DateTime が同じ）の訂正は記録を残して記録に未確認の印を付け、保存して復元する。
  // 同じ時刻の取消は勝って印を外す（作者裁定 2026-10-21 昼）。
  it("P3-VM-T03 acceptance / AC03,AC04: a same-time correction keeps the record with a saved mark and a same-time cancel wins and clears it", () => {
    const active = receive(empty(), fixture(unknown));
    const facts = (state: WeatherTimeseriesUnitState) => state.subjects.map(({ unconfirmed: _mark, ...rest }) => rest);
    // 実不具合の再発防止（K7 発注 2b のレビュー）: Head・Control/DateTime・Serial・InfoType が同じでも予報の意味が違う報は同じ報でなく、印を付ける。
    // 同じ報の再送は duplicate。
    const recoded = receive(active.state, fixture(unknown, (xml) => xml.replace("<Code>31</Code>", "<Code>41</Code>")));
    expect([receive(active.state, fixture(unknown)).decisions[0], recoded.decisions[0], facts(recoded.state), first(recoded.state).unconfirmed?.inputId])
      .toEqual([expect.objectContaining({ decision: "unchanged", reason: "duplicate" }), expect.objectContaining({ decision: "unchanged", reason: "stale" }),
        active.state.subjects, unknown]);
    const held = receive(active.state, fixture(unknown, (xml) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")));
    expect([held.decisions[0], facts(held.state), first(held.state).unconfirmed?.infoTypeRaw]).toEqual([expect.objectContaining({ decision: "unchanged",
      reason: "stale" }), active.state.subjects, "訂正"]);
    // 契約境界（P4-TG-T04、P4-TG-AC02 (3)(5)）: 印は公開の値と版を動かさず、保存の世代だけを進める。前の revision の詳細も返る。印の報の系列が違う保存は読まない。
    const shown = timeseriesPublicSubject(first(active.state));
    expect([held.displayChanges, held.state.contentRevision, held.state.persistence.currentGeneration, timeseriesPublicSubject(first(held.state))])
      .toEqual([[], active.state.contentRevision, active.state.persistence.currentGeneration + 1, shown]);
    expect(weatherTimeseriesDetail(held.state, { part: "current", id: shown.id, revision: shown.revision, page: 0 }, { contentRevision: String(held.state.contentRevision) }).kind).toBe("ok");
    const saved = JSON.parse(JSON.stringify(weatherTimeseriesUnitCodec.encode(held.state)));
    const restored = weatherTimeseriesUnitCodec.decode(saved);
    expect(restored.kind === "restored" && first(restored.state).unconfirmed).toEqual(first(held.state).unconfirmed);
    saved.subjects[0].unconfirmed.subject = "normal/VPWP50/other";
    expect(weatherTimeseriesUnitCodec.decode(saved).kind).toBe("invalid");
    // 同じ受信の中で保留の印と未確認の印が重なる時は、差分の後の値と版が、残った記録のもの。
    const both = reduceWeatherTimeseriesUnit(active.state, { kind: "receive", clock: clock(first(active.state).validUntil!), basis: "unverified",
      material: fixture(unknown, (xml) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")) });
    expect([first(both.state).expiryPending, first(both.state).unconfirmed?.infoTypeRaw, both.displayChanges.map((change) => change.after?.unit === "U-F" && change.after.current),
      timeseriesPublicSubject(first(both.state)).revision]).toEqual([true, "訂正", [timeseriesPublicSubject(first(both.state))], String(active.state.contentRevision + 1)]);
    // 受入条件（P4-TG-AC02 (7)）: 先の期限の片付けで変わったほかの官署の記録を、印を付ける受信で直列化しない。
    const two = receive(active.state, fixture(unknown, (xml) => xml.replace(/<EditorialOffice>[^<]*</, "<EditorialOffice>other<"))).state;
    for (const basis of ["unverified", "verified"] as const) {
      const at = clock(first(active.state).validUntil!), due = reduceWeatherTimeseriesUnit(two, { kind: "deadline", clock: at, basis }).state;
      const stringify = vi.spyOn(JSON, "stringify");
      try {
        const marked = reduceWeatherTimeseriesUnit(due, { kind: "receive", clock: at, basis,
          material: fixture(unknown, (xml) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")) });
        expect(marked.state.subjects.map((item) => item.unconfirmed?.infoTypeRaw)).toEqual(["訂正", undefined]);
        expect(stringify.mock.calls.flatMap(([value]) => value != null && typeof value === "object" && "retainUntil" in value ? [value] : []), basis)
          .toEqual([first(marked.state)]);
      } finally { stringify.mockRestore(); }
    }
    // 実不具合の再発防止（K7 発注 2b の契約適合の見直し、P3-VM-AC04）: 印は記録が state から消えるまで残る。有効期間の終わりで予報が消えても、保存・復元の
    // 後も同じ印で、retainUntil で記録が消えると印も消える。
    const mark = first(held.state).unconfirmed, tick = (state: WeatherTimeseriesUnitState, at: number) =>
      reduceWeatherTimeseriesUnit(state, { kind: "deadline", clock: clock(at) }).state;
    const lapsed = tick(held.state, first(held.state).validUntil!);
    const reread = weatherTimeseriesUnitCodec.decode(JSON.parse(JSON.stringify(weatherTimeseriesUnitCodec.encode(lapsed))));
    expect([first(lapsed).effective, first(lapsed).unconfirmed, reread.kind === "restored" && first(reread.state).unconfirmed,
      tick(lapsed, first(lapsed).retainUntil).subjects]).toEqual(["noActiveItems", mark, mark, []]);
    const cancelled = receive(held.state, fixture(cancel));
    expect([cancelled.decisions[0].decision, first(cancelled.state).effective, "unconfirmed" in first(cancelled.state)]).toEqual(["changed", "cancelled", false]);
  });

  // T01: one contract boundary table covers valid empty/cancel and first rejection reason.
  it("T01 accepts explicit empty and cancellation, rejects broken family structure atomically", () => {
    const initial = empty();
    const material = fixture(unknown);
    const active = receive(initial, material);
    expect(active.decisions[0]).toMatchObject({ decision: "changed", change: "semantic" });
    const cases = [
      [fixture(cancel), "cancelled"],
      [fixture(unknown, (xml) => xml.replace(/<TimeSeriesInfo>[\s\S]*?<\/TimeSeriesInfo>/, "")), "noActiveItems"],
    ] as const;
    for (const [next, effective] of cases) {
      const accepted = receive(initial, next);
      expect(accepted.decisions[0].decision).toBe("changed");
      expect(first(accepted.state).effective).toBe(effective);
    }
    const nested = receive(initial, fixture("81_06_01_260605_VPWP50_criteria_period"));
    const sibling = receive(initial, fixture("81_08_01_260605_VPWP50_criteria_property_sibling"));
    expect(first(nested.state).periods.some((row) => first(nested.state).values[row[10]].kind === "criteriaPeriod")).toBe(true);
    expect(first(sibling.state).periods.some((row) => first(sibling.state).strings[row[4]] === "Property")).toBe(true);
    const bad = [
      [fixture("81_09_01_260605_VPWP50_local_identity"), "identityMissing"],
      [fixture(unknown, (xml) => xml.replace("<Body", "<AbsentBody").replace("</Body>", "</AbsentBody>")), "requiredStructureMissing"],
      [fixture(unknown, (xml) => xml.replace('refID="2"', 'refID="bad"')), "requiredStructureInvalid"],
      [fixture(unknown, (xml) => xml.replace('timeId="2"', 'timeId="1"')), "requiredStructureInvalid"],
      // Review 6: identity wins over family invalid; invalid parent cannot invent missing children.
      [fixture(unknown, (xml) => xml.replace('type="量的予想時系列（市町村等）"', 'type="bad"')
        .replace("<Code>0121400</Code>", "")), "identityMissing"],
      [fixture(unknown, (xml) => xml.replace(/<TimeDefines>[\s\S]*?<\/TimeDefines>/,
        "<TimeDefines>broken</TimeDefines>")), "requiredStructureMissing"],
      [fixture(unknown, (xml) => xml.replace(/<Body[^>]*>[\s\S]*?<\/Body>/, "<Body>broken</Body>")), "requiredStructureMissing"],
      [fixture(unknown, (xml) => xml.replace(/<Kind>[\s\S]*?<\/Kind>/g, "<Kind>broken</Kind>")), "requiredStructureMissing"],
      // A valid sibling's actual missing child still precedes a different container's invalid type.
      [fixture(unknown, (xml) => xml.replace('type="量的予想時系列（市町村等）"', 'type="bad"')
        .replace("</Body>", '<MeteorologicalInfos type="量的予想時系列（市町村等）"><TimeSeriesInfo/></MeteorologicalInfos></Body>')),
        "requiredStructureMissing"],
      // Q-WS-EXISTING-TESTS: 地の文は読み飛ばし（P3-WS-AC01・AC10）、残りの欠け（値の refID・TimeDefine・容器・period 0 件）で Missing。
      ...["broken<Significancy/>", "<Local>broken<Significancy/></Local>"].map((body) =>
        [fixture(unknown, (xml) => xml.replace(/<Base>[\s\S]*?<\/Base>/, `<Base>${body}</Base>`)),
          "requiredStructureMissing"] as const),
      // Review 7: finite duration whose endpoint is outside Date's range.
      [fixture(unknown, (xml) => xml.replace("PT3H", "P100000000D")), "requiredStructureInvalid"],
    ] as const;
    for (const [next, reason] of bad) {
      const rejected = receive(active.state, next);
      expect(rejected.decisions).toMatchObject([{ decision: "rejected", reason }]);
      expect(rejected.state).toBe(active.state);
      expect(rejected.diagnostics).toHaveLength(1);
    }
  });

  // T02/T04: O02:6 retains known and unknown raw values with time and area.
  it("T02/T04 keeps unknown Significancy and normal source values", () => {
    const adopted = receive(empty(), fixture(unknown));
    const item = first(adopted.state);
    expect(item.effective).toBe("active");
    expect(item.periods).toHaveLength(4);
    const values = item.periods.map((row) => item.values[row[10]]);
    expect(values).toMatchObject([
      { kind: "significancy", code: { kind: "text", raw: "31" } },
      { kind: "significancy", code: { kind: "unknown", raw: "99" } },
      { kind: "significancy", code: { kind: "unknown", raw: "12" } },
      { kind: "significancy", code: { kind: "text", raw: "01" } },
    ]);
    expect(item.strings[item.areas[item.periods[0][1]].code]).toBe("0121400");
    expect(item.series[item.periods[0][0]].timeDefines[item.periods[0][8]].endMs).toBeGreaterThan(DATE);
    expect(adopted.decisions[0]).toMatchObject({ currentEstablished: { family: "VPWP50", affectedScope: "subject" } });
    expect(adopted.outcomes[0]).toMatchObject({ subjects: [{ facts: { knownMaxCode: "31" } }] });
    expect(adopted.nextDeadline).toEqual({ wallTimeMs: item.validUntil, monotonicMs: null });
    const missing = receive(empty(), fixture(unknown, (xml) => xml.replace("<Name>未知</Name><Code>99</Code>",
      "<Name/><Code/>").replace("<Name>未知</Name><Code>12</Code>", "<Name>未知</Name>")));
    const changed = first(missing.state);
    expect(changed.effective).toBe("active");
    expect(changed.values[changed.periods[1][10]]).toMatchObject({ name: { kind: "empty" }, code: { kind: "empty" } });
    expect(changed.values[changed.periods[2][10]]).toMatchObject({ code: { kind: "missing" } });
    // Review 2/3: absent names never contribute, and code syntax never becomes a numeric range.
    for (const name of ["<Name/>", ""]) {
      const excluded = receive(empty(), fixture(unknown, (xml) => xml.replace("<Name>警戒レベル3相当</Name>", name)
        .replace("<Code>99</Code>", "<Code>99以上</Code>")));
      expect(first(excluded.state).effective).toBe("active");
      expect(excluded.outcomes[0]).toMatchObject({ subjects: [{ facts: { knownMaxCode: "01" } }] });
      expect(first(excluded.state).values[first(excluded.state).periods[1][10]])
        .toMatchObject({ code: { kind: "unknown", raw: "99以上" } });
    }
    const tooSoon = reduceWeatherTimeseriesUnit(adopted.state, { kind: "deadline", clock: clock(DATE + 1) });
    expect(tooSoon.state).toBe(adopted.state);
    expect(tooSoon.decisions).toEqual([]);
    const retained = reduceWeatherTimeseriesUnit(adopted.state, { kind: "deadline", clock: clock(DATE + 7 * 86_400_000) });
    expect(retained.state.subjects).toEqual([]);
    expect(retained.outcomes).toEqual([]);
    expect(retained.displayChanges).toMatchObject([{ unit: "U-F", before: { current: { effective: "active" } }, after: null }]);
    expect(retained.state.contentRevision).toBe(adopted.state.contentRevision + 1);
    expect(retained.state.persistence.currentGeneration).toBe(adopted.state.persistence.currentGeneration + 1);
  });

  // T02 regression 1/4: compound local-name classification and P1's scalar semantics share one boundary.
  it("T02 accepts qualified compounds and reuses P1 scalar values without changing raw", () => {
    const material = fixture(unknown, (xml) => xml
      .replace('<Body xmlns=', '<Body xmlns:w="http://xml.kishou.go.jp/jmaxml1/body/meteorology1/" xmlns=')
      .replaceAll("<Significancy ", "<w:Significancy ").replaceAll("</Significancy>", "</w:Significancy>")
      .replace("</Base>", '<Value refID="1" condition="不明"/><Value refID="2">５０以上</Value>'
        + '<Amount refID="1">５０</Amount><Amount refID="2">５０以下</Amount></Base>'));
    const adopted = receive(empty(), material), item = first(adopted.state);
    expect(adopted.decisions[0].decision).toBe("changed");
    expect(item.strings[item.periods[0][6]]).toBe("w:Significancy");
    expect(item.values[item.periods[0][10]].kind).toBe("significancy");
    const p1 = [...leafValues(material)].filter(([leaf]) => ["Value", "Amount"].includes(leaf.name)).map(([, value]) => value);
    const actual = item.periods.filter((row) => ["Value", "Amount"].includes(item.strings[row[6]])).map((row) => item.values[row[10]]);
    expect(actual).toEqual(p1);
    expect(actual).toMatchObject([{ kind: "unknown", raw: "" }, { kind: "range", value: 50, raw: "５０以上" },
      { kind: "number", value: 50, raw: "５０" }, { kind: "range", bound: "upper", raw: "５０以下" }]);
  });

  // T03 regression 5: persisted dictionary order cannot turn a revision into a semantic change.
  it("T03 compares newer reports by resolved values after independent dictionary restoration", () => {
    const seed = receive(empty(), fixture(unknown)).state;
    const persisted = weatherTimeseriesUnitCodec.encode({ ...seed, subjects: [{ ...first(seed), ...reordered(first(seed)) }] });
    const decoded = weatherTimeseriesUnitCodec.decode(persisted);
    expect(decoded.kind).toBe("restored");
    if (decoded.kind !== "restored") return;
    const newer = fixture(unknown, (xml) => xml.replace("17:00:00+09:00</ReportDateTime>", "18:00:00+09:00</ReportDateTime>"));
    expect(receive(decoded.state, newer).decisions[0]).toMatchObject({ decision: "changed", change: "revisionOnly" });
  });

  // T03/T04: O02:14 has 16,704 refID-bearing values, not the old 194-period cap.
  it("T03/T04 roundtrips the large fixture and independent Local identity fields", () => {
    const big = fixture("81_09_01_260605_VPWP50");
    const adopted = receive(empty(), big, Date.parse(big.reportDateTimeRaw));
    expect(first(adopted.state).periods).toHaveLength(16_704);
    expect(storedMeaning(first(adopted.state))).toEqual(xmlMeaning(big));
    const encoded = weatherTimeseriesUnitCodec.encode(adopted.state);
    const restored = weatherTimeseriesUnitCodec.decode(JSON.parse(JSON.stringify(encoded)));
    expect(restored.kind).toBe("restored");
    if (restored.kind !== "restored") return;
    expect(restored.state.subjects[0]).toEqual(first(adopted.state));
    const tinyMaterial = fixture("81_07_01_260605_VPWP50_local_area", (xml) =>
      xml.replace("<AreaName>陸上</AreaName>", '<AreaName code="L003">陸上</AreaName><Code>L004</Code>'));
    const tiny = receive(empty(), tinyMaterial);
    expect(storedMeaning(first(tiny.state))).toEqual(xmlMeaning(tinyMaterial));
    const local = first(tiny.state).locals.find((item) => item.areaNameCode != null && item.code != null);
    expect(local).toBeDefined();
    expect(first(tiny.state).strings[local!.areaNameCode!]).toBe("L003");
    expect(first(tiny.state).strings[local!.code!]).toBe("L004");
    const broken = { ...encoded, subjects: [{ ...encoded.subjects[0], periods: [[0]] }] };
    expect(weatherTimeseriesUnitCodec.decode(broken).kind).toBe("invalid");
    const envelope = serializedEnvelope({ schemaVersion: encoded.schemaVersion, unit: "U-F", generation: 1,
      capturedAt: Date.parse(big.reportDateTimeRaw), payload: encoded, sha256: "0".repeat(64) });
    expect(envelope.byteLength).toBeLessThanOrEqual(33_554_432);
  });

  // T04/AC09: available normal corpus, including O02:2 at its required evaluation clock.
  it("T04 keeps every local normal VPWP50 fixture available and verifies O02:2", () => {
    const names = ["81_01_01_260129_VPWP50", "81_01_02_260129_VPWP50", "81_01_03_260129_VPWP50",
      "81_01_04_251222_VPWP50", "81_02_01_260605_VPWP50_high_severity", unknown,
      "81_06_01_260605_VPWP50_criteria_period", "81_07_01_260605_VPWP50_local_area",
      "81_08_01_260605_VPWP50_criteria_property_sibling", "81_09_01_260605_VPWP50"];
    for (const name of names) {
      const material = fixture(name), at = name.includes("high_severity") ? DATE + 3_600_000 : Date.parse(material.reportDateTimeRaw);
      const applied = receive(empty(), material, at);
      expect(applied.decisions[0], name).toMatchObject({ decision: "changed", change: "semantic" });
      expect(first(applied.state).effective, name).toBe("active");
      expect(storedMeaning(first(applied.state)), name).toEqual(xmlMeaning(material));
      expect(applied.intents).toEqual([]);
      if (name.includes("high_severity")) {
        expect(first(applied.state)).toMatchObject({ subject: "normal/VPWP50/稚内地方気象台", operation: "normal",
          source: { reportDateTimeRaw: "2026-06-05T17:00:00+09:00", infoTypeRaw: "発表" } });
        expect(applied.outcomes[0]).toMatchObject({ subjects: [{ facts: { knownMaxCode: "50" } }] });
      }
    }
  });

  // T06/T07: candidate replacement, capacity failure and current establishment are distinct.
  it("T06/T07 preserves prior state on 513th normal subject and clears with newer cancellation", () => {
    const active = receive(empty(), fixture(unknown));
    const seed = first(active.state);
    const subjects = Array.from({ length: 512 }, (_, index) => {
      const subject = `normal/VPWP50/office${index}`;
      return { ...seed, subject, source: { ...seed.source!, subject } };
    });
    const state: WeatherTimeseriesUnitState = { ...active.state, subjects };
    const next = receive(state, fixture(unknown, (xml) => xml.replace("稚内地方気象台", "new-office")));
    expect(next.decisions[0].decision).toBe("capacityExceeded");
    expect(next.state).toBe(state);
    const cancelled = receive(active.state, fixture(cancel));
    expect(cancelled.decisions[0]).toMatchObject({ decision: "changed", currentEstablished: { affectedScope: "subject" } });
    expect(first(cancelled.state).effective).toBe("cancelled");
    const room: WeatherTimeseriesUnitState = { ...state, subjects: subjects.slice(0, 511) };
    const admitted = receive(room, fixture(unknown, (xml) => xml.replaceAll("稚内地方気象台", "new-office")));
    expect(admitted.decisions[0].decision).toBe("changed");
    expect(admitted.state.subjects).toHaveLength(512);
    const training = { ...subjects[0], subject: "training/VPWP50/office0", operation: "training" as const,
      source: { ...subjects[0].source!, subject: "training/VPWP50/office0", operation: "training" as const } };
    const replaceable: WeatherTimeseriesUnitState = { ...state,
      subjects: [training, ...subjects.slice(1)] };
    const evicted = receive(replaceable, fixture(unknown, (xml) => xml.replaceAll("稚内地方気象台", "new-office")));
    expect(evicted.decisions[0].decision).toBe("changed");
    expect(evicted.state.subjects).toHaveLength(512);
    expect(evicted.state.subjects.some((item) => item.subject === training.subject)).toBe(false);
    expect(evicted.displayChanges).toHaveLength(2);
    const deletion = evicted.displayChanges.find((item) => item.after == null);
    expect(deletion?.before?.unit === "U-F" && deletion.before.current).toBe(timeseriesPublicSubject(training));
    const revision = fixture(unknown, (xml) => xml
      .replace("<EditorialOffice>稚内地方気象台</EditorialOffice>", "<EditorialOffice>office0</EditorialOffice>")
      .replace("2026-06-05T17:00:00+09:00</ReportDateTime>", "2026-06-05T18:00:00+09:00</ReportDateTime>"));
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      const replaced = receive(state, revision);
      expect(replaced.state.subjects).toHaveLength(512);
      expect(stringify.mock.calls.filter(([value]) => value != null && typeof value === "object"
        && !Array.isArray(value) && "subject" in value && "periods" in value)).toHaveLength(1);
      expect(stringify.mock.calls.some(([value]) => value === state || value === state.subjects)).toBe(false);
    } finally { stringify.mockRestore(); }
    const unavailable = { ...subjects[0], strings: [], attributes: [], values: [], series: [], areas: [], locals: [], kinds: [], periods: [],
      effective: "unavailable" as const, unavailableReason: "capacityExceeded" as const, validUntil: null };
    const retained = { ...state, subjects: [unavailable, ...subjects.slice(1)] };
    const recovered = receive(retained, revision);
    expect(recovered.decisions[0].decision).toBe("changed");
    expect(recovered.state.subjects).toHaveLength(512);
    expect(recovered.state.subjects.find((item) => item.subject === unavailable.subject)?.effective).toBe("active");
  });

  // T03/T06: RES-01 B is the serialized envelope plus its numeric-field reserve.
  it("T03/T06 enforces 32 MiB immediately below, at, and above the reserved boundary", () => {
    const material = fixture("81_09_01_260605_VPWP50");
    const state = receive(empty(), material, Date.parse(material.reportDateTimeRaw)).state;
    for (const target of [LIMIT - 1, LIMIT, LIMIT + 1]) {
      const value = inflated(state, target);
      if (target <= LIMIT) {
        const payload = weatherTimeseriesUnitCodec.encode(value);
        const actual = serializedEnvelope({ schemaVersion: value.schemaVersion, unit: "U-F", generation: 1,
          capturedAt: Date.parse(material.reportDateTimeRaw), payload, sha256: "0".repeat(64) }).byteLength;
        expect(actual).toBeLessThanOrEqual(target);
        expect(target - actual).toBe(62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + marksOf(value) - (String(1).length - 1)
          - (String(Date.parse(material.reportDateTimeRaw)).length - 1));
      } else expect(() => weatherTimeseriesUnitCodec.encode(value)).toThrow();
    }
    // P3-UM-AC03 (6)・RES-09: 記録の上限（subject 512）の全部に読み戻しの上限いっぱいの印と予算いっぱいの原文を足すと、
    // 前の器（印・原文・カードの項の前）ちょうどの state も、カードの予約（計量に入る、P3-UM-AC11 (10)）を足して器の内で decode が受ける。
    const small = receive(empty(), fixture(unknown)).state, seed = first(small);
    const subjects = Array.from({ length: 512 }, (_, index) => {
      const subject = `normal/VPWP50/office${index}`;
      return { ...seed, subject, source: { ...seed.source!, subject } };
    });
    const before = inflated({ ...small, subjects },
      LIMIT - 512 * unreadableMarkBytes("unreadable") - 1_048_576);
    const marked = { ...before, subjects: withLongestMarks(before.subjects, "MeteorologicalInfos", [], 1_048_576) };
    const payload = weatherTimeseriesUnitCodec.encode(marked);
    const bytes = serializedEnvelope({ schemaVersion: marked.schemaVersion, unit: "U-F", generation: 0, capturedAt: 0, payload, sha256: "0".repeat(64) })
      .byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + marksOf(marked);
    console.info("P3-UM-AC03 (6) U-F", JSON.stringify({ marked: bytes, limit: LIMIT, cards: UNREADABLE_CARDS_MAX_BYTES }));
    expect([bytes <= LIMIT, weatherTimeseriesUnitCodec.decode(JSON.parse(JSON.stringify(payload))).kind])
      .toEqual([true, "restored"]);
  });

  // T06/T07: a large normal peer forces a valid newer report into unavailable without evicting normal.
  it("T06/T07 admits byte pressure as unavailable, then keeps stage four atomic", async () => {
    const seed = receive(empty(), fixture(unknown)).state;
    const blockerItem = { ...first(seed), subject: "normal/VPWP50/blocker",
      source: { ...first(seed).source!, subject: "normal/VPWP50/blocker" } };
    const blockerBase: WeatherTimeseriesUnitState = { ...seed, subjects: [blockerItem] };
    const blocker = inflated(blockerBase, LIMIT - 1_000);
    const unavailable = receive(blocker, fixture(unknown));
    expect(unavailable.decisions[0]).toMatchObject({ decision: "changed", change: "semantic", currentEstablished: null });
    expect(unavailable.state.subjects.find((item) => item.subject === "normal/VPWP50/稚内地方気象台")?.effective).toBe("unavailable");
    expect(unavailable.state.subjects.find((item) => item.subject === blockerItem.subject)).toBeDefined();
    // TEST-PATH (2): U-F starts from the blocker; the publisher verified its coverage before the input arrives.
    const seeds = seeded(callsWith({ ...fixtureDriver().stubs, reduceWeatherTimeseriesUnit, toWeatherTimeseriesView }).units);
    const directory = mkdtempSync(join(tmpdir(), "fleq-a6-t07-"));
    // assertion が落ちても rmSync の前に診断の flush を待つため、finally から見える所に置く。
    let h: Harness | undefined;
    try {
      h = harnessedRoot({ appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(directory, "state"),
        legacyStateDirectory: join(directory, "old"), diagnosticDirectory: join(directory, "diagnostics") }, undefined,
      { notificationAdapter: recordingNotificationAdapter(), clock: () => clock(), runtimeCalls: { ...fixtureDriver().calls,
        units: seeds.units } });
      await startHarness(h, "review", clock());
      await seeds.series(h, blocker);
      h.root.dispatch({ kind: "coverageVerified", runId: "review", epoch: h.root.state.confirmation.epoch,
        scopes: [{ unit: "U-F", operation: "normal", kind: "unit" }], clock: clock() });
      await submit(h, envelope("review", "VPWP50", unknown, fixtureBody(unknown), clock(), 1));
      expect(h.root.state.confirmation.units["U-F"].normal).toMatchObject({ whole: null,
        confirmedAt: null, confirmedScopeCount: 0, counts: { startup: 1 },
        scopes: [{ reason: "startup", confirmedAt: null }] });
    } finally {
      await h?.root.diagnostics.flush();
      rmSync(directory, { recursive: true, force: true });
    }
    const full = inflated(blockerBase, LIMIT);
    const refused = receive(full, fixture(unknown));
    expect(refused.decisions[0].decision).toBe("capacityExceeded");
    expect(refused.state.subjects).toHaveLength(1);
    expect(refused.state).toBe(full);
  });

  // P3-CURRENCY-COVERAGE-001 AC07 の U-F 分: 印（unavailable）と最終段の拒否の入力ごとに capacityRejected を 1 行。
  it("P3-CC-T11 acceptance / AC07: U-F writes one capacityRejected for the mark and for the final refusal", () => {
    const seed = receive(empty(), fixture(unknown)).state;
    const old = first(seed), blockerSubject = "normal/VPWP50/blocker";
    const blocker = { ...old, subject: blockerSubject, source: { ...old.source!, subject: blockerSubject } };
    const base: WeatherTimeseriesUnitState = { ...seed, subjects: [blocker, old] };
    const newer = fixture("81_09_01_260605_VPWP50", (xml) => xml
      .replace("<EditorialOffice>長野地方気象台</EditorialOffice>", "<EditorialOffice>稚内地方気象台</EditorialOffice>")
      .replace("<ReportDateTime>2026-06-06T05:00:00+09:00</ReportDateTime>", "<ReportDateTime>2026-06-05T18:00:00+09:00</ReportDateTime>"));
    const rejected = (inputId: string) => [{ level: "WARN", component: "weather-timeseries", reason: "capacityRejected", unit: "U-F", inputId }];
    const marked = receive(inflated(base, LIMIT - 1_500), newer, DATE + 3_600_000);
    expect(marked.state.subjects.find((item) => item.subject === old.subject)?.effective).toBe("unavailable");
    expect(marked.diagnostics).toEqual(rejected(newer.inputId));
    // 513 件目の normal の subject は印も入らず最終段で拒否する。
    const subjects = Array.from({ length: 512 }, (_, index) => {
      const subject = `normal/VPWP50/office${index}`;
      return { ...old, subject, source: { ...old.source!, subject } };
    });
    const full: WeatherTimeseriesUnitState = { ...seed, subjects };
    const material = fixture(unknown, (xml) => xml.replace("稚内地方気象台", "new-office"));
    const refused = receive(full, material);
    expect(refused.decisions[0].decision).toBe("capacityExceeded");
    expect(refused.diagnostics).toEqual(rejected(material.inputId));
    expect(refused.confirmationEvidence).toEqual([{ source: "capacityExceeded", scopes: [{ unit: "U-F", operation: "normal", kind: "unit" }] }]);
    // P3-WS-AC02: 容量で断る早い戻りでも、読み飛ばしの診断を先に出す。
    const skipping = fixture(unknown, (xml) => xml.replace("稚内地方気象台", "new-office").replace("<Base>", "<Base><Remark>x</Remark>"));
    expect(receive(full, skipping).diagnostics).toEqual([{ level: "INFO", component: "weather-timeseries", reason: "weatherTimeseriesElementSkipped",
      inputId: skipping.inputId, unit: "U-F", count: 1 }, ...rejected(skipping.inputId)]);
  });

  // T06: lastKnown is taken after expiry and before capacity eviction, then dropped as one snapshot if needed.
  it("T06 preserves or drops whole lastKnown across stages two and three", () => {
    const seed = receive(empty(), fixture(unknown)).state;
    const old = first(seed), blockerSubject = "normal/VPWP50/blocker";
    const blocker = { ...old, subject: blockerSubject, source: { ...old.source!, subject: blockerSubject } };
    const base: WeatherTimeseriesUnitState = { ...seed, subjects: [blocker, old] };
    const newer = fixture("81_09_01_260605_VPWP50", (xml) => xml
      .replace("<EditorialOffice>長野地方気象台</EditorialOffice>", "<EditorialOffice>稚内地方気象台</EditorialOffice>")
      .replace("<ReportDateTime>2026-06-06T05:00:00+09:00</ReportDateTime>",
        "<ReportDateTime>2026-06-05T18:00:00+09:00</ReportDateTime>"));
    for (const [remaining, keep] of [[1_500, true], [1, false]] as const) {
      const state = inflated(base, LIMIT - remaining);
      const applied = receive(state, newer, DATE + 3_600_000);
      expect(applied.decisions[0]).toMatchObject({ decision: "changed", currentEstablished: null });
      const current = applied.state.subjects.find((item) => item.subject === old.subject)!;
      expect(current.effective).toBe("unavailable");
      expect(current.periods).toHaveLength(0);
      expect(current.lastKnown !== null).toBe(keep);
      if (keep) expect(current.lastKnown).toEqual({ strings: old.strings, attributes: old.attributes,
        values: old.values, series: old.series, areas: old.areas, locals: old.locals, kinds: old.kinds,
        periods: old.periods });
      const restored = weatherTimeseriesUnitCodec.decode(weatherTimeseriesUnitCodec.encode(applied.state));
      expect(restored.kind).toBe("restored");
      if (keep && restored.kind === "restored")
        expect(storedMeaning(restored.state.subjects.find((item) => item.subject === old.subject)!.lastKnown!))
          .toEqual(xmlMeaning(fixture(unknown)));
      if (keep) {
        // Review 2-2: the empty current must not replace a nonempty lastKnown on another unavailable update.
        expect(current.lastKnown!.periods).toHaveLength(4);
        const nextMaterial = { ...newer, reportDateTimeRaw: "2026-06-05T19:00:00+09:00" };
        const replaced = receive(applied.state, nextMaterial, DATE + 7_200_000);
        expect(replaced.decisions[0]).toMatchObject({ decision: "changed", currentEstablished: null });
        expect(replaced.state.subjects).toHaveLength(2);
        const updated = replaced.state.subjects.find((item) => item.subject === current.subject)!;
        expect(updated).toMatchObject({ effective: "unavailable", periods: [],
          source: { reportDateTimeRaw: nextMaterial.reportDateTimeRaw } });
        expect(updated.lastKnown).toEqual(current.lastKnown);
        expect(storedMeaning(updated.lastKnown!)).toEqual(xmlMeaning(fixture(unknown)));
      }
    }
  });

  // T06/AC10: target operation is protected; expiry precedes lastKnown capture; stage four rolls expiry back.
  it("T06 protects training/test targets and captures lastKnown after expiry", () => {
    const limit = LIMIT - 512 * PENDING_MARK_BYTES; // 器から保留の印の予約を除いた値（P3-UM-RES-09 の前は 32 MiB）
    const seed = receive(empty(), fixture(unknown)).state, blockerOld = first(seed);
    const blocker = first(receive(empty(), fixture(unknown, (xml) => xml.replaceAll("稚内地方気象台", "blocker")
      .replaceAll("<DateTime>2026-06-05T", "<DateTime>2026-06-06T"))).state);
    for (const operation of ["training", "test"] as const) {
      const targetSeed = receive(empty(), fixture(unknown, (xml) => xml, operation)).state, old = first(targetSeed);
      const base = { ...seed, subjects: [blocker, old] };
      const newer = fixture("81_09_01_260605_VPWP50", (xml) => xml
        .replace("<EditorialOffice>長野地方気象台</EditorialOffice>", "<EditorialOffice>稚内地方気象台</EditorialOffice>")
        .replace("<ReportDateTime>2026-06-06T05:00:00+09:00</ReportDateTime>",
          "<ReportDateTime>2026-06-06T01:00:00+09:00</ReportDateTime>"), operation);
      const full = inflated(base, limit - 1_500);
      const applied = receive(full, newer, old.validUntil!);
      const current = applied.state.subjects.find((item) => item.subject === old.subject)!;
      expect(applied.decisions[0]).toMatchObject({ decision: "changed", currentEstablished: null });
      expect(applied.state.subjects).toHaveLength(2);
      expect(current).toMatchObject({ operation, effective: "unavailable", lastKnown: { periods: [], strings: [] } });
      expect(applied.state.subjects.find((item) => item.subject === blocker.subject)).toBe(full.subjects[0]);

    }
    // Expiry clears one current snapshot but leaves all 512 normal subjects retained.
    const subjects = Array.from({ length: 512 }, (_, index) => {
      const subject = `normal/VPWP50/peer${index}`;
      const original = index === 0 ? blockerOld : blocker;
      return { ...original, subject, source: { ...original.source!, subject } };
    });
    const before = { ...seed, subjects };
    expect(() => weatherTimeseriesUnitCodec.encode(before)).not.toThrow();
    const refused = receive(before, fixture(unknown), blockerOld.validUntil!);
    expect(refused.decisions[0].decision).toBe("capacityExceeded");
    expect(refused.state).toBe(before);
    expect(refused.state.persistence).toBe(before.persistence);
    expect(refused.outcomes).toEqual([]);
  });

  // T06・P4-TG-T05: unavailable の記録は lastKnown を欠けなく往復し、作る所の無い理由・出典の無い記録・effective が文字列でない記録は読まない。
  it("T06 roundtrips capacity unavailable records without current periods and refuses the removed shapes", () => {
    const seed = receive(empty(), fixture(unknown)).state, old = first(seed);
    const lastKnown = { strings: old.strings, attributes: old.attributes, values: old.values,
      series: old.series, areas: old.areas, locals: old.locals, kinds: old.kinds, periods: old.periods };
    const subject: WeatherTimeseriesSubject = { ...old, strings: [], attributes: [], values: [], series: [],
      areas: [], locals: [], kinds: [], periods: [], effective: "unavailable", unavailableReason: "capacityExceeded",
      lastKnown: reordered(lastKnown), validUntil: null };
    const saved = weatherTimeseriesUnitCodec.encode({ ...seed, subjects: [subject] });
    const restored = weatherTimeseriesUnitCodec.decode(saved);
    expect(restored.kind).toBe("restored");
    if (restored.kind === "restored") {
      expect(first(restored.state)).toEqual(subject);
      expect(storedMeaning(first(restored.state).lastKnown!)).toEqual(xmlMeaning(fixture(unknown)));
    }
    for (const removed of [{ unavailableReason: "coverageIncomplete" }, { source: null }, { effective: ["unavailable"] }])
      expect(weatherTimeseriesUnitCodec.decode(JSON.parse(JSON.stringify({ ...saved, subjects: [{ ...subject, ...removed }] }))).kind).toBe("invalid");
  });

  // T05: A3's product startup path carries saved g into same-time cancellation and a second save.
  it("T05 restores and saves two generations through the composition root", async () => {
    const directory = mkdtempSync(join(tmpdir(), "fleq-a6-"));
    const fail = { write: false, afterRename: false };
    const disk = nodeCheckpointFileSystem();
    let writes = 0;
    // TEST-PATH (2): each run is the publisher with its in-process owners; the business clock is the publisher's.
    let now = clock();
    const calls = callsWith({ ...fixtureDriver().stubs, reduceWeatherTimeseriesUnit, toWeatherTimeseriesView });
    // 止めない root（a・expiry・b・c・e）の診断 sink の mkdir/append が rmSync と並んで走るので、消す前に全 root の flush を待つ。
    const roots: Harness[] = [];
    const makeRoot = () => { const root = harnessedRoot({ appName: "fleq-p2", legacyAppName: "fleq",
      stateDirectory: join(directory, "state"), legacyStateDirectory: join(directory, "old"),
      diagnosticDirectory: join(directory, "diagnostics") }, { "U-F": weatherTimeseriesUnitCodec }, { notificationAdapter: recordingNotificationAdapter(),
      runtimeCalls: calls, clock: () => now,
      checkpointFileSystem: { ...disk, async rename(from, to) {
        await disk.rename(from, to);
        writes++;
        if (fail.afterRename) throw new Error("lost rename response");
      }, async open(path) { const handle = await disk.open(path);
        return { ...handle, async write(data) { if (fail.write) throw new Error("injected write failure");
          await handle.write(data); } }; } },
    }); roots.push(root); return root; };
    let inputSequence = 0;
    const start = async (h: Harness, runId: string, at: ReturnType<typeof clock>) => {
      now = at;
      await startHarness(h, runId, at);
      return h;
    };
    const route = (h: Harness, name: string, at: number, transform?: (xml: string) => string, operation: Operation = "normal") => {
      now = clock(at);
      return submit(h, envelope(h.root.state.runId, "VPWP50", name, fixtureBody(name, transform, operation), now, ++inputSequence));
    };
    // The save of the routed input: it starts at once (P3-UWR-AC03), so faults are set before route(); driving another
    // grant here would retry a failed save at this later clock (AC10(7)).
    const save = async (h: Harness, at: number) => {
      await h.settle();
      now = clock(at, at - DATE + 20_000);
      const done = h.newDone().map((reply) => reply.result);
      if (done.length !== 1 || done[0] == null) throw new Error("checkpoint not scheduled");
      return done[0];
    };
    const unit = (h: Harness) => h.unit("U-F");
    try {
      const a = await start(makeRoot(), "a", clock());
      await route(a, unknown, DATE);
      expect(unit(a).persistence.currentGeneration).toBe(1);
      const oldAck = await save(a, DATE);
      expect(oldAck.kind).toBe("acknowledged");
      const activeUntil = first(unit(a)).validUntil!;
      const expired = await start(makeRoot(), "expiry", clock(activeUntil));
      expect(unit(expired).persistence).toMatchObject({ currentGeneration: 2, savedGeneration: 1 });
      expect(first(unit(expired)).effective).toBe("noActiveItems");
      const b = await start(makeRoot(), "b", clock(DATE + 2));
      const restoredStep = b.delivered.flatMap(({ place, reply }) =>
        place === "deferred" && reply.kind === "restored" ? [reply.output] : [])[0];
      expect(restoredStep.displayChanges).toMatchObject([{ unit: "U-F", before: null,
        after: { current: { effective: "active" } } }]);
      expect(restoredStep.displayChanges[0].after?.unit === "U-F"
        && restoredStep.displayChanges[0].after.current).toEqual(timeseriesPublicSubject(unit(b).subjects[0]));
      expect(unit(b).persistence.savedGeneration).toBe(1);
      fail.write = true;
      await route(b, cancel, DATE + 2);
      expect(first(unit(b)).effective).toBe("cancelled");
      expect(unit(b).persistence.currentGeneration).toBe(2);
      expect((await save(b, DATE + 2)).kind).toBe("failed");
      expect(first(unit(b)).effective).toBe("cancelled");
      fail.write = false;
      const c = await start(makeRoot(), "c", clock(DATE + 3));
      expect(unit(c).persistence.savedGeneration).toBe(1);
      expect(first(unit(c)).effective).toBe("active");
      fail.afterRename = true;
      // The uncertain save's reconciliation, which would start at once, is kept from the owner (this runtime ends here).
      c.holdRequests((_place, request) => request.kind === "checkpointGrant" && request.mode === "reconcile");
      await route(c, cancel, DATE + 3);
      expect(first(unit(c)).effective).toBe("cancelled");
      expect((await save(c, DATE + 3)).kind).toBe("uncertain");
      expect(writes).toBe(2);
      expect(unit(c).persistence).toMatchObject({ currentGeneration: 2, savedGeneration: 1 });
      fail.afterRename = false;
      const d = await start(makeRoot(), "d", clock(DATE + 4));
      expect(unit(d).persistence.savedGeneration).toBe(2);
      expect(first(unit(d)).effective).toBe("cancelled");
      // Each route below would save at once (P3-UWR-AC03); those saves fail before any rename, so the only write of this
      // runtime is the final save (AC10(7)).
      fail.write = true;
      await route(d, unknown, DATE + 3_600_000, (xml) => xml.replace("2026-06-05T17:00:00+09:00</ReportDateTime>",
        "2026-06-05T18:00:00+09:00</ReportDateTime>").replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>"));
      expect(first(unit(d)).effective).toBe("active");
      await route(d, unknown, DATE + 7_200_000, (xml) => xml
        .replace("2026-06-05T17:00:00+09:00</ReportDateTime>", "2026-06-05T19:00:00+09:00</ReportDateTime>")
        .replace(/<TimeSeriesInfo>[\s\S]*?<\/TimeSeriesInfo>/, ""));
      expect(first(unit(d)).effective).toBe("noActiveItems");
      await route(d, unknown, DATE + 10_800_000, (xml) => xml.replace("<ReportDateTime>2026-06-05T17:00:00+09:00</ReportDateTime>",
        "<ReportDateTime>2026-06-05T20:00:00+09:00</ReportDateTime>"), "training");
      expect(unit(d).subjects.map((item) => item.operation).sort()).toEqual(["normal", "training"]);
      const beforeOldAck = unit(d);
      expect(writes).toBe(2);
      // TEST-PATH (1): the owner applies checkpoint results itself; another run's ack leaves the unit untouched.
      const owner = d.owners.get("deferred")!["state"]!;
      expect(checkpointResultOwner(owner, oldAck, calls.units).state.units["U-F"]).toBe(beforeOldAck);
      now = clock();
      fail.write = false;
      const summary = await d.root.shutdownRuntime(1, clock());
      expect(summary).toMatchObject({ code: 0, reasons: [], persistence: { "U-F": { kind: "saved" } } });
      const finalGeneration = unit(d).persistence.currentGeneration;
      expect(unit(d).persistence.savedGeneration).toBe(finalGeneration);
      const e = await start(makeRoot(), "e", clock(DATE + 10_800_002));
      expect(unit(e).persistence.savedGeneration).toBe(finalGeneration);
      expect(unit(e).subjects).toEqual(unit(d).subjects);
      expect(writes).toBe(3);
    } finally {
      await Promise.allSettled(roots.map((h) => h.root.readDiagnostics({ limit: 1 })));
      rmSync(directory, { recursive: true, force: true });
    }
  });

  // T08: unrelated expiry cannot make duplicate input an accepted generation contributor.
  it("T08 changes an expired office while duplicate input remains unchanged", () => {
    const one = receive(empty(), fixture(unknown));
    const otherMaterial = fixture(unknown, (xml) => xml.replaceAll("稚内地方気象台", "他官署")
      .replaceAll("<DateTime>2026-06-05T", "<DateTime>2026-06-06T"));
    const other = receive(one.state, otherMaterial);
    const at = first(one.state).validUntil!;
    const duplicate = receive(other.state, otherMaterial, at);
    expect(duplicate.state.subjects.map((item) => item.effective)).toEqual(["noActiveItems", "active"]);
    expect(duplicate.decisions).toMatchObject([{ decision: "unchanged", reason: "duplicate" }]);
    expect(duplicate.outcomes.some((item) => item.kind === "accepted")).toBe(false);
    expect(duplicate.outcomes.some((item) => item.kind === "deadlineApplied")).toBe(true);
    expect(duplicate.state.persistence.currentGeneration).toBe(other.state.persistence.currentGeneration + 1);
    const runtime = fixtureState({}, { "U-F": other.state.persistence }, "a6");
    const linked = callsWith({ reduceWeatherTimeseriesUnit }).units;
    const owner = ownerFixture("deferred", { ...runtime, units: { ...runtime.units, "U-F": other.state } });
    const routed = receiveOwner({ ...owner, deadlines: { "U-F": { wallTimeMs: at, monotonicMs: null } } },
      { runId: "a6", inputId: "duplicate", result: { kind: "decoded", material: otherMaterial } }, clock(at), linked);
    expect(routed.generationInputIds["U-F"]).toEqual([]);
    const headless = receiveOwner({ ...owner, deadlines: { "U-F": null } }, { runId: "a6", inputId: "headless",
      result: { kind: "decoded", material: fixture("81_05_01_260605_VPWP50_head_missing") } }, clock(DATE), linked);
    // P3-UM-AC11 (1)(6): 断った報は中身を変えず、H43 のカードを足して世代を 1 つ進める。
    const { persistence, ...domain } = headless.state.units["U-F"]!, { persistence: before, ...unchanged } = other.state;
    expect([domain, persistence.currentGeneration, headless.state.unreadable["U-F"]?.map((card) => [card.kind, card.reason])])
      .toEqual([unchanged, before.currentGeneration + 1, [["unreadable", "headMissing"]]]);
    expect(headless.diagnostics).toMatchObject([{ reason: "headMissing", unit: "U-F" }]);
  });
});

describe("P3-LIFETIME-AND-EEW-GATE-001 U-F retention", () => {
  it("P3-LIFE-T04 regression / AC05,AC06 (F11): a P10D active outlives ReportDateTime + 7 days and is reclaimed with its expiry", () => {
    const tenDays = (xml: string) => xml.replace(/<Duration>[^<]*<\/Duration>/g, "<Duration>P10D</Duration>");
    const material = fixture("81_09_01_260605_VPWP50", tenDays);
    const report = Date.parse(material.reportDateTimeRaw);
    const week = 7 * 86_400_000;
    const deadline = (state: WeatherTimeseriesUnitState, wallTimeMs: number) =>
      reduceWeatherTimeseriesUnit(state, { kind: "deadline", clock: clock(wallTimeMs) });
    const roundTrip = (state: WeatherTimeseriesUnitState) =>
      weatherTimeseriesUnitCodec.decode(JSON.parse(JSON.stringify(weatherTimeseriesUnitCodec.encode(state))));
    const adopted = receive(empty(), material, report).state;
    const validUntil = first(adopted).validUntil!;
    expect(validUntil).toBeGreaterThan(report + week);
    expect(first(adopted)).toMatchObject({ effective: "active", retainUntil: validUntil });
    const afterWeek = deadline(adopted, report + week).state;
    const beforeEnd = deadline(afterWeek, validUntil - 1).state;
    for (const state of [adopted, afterWeek, beforeEnd]) {
      expect(state.subjects.map((item) => item.effective)).toEqual(["active"]);
      expect(roundTrip(state).kind).toBe("restored");
    }
    const ended = deadline(beforeEnd, validUntil);
    expect(ended.decisions).toEqual([{ subject: first(adopted).subject, operation: "normal", decision: "changed",
      reason: null, change: "semantic", currentEstablished: null }]);
    expect(ended.outcomes).toMatchObject([{ kind: "deadlineApplied", subjects: [{ transition: "noActiveItems" }] }]);
    expect([ended.state.subjects, roundTrip(ended.state).kind]).toEqual([[], "restored"]);

    // 旧式（報時刻＋7 日）で保存した subject は新式へ引き上げずに読む。
    const legacy = { ...weatherTimeseriesUnitCodec.encode(adopted) };
    const restored = weatherTimeseriesUnitCodec.decode(JSON.parse(JSON.stringify({ ...legacy,
      subjects: legacy.subjects.map((item) => ({ ...item, retainUntil: report + week })) })));
    expect(restored.kind === "restored" ? restored.state.subjects[0].retainUntil : null).toBe(report + week);

    // 容量で unavailable として採用した P10D の報は報時刻＋7 日に置き直す（normal の retainUntil を引き継ぐと decode が拒否する）。
    const seed = receive(empty(), fixture(unknown)).state;
    const blockerItem = { ...first(seed), subject: "normal/VPWP50/blocker", source: { ...first(seed).source!, subject: "normal/VPWP50/blocker" } };
    const blocker = inflated({ ...seed, subjects: [blockerItem] }, LIMIT - 512 * PENDING_MARK_BYTES - 1_000);
    // 時計は blocker の validUntil より前（DATE）。報時刻より後の時計だと blocker が先に失効して容量が空く。
    const pressed = receive(blocker, material).state;
    const unavailable = pressed.subjects.find((item) => item.subject === first(adopted).subject);
    expect(unavailable).toMatchObject({ effective: "unavailable", validUntil: null, retainUntil: report + week });
    expect(roundTrip(pressed).kind).toBe("restored");
  });
});

describe("P3-WEATHER-SHAPE-001 U-F reading", () => {
  const big = "81_01_01_260129_VPWP50", localArea = "81_07_01_260605_VPWP50_local_area";
  const bigXml = readFileSync(`test/fixtures/${big}.xml`, "utf8");
  const atReport = (name: string, transform?: (xml: string) => string) => {
    const material = fixture(name, transform);
    return receive(empty(), material, Date.parse(material.reportDateTimeRaw));
  };
  // 読めない所の印（P3-UM-AC15）は比べない（印は unreadable-mark.test.ts の P3-UM-T15・T16）。
  const json = (result: ReturnType<typeof receive>) => JSON.stringify({ ...first(result.state), unreadable: undefined });
  const plainBig = json(atReport(big)), plainLocal = json(atReport(localArea));
  const significancyBase = /(<SignificancyPart>\s*<Base>)/;

  // regression（構造的欠陥台帳 89）: W1 の VPWP50 の約 6 割は Base と Base/Local の直下の付加事項で報ごと拒否されていた。
  it("P3-WS-T01 regression / P3-WS-AC01: an Addition under Base or Base/Local is skipped silently, with or without refID", () => {
    for (const attributes of ["", ' refID="1"']) {
      const addition = `<Addition${attributes}><Note>うねり</Note></Addition>`;
      const inBase = atReport(big, (xml) => xml.replace(significancyBase, `$1${addition}`));
      const inLocal = atReport(localArea, (xml) => xml.replace("<AreaName>陸上</AreaName>", `<AreaName>陸上</AreaName>${addition}`));
      for (const [label, result, plain] of [["Base", inBase, plainBig], ["Base/Local", inLocal, plainLocal]] as const) {
        expect([label, attributes, result.decisions[0].decision, result.diagnostics]).toEqual([label, attributes, "changed", []]);
        expect(json(result), label).toBe(plain);
      }
    }
  });

  // contractBoundary: 値の名前でなく period として読めない要素は INFO 1 件に数える。門の決定によらず出す。値の名前の refID の欠けは今どおり拒否。
  it("P3-WS-T02 contractBoundary / P3-WS-AC02: unread elements give one INFO per accepted receive, also on a duplicate", () => {
    const material = fixture(big, (xml) => xml.replace(significancyBase, "$1<Remark>x</Remark><Remark>x</Remark>"));
    const skipped = { level: "INFO", component: "weather-timeseries", reason: "weatherTimeseriesElementSkipped", inputId: big, unit: "U-F", count: 2 };
    const once = receive(empty(), material, Date.parse(material.reportDateTimeRaw));
    expect([once.decisions[0].decision, once.diagnostics]).toEqual(["changed", [skipped]]);
    const twice = receive(once.state, material, Date.parse(material.reportDateTimeRaw));
    expect([twice.decisions, twice.diagnostics]).toMatchObject([[{ decision: "unchanged", reason: "duplicate" }], [skipped]]);
    const noRef = fixture(big, (xml) => xml.replace('<Significancy refID="1" type="大雨浸水危険度">', '<Significancy type="大雨浸水危険度">'));
    const rejected = receive(once.state, noRef, Date.parse(noRef.reportDateTimeRaw));
    expect(rejected.decisions).toMatchObject([{ decision: "rejected", reason: "requiredStructureMissing" }]);
    expect(rejected.state).toBe(once.state);
    // 値の名前に無い要素でも欠けなく読めれば period で、INFO に数えない。同じ鍵の 2 個目だけを読み飛ばして数える（P3-WS-D-ADDITION の (b)）。
    const foo = fixture(big, (xml) => xml.replace(significancyBase, '$1<Foo refID="1"/><Foo refID="1"/>'));
    const read = receive(empty(), foo, Date.parse(foo.reportDateTimeRaw));
    expect([read.decisions[0].decision, read.diagnostics]).toEqual(["changed", [{ ...skipped, count: 1 }]]);
    expect(first(read.state).periods.filter((row) => first(read.state).strings[row[6]] === "Foo")).toHaveLength(1);
  });

  // acceptance: 要約の U-F の行の最高区分。既知の最大が advisory 以上ならそのまま、below 以下で未知があれば区分不明（null）。
  it("P3-WS-T03 acceptance / P3-WS-AC03: an unknown code turns a none/below summary into null but leaves advisory", async () => {
    const summary = async (transform: (xml: string) => string) => {
      const start = await startup({ wallTimeMs: DATE, monotonicMs: 1 });
      const next = await step(start.state, received("run", decode(unknown, "VPWP50", transform), { wallTimeMs: DATE + 60_000, monotonicMs: 2 }));
      const { snapshot } = projected(projectSnapshot(projectionInput(next, DATE + 60_000), null));
      return { normal: snapshot.current.weatherTimeseries.items[0], warning: snapshot.current.weatherCurrent.items };
    };
    const advisory = await summary((xml) => xml.replace("<Code>31</Code>", "<Code>20</Code>"));
    const unclear = await summary((xml) => xml.replace("<Code>31</Code>", "<Code>01</Code>"));
    const below = await summary((xml) => xml.replace("<Code>31</Code>", "<Code>01</Code>").replace("<Code>99</Code>", "<Code>01</Code>")
      .replace("<Code>12</Code>", "<Code>01</Code>"));
    expect([advisory.normal.highestSeverity, unclear.normal.highestSeverity, below.normal.highestSeverity]).toEqual(["advisory", null, "below"]);
    expect([unclear.normal.unknownCode, unclear.normal.activeCount, below.normal.unknownCode]).toEqual([{ unknown: 2 }, 1, {}]);
    expect([unclear.warning, below.warning]).toEqual([advisory.warning, advisory.warning]);
  });

  // contractBoundary: 外の階層の知らない子は読まずに残りを今どおり読み、WARN を 1 件出す（count は報の period の数）。
  it("P3-WS-T05 contractBoundary / P3-WS-AC10,AC02: an unknown child outside the value level keeps the rest and counts its scope", () => {
    const scope = (count: number) => [{ level: "WARN", component: "weather-timeseries", reason: "weatherTimeseriesScopeUnclear", inputId: big, unit: "U-F", count }];
    const firstKind = /<Kind>[\s\S]*?<\/Kind>/.exec(bigXml)![0], all = first(atReport(big).state).periods.length;
    const inKind = atReport(big, (xml) => xml.replace("<Kind>", "<Kind><Remark>x</Remark>"));
    expect([json(inKind), inKind.diagnostics]).toEqual([plainBig, scope(all)]);
    const inTime = atReport(big, (xml) => xml.replace('<TimeDefine timeId="1">', '<TimeDefine timeId="1"><Remark>x</Remark>'));
    expect([json(inTime), inTime.diagnostics]).toEqual([plainBig, scope(all)]);
    // 知らないものだけの Property は period 0 のまま受理し、ほかの Property の period は差し込む前と同じ。
    const newPart = fixture(big, (xml) => xml.replace(/<SignificancyPart>[\s\S]*?<\/SignificancyPart>/, "<NewPart>x</NewPart>"));
    const onlyNew = receive(empty(), newPart, Date.parse(newPart.reportDateTimeRaw));
    const kept = all - (firstKind.split("refID=").length - 1);
    expect([onlyNew.decisions[0].decision, onlyNew.diagnostics, first(onlyNew.state).periods.length]).toEqual(["changed", scope(kept), kept]);
    expect(storedMeaning(first(onlyNew.state))).toEqual(xmlMeaning(newPart));
    // 報全体が知らないものだけなら period 0 件で拒否する（なしに読み替えない）。
    const seeded = atReport(big).state;
    const onlyRemarks = fixture(big, (xml) => xml.replace(/<Kind>[\s\S]*?<\/Kind>/g, "<Kind><Remark>x</Remark></Kind>"));
    const rejected = receive(seeded, onlyRemarks, Date.parse(onlyRemarks.reportDateTimeRaw));
    expect([rejected.decisions, rejected.state]).toMatchObject([[{ decision: "rejected", reason: "requiredStructureMissing" }], seeded]);
    expect(rejected.state).toBe(seeded);
  });
});

// P3-NL-AC08 (1)(4)・AC15 (4): started の pending は復元で外れ、failed・null の pending は欄ごと戻る（U-F は印を持たない）。
it("P3-NL-T07 contractBoundary / AC08・AC15 (4): U-F restores failed and null pending with their fields and drops a started one", () => {
  const intent = (id: string, channel: "desktop" | "sound"): NotificationIntent => ({ unit: "U-F", id, disposition: "pending", expiresAt: DATE + 60_000,
    subject: "normal/VPWP50/test", operation: "normal", channel, transition: "activated",
    source: { inputId: "restore", origin: "replay", operation: "normal", family: "VPWP50", subject: "normal/VPWP50/test",
      reportDateTimeRaw: new Date(DATE).toISOString(), controlDateTimeRaw: new Date(DATE).toISOString(), serialRaw: "", infoTypeRaw: "発表" },
    payload: { title: "restore", body: "restore" }, createdAt: DATE, nextAttemptAt: DATE, attempts: 0, configRevision: "test",
    lastAttempt: null, replayed: false, priorityGroup: "other" });
  expectRestoreStarted({ intents: [intent("a", "desktop"), intent("b", "sound")], make: (intents) => ({ ...empty(), intents }),
    restore: (state, at) => reduceWeatherTimeseriesUnit(empty(), { kind: "restore", persisted: weatherTimeseriesUnitCodec.encode(state), clock: at }) });
});

// 受入条件 P4-RL-T05 (b)（P4-REMOVAL-LOSS-001 の AC05 (3)）: U-F の容量の退去を H39 に数える。数えるのは最後に採用した state に残った分だけ。
describe("P4-RL-T05 (b) acceptance: U-F capacity evictions count as seriesCapacityEvicted", () => {
  const runtime = fixtureState({}, {}, "a6"), linked = callsWith({ reduceWeatherTimeseriesUnit }).units;
  const counted = (state: WeatherTimeseriesUnitState, material: DecodedMaterial) => receiveOwner(ownerFixture("deferred", { ...runtime, units: { ...runtime.units, "U-F": state } }),
    { runId: "a6", inputId: "evict", result: { kind: "decoded", material } }, clock(DATE), linked).state.losses["U-F"]?.find((row) => row.reason === "seriesCapacityEvicted")?.count ?? 0;
  const bytes = (state: WeatherTimeseriesUnitState) => serializedEnvelope({ schemaVersion: state.schemaVersion, unit: "U-F", generation: 0, capturedAt: 0,
    payload: weatherTimeseriesUnitCodec.encode(state), sha256: "0".repeat(64) }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + marksOf(state);

  it("counts one for a training record whose lastKnown alone is dropped, one for a dropped subject, and none for a refused input", () => {
    const seed = receive(empty(), fixture(unknown)).state, normal = first(seed);
    const blocker = { ...normal, subject: "normal/VPWP50/blocker", source: { ...normal.source!, subject: "normal/VPWP50/blocker" } };
    const kept = { strings: normal.strings, attributes: normal.attributes, values: normal.values, series: normal.series, areas: normal.areas, locals: normal.locals,
      kinds: normal.kinds, periods: normal.periods };
    const training = { ...normal, subject: "training/VPWP50/office", operation: "training" as const, source: { ...normal.source!, subject: "training/VPWP50/office", operation: "training" as const },
      effective: "unavailable" as const, unavailableReason: "capacityExceeded" as const, periods: [], lastKnown: kept };
    delete (training as { unreadable?: unknown }).unreadable; // 読めない所の印は active にだけ置ける
    const base: WeatherTimeseriesUnitState = { ...seed, subjects: [blocker, training] };
    const added = bytes({ ...base, subjects: [...base.subjects, normal] }) - bytes(base), lastKnown = bytes(base) - bytes({ ...base, subjects: [blocker, { ...training, lastKnown: null }] });
    // lastKnown を外せば収まる重さ: 新しい subject の分だけ越え、lastKnown の半分の余りが残る。
    const stripped = receive(inflated(base, LIMIT - added + Math.floor(lastKnown / 2)), fixture(unknown));
    expect([stripped.decisions[0].decision, stripped.state.subjects.find((item) => item.subject === training.subject)?.lastKnown]).toEqual(["changed", null]);
    expect(stripped.diagnostics).toContainEqual({ level: "INFO", component: "weather-timeseries", reason: "seriesCapacityEvicted", unit: "U-F", count: 1 });
    expect(counted(inflated(base, LIMIT - added + Math.floor(lastKnown / 2)), fixture(unknown))).toBe(1);
    // subject を外す: 512 件の器で、最も古い訓練の subject を外して新しい官署を入れる。
    const subjects = Array.from({ length: 512 }, (_, index) => ({ ...normal, subject: `normal/VPWP50/office${index}`, source: { ...normal.source!, subject: `normal/VPWP50/office${index}` } }));
    const full: WeatherTimeseriesUnitState = { ...seed, subjects: [{ ...subjects[0], subject: "training/VPWP50/office0", operation: "training",
      source: { ...subjects[0].source!, subject: "training/VPWP50/office0", operation: "training" } }, ...subjects.slice(1)] };
    const other = fixture(unknown, (xml) => xml.replaceAll("稚内地方気象台", "new-office"));
    expect(receive(full, other).diagnostics).toContainEqual({ level: "INFO", component: "weather-timeseries", reason: "seriesCapacityEvicted", unit: "U-F", count: 1 });
    expect(counted(full, other)).toBe(1);
    // 拒否で戻した仮の state（lastKnown と訓練の subject を外しても収まらない）の分は数えない。
    const heavy = inflated(base, LIMIT + bytes(base));
    const refused = receive(heavy, fixture(unknown));
    expect([refused.decisions[0].decision, refused.diagnostics.some((item) => item.reason === "seriesCapacityEvicted")]).toEqual(["capacityExceeded", false]);
    expect(counted(heavy, fixture(unknown))).toBe(0);
  });
});

// 受入条件 P4-RL-T01（表 §1.2 の U-F の行、P4-RL-AC02）: U-F は subject を外す差分だけが表示から消える（容量の退去は evicted、retainUntil の削除は retentionEnded）。
// 時計の確認待ちの保留の印は subject を noActiveItems に見せたまま表示に残すので、差分の after は null にならず理由は付かない。
it("P4-RL-T01 acceptance / P4-RL-AC02: U-F removals are evicted and retentionEnded", () => {
  const removals = (step: ReturnType<typeof reduceWeatherTimeseriesUnit>) => step.displayChanges.flatMap((change) => change.after == null ? [[change.subject, change.removal, change.dueWallMs ?? null]] : []);
  const seed = receive(empty(), fixture(unknown)).state, normal = first(seed);
  const subjects = Array.from({ length: 512 }, (_, index) => ({ ...normal, subject: `normal/VPWP50/office${index}`, source: { ...normal.source!, subject: `normal/VPWP50/office${index}` } }));
  const full: WeatherTimeseriesUnitState = { ...seed, subjects: [{ ...subjects[0], subject: "training/VPWP50/office0", operation: "training",
    source: { ...subjects[0].source!, subject: "training/VPWP50/office0", operation: "training" } }, ...subjects.slice(1)] };
  const pending = reduceWeatherTimeseriesUnit(seed, { kind: "deadline", clock: clock(normal.validUntil!), basis: "unverified" });
  expect([
    removals(receive(full, fixture(unknown, (xml) => xml.replaceAll("稚内地方気象台", "new-office")))),
    removals(reduceWeatherTimeseriesUnit(seed, { kind: "deadline", clock: clock(normal.retainUntil) })),
    [pending.displayChanges.length, removals(pending)],
  ]).toEqual([
    [["training/VPWP50/office0", "evicted", null]],
    [[normal.subject, "retentionEnded", normal.retainUntil]],
    [1, []],
  ]);
});

// 実不具合の再発防止 P4-TLT-T10（P4-TLT-AC08 (17)）: 判定と端末が同じ報を読む時、本文を読むのは 1 回。無いと、時系列の報が届くたびに 22〜39 ms 遅れる。
it("P4-TLT-T10 regression / P4-TLT-AC08 (17): one report is read once, however many readers ask, and another report is read on its own", () => {
  const material = fixture(unknown), read = inspect(material);
  expect(inspect(material)).toBe(read);
  expect(inspect(fixture(unknown))).not.toBe(read);
});
