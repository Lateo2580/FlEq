import { describe, expect, it, vi } from "vitest";

import { delivered, expectRestoreStarted } from "../notice-ledger/notice-fixture";
import type { JsonValue } from "../../contracts/p2-shared-runtime.types";
import type {
  TsunamiAreaClass, TsunamiForecastSubject, TsunamiIntent, TsunamiObservationSubject, TsunamiTransitionRecord, TsunamiUnitState,
  TsunamiUnitStep,
} from "../../contracts/p3-tsunami-unit.types";
import corpus from "../../tools/corpus/sequences.json";
import manifest from "../../tools/corpus/manifest.json";
import { CheckpointCoordinator, INPUT_BOUNDARY_MAX_BYTES, LOSS_TALLY_MAX_BYTES, UNREADABLE_CARDS_MAX_BYTES, hashEnvelope, serializedEnvelope } from "../../src/checkpoint/checkpoint";
import { deliveryGrowth } from "../../src/notification-delivery/delivery-growth";
import { PENDING_MARK_BYTES } from "../../src/units/expiry";
import { unreadableMarkBytes } from "../../src/units/unreadable";
import { withLongestMarks } from "../unreadable-mark/longest-mark";
import { linkedUnitCodecs, linkedUnitTable, nodeCheckpointFileSystem } from "../../src/runtime/composition-root";
import { capturedOwner, checkpointResultOwner, intentUpdateOwner, receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { selectNotificationAttempt } from "../../src/notification-delivery/notification-delivery";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UnitTable } from "../../contracts/p3-unit-table.types";
import type { OwnerReply } from "../../contracts/p3-execution-split.types";
import type { CheckpointFileSystem } from "../../src/checkpoint/checkpoint";
import { OwnerHost } from "../../src/runtime/owner-host";
import { envelope } from "../execution-split/owner-harness";
import type { NotificationAttempt } from "../../contracts/p2-notification-delivery.types";
import { classifyHeadType, placeOfHeadType } from "../../src/runtime/unit-coverage";
import { recoveryNotices, toTsunamiView, tsunamiUnitCodec } from "../../src/units/tsunami/tsunami-unit"; import { projected, wire } from "../display-wire/display-wire-fixture";
import { freshState } from "../../src/units/notice-mark";
import { versionKey } from "../../src/contracts-revision/version";
import { clock, decodeFixture, decodeXml, emptyState, fixtureXml, observation, receive, run, sentLater, vtse41 } from "./tsunami-fixture"; import type { Area } from "./tsunami-fixture";

const EVENT = "20110311144640";
// P4-TSW-RES-03: 受理と読み戻しの世代の上限。maxEnvelopeBytes は 3 つの運用区分の到達の字の分（65,536 ずつ）だけ広い。計量からも到達の字を除く。
const GENERATION = tsunamiUnitCodec.maxEnvelopeBytes! - 196_608;
const withoutArrivals = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item: unknown) => key === "arrivals" ? undefined : item)) as JsonValue;
const SUBJECT = `normal/VTSE41/${EVENT}`;
const changed = (step: TsunamiUnitStep) => step.decisions[0];
const facts = (step: TsunamiUnitStep) => {
  const outcome = step.outcomes.find((item) => item.kind === "accepted");
  if (outcome?.kind !== "accepted") throw new Error("no accepted outcome");
  return outcome.subjects[0].facts;
};
const transitionsOf = (step: TsunamiUnitStep) => facts(step).areaTransitions as readonly TsunamiTransitionRecord[];
const forecast = (state: TsunamiUnitState, subject = SUBJECT) => state.forecasts.find((item) => item.subject === subject);

// P3-C5-E01-SERIES の期待を XML から独立に出す（Q-ENUM.kindTable と I-U-T.forecastSemantics の式）。
const RANK: Readonly<Record<string, number>> = { "52": 4, "53": 4, "51": 3, "62": 2, "71": 1, "72": 1, "73": 1, "50": 0, "60": 0, "00": 0 };
function bodyKinds(xml: string): Map<string, string> {
  const body = xml.slice(xml.indexOf("<Body"));
  return new Map([...body.matchAll(/<Area><Name>[^<]*<\/Name><Code>(\d{3})<\/Code><\/Area>\s*<Category>\s*<Kind><Name>[^<]*<\/Name><Code>(\d+)<\/Code>/g)]
    .map((match) => [match[1], match[2]]));
}
function expectedTransitions(before: Map<string, string>, after: Map<string, string>, wasActive: boolean): string[] {
  const result: string[] = [];
  for (const code of new Set([...after.keys(), ...before.keys()])) {
    const from = RANK[before.get(code) ?? "00"], to = RANK[after.get(code) ?? "00"];
    const transition = from === 0 ? to === 0 ? null : wasActive ? "expanded" : "issued" : to === 0 ? "released"
      : to > from ? "upgraded" : to < from ? "downgraded" : null;
    if (transition != null) result.push(`${code}:${transition}`);
  }
  return result.sort();
}

function intentsOf(subject: string, count: number, level: TsunamiIntent["payload"]["level"], from: number): TsunamiIntent[] {
  const operation = subject.startsWith("training") ? "training" : "normal";
  return Array.from({ length: count }, (_, index) => ({ id: `U-T:${subject}:seed${index}:desktop`, unit: "U-T", subject, operation,
    source: { inputId: `seed-${index}`, origin: "replay", operation, family: subject.includes("VTSE41") ? "VTSE41" : "VTSE51", subject,
      reportDateTimeRaw: "2099-01-01T09:00:00+09:00", controlDateTimeRaw: "2099-01-01T00:00:00Z", serialRaw: "", infoTypeRaw: "発表" }, transition: "updated", channel: "desktop",
    payload: { domain: "tsunami", level, title: "試験", body: "試験" }, createdAt: from + index, expiresAt: from + index + 180_000,
    nextAttemptAt: from + index, attempts: 0, configRevision: "test", disposition: "pending", ...freshState("U-T", operation, level === "warning" || level === "critical") }));
}

// 実 byte が 131,072 ちょうどで、配送の更新の予約を足すと超える pending（P3-IUR-AC01）。
function reserveOver(intent: Record<string, unknown>): Record<string, unknown>[] {
  const make = (index: number, pad: number) => ({ ...intent, id: `fit-${index}`, disposition: "pending",
    payload: { ...(intent.payload as Record<string, unknown>), body: "x".repeat(1 + pad) } });
  const items = Array.from({ length: 64 }, (_, index) => make(index, 0));
  items[0] = make(0, 131_072 - Buffer.byteLength(JSON.stringify(items)));
  if (Buffer.byteLength(JSON.stringify(items)) !== 131_072) throw new Error("pending is not 131,072 bytes");
  return items;
}

describe("P3-TSUNAMI-UNIT-001 U-T reducer", () => {
  // contractBoundary: Q-ENUM の順と原子性、P3-C5-KIND-ENUM=B、coverage と実行場所（AC01）。
  it("P3-C5-T01 contractBoundary / AC01: first reason only, unchanged state, legal reduced forms and the U-T route", () => {
    const base = emptyState();
    const at = clock(Date.parse("2099-01-01T09:00:00+09:00"));
    const reject = (xml: string, headType: string) => {
      const step = receive(base, decodeXml(xml, headType), at);
      expect(step.state).toBe(base);
      expect(step.intents).toEqual([]);
      expect(step.diagnostics).toHaveLength(1);
      const decision = changed(step);
      return decision.decision === "rejected" ? decision.reason : decision.decision;
    };
    const area = (code: string, kind = "51") => ({ code, name: `区域${code}`, kind });
    const cases: [string, string, string][] = [
      [vtse41({ eventId: "", at: "2099-01-01T09:00:00+09:00", areas: [] }), "VTSE41", "identityMissing"],
      [vtse41({ eventId: "2099010100001", at: "2099-01-01T09:00:00+09:00", areas: [area("311")] }), "VTSE41", "identityInvalid"],
      [vtse41({ at: "2099-01-01T09:00:00+09:00", areas: [] }), "VTSE41", "requiredStructureMissing"],
      [vtse41({ at: "2099-01-01T09:00:00+09:00", areas: [{ ...area("311"), kindName: "新しい区分" }] }).replace("<Code>51</Code></Kind>", "</Kind>"), "VTSE41", "requiredStructureMissing"],
      [vtse41({ at: "2099-01-01T09:00:00+09:00", areas: [area("31")] }), "VTSE41", "requiredStructureInvalid"],
      [vtse41({ at: "2099-01-01T09:00:00+09:00", areas: [area("311"), area("311", "62")] }), "VTSE41", "requiredStructureInvalid"],
      // 存在が妥当性より先（Q-ENUM.priorityRule）。
      [vtse41({ at: "2099-01-01T09:00:00+09:00", areas: [area("31"), area("312")] }).replace("<Name>津波警報</Name><Code>51</Code></Kind></Category></Item></Forecast>",
        "<Code>51</Code></Kind></Category></Item></Forecast>"), "VTSE41", "requiredStructureMissing"],
      [observation({ at: "2099-01-01T09:00:00+09:00", serial: 1, stations: [{ code: "21001" }] }).replace("<Code>21001</Code>", ""), "VTSE51",
        "requiredStructureMissing"],
      [observation({ at: "2099-01-01T09:00:00+09:00", serial: 1, stations: [{ code: "21001" }, { code: "21001" }] }), "VTSE51", "requiredStructureInvalid"],
      [fixtureXml("61_11_01_250206_VTSE52").replace("<Area><Name>岩手県</Name><Code>210</Code></Area>", ""), "VTSE52", "requiredStructureInvalid"],
    ];
    expect(cases.map(([xml, headType]) => reject(xml, headType))).toEqual(cases.map(([, , reason]) => reason));

    // P3-C5-KIND-ENUM=B: 表外の Kind は unknown（警報と同じ重さ）、Area/Code の無い区域は unkeyedAreas。
    const unknown = receive(base, decodeXml(vtse41({ at: "2099-01-01T09:00:00+09:00", areas: [{ code: "311", name: "千葉県内房", kind: "99",
      kindName: "新しい区分" }] }), "VTSE41"), at);
    expect(forecast(unknown.state, "normal/VTSE41/20990101000011")).toMatchObject({ effective: "active",
      areas: [{ code: "311", areaClass: "unknown", kindName: "新しい区分" }] });
    expect(unknown.intents.map((item) => [item.payload.level, item.payload.title])).toEqual([["warning", "新しい区分"], ["warning", "新しい区分"]]);
    const unkeyed = receive(base, decodeXml(vtse41({ at: "2099-01-01T09:00:00+09:00", areas: [{ name: "名前だけの区域", kind: "51" }] }),
      "VTSE41"), at);
    expect(forecast(unkeyed.state, "normal/VTSE41/20990101000011")).toMatchObject({ effective: "active", areas: [],
      unkeyedAreas: [{ name: "名前だけの区域", kindCode: "51" }] });
    // 変化に数えないので緊急群に入らず normal（残った区分の段階）。
    expect(transitionsOf(unkeyed)).toEqual([]);
    expect(unkeyed.intents.map((item) => item.payload.level)).toEqual(["normal", "normal"]);
    // 取消の Body 縮退と VTSE52 の空 Area は合法。
    for (const [file, headType] of [["38-39_03_01_210805_VTSE41", "VTSE41"], ["38-39_03_03_210805_VTSE51", "VTSE51"],
      ["61_11_01_250206_VTSE52", "VTSE52"]] as const) {
      const material = decodeFixture(file, headType);
      expect(changed(receive(base, material, clock(Date.parse(material.reportDateTimeRaw)))).decision, file).toBe("changed");
    }

    for (const headType of ["VTSE41", "VTSE51", "VTSE52"]) {
      expect(classifyHeadType(headType)).toEqual({ status: "ready", unit: "U-T" });
      expect(placeOfHeadType(headType)).toBe("urgent");
    }
    // 一入力は U-T だけへ届き、U-E の state は同じ参照のまま。
    const owner = restoreOwner({ runId: "run", place: "urgent", clock: at, restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" }, "U-Q": { kind: "empty" },
      "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } },
      linkedUnitTable, linkedUnitCodecs).state;
    const material = decodeFixture("32-39_11_02_250206_VTSE41", "VTSE41");
    const routed = receiveOwner(owner, { runId: "run", inputId: material.inputId, result: { kind: "decoded", material } },
      clock(Date.parse(material.reportDateTimeRaw)), linkedUnitTable);
    expect(routed.changedUnits).toEqual(["U-T"]);
    expect(routed.state.units["U-E"]).toBe(owner.units["U-E"]);
  });

  // acceptance: I-U-T.forecastSemantics と Q-ENUM.revisionOrder（AC02・AC06）。
  it("P3-C5-T02 acceptance / AC02,AC06: real series, correction, cancellation, re-adoption, releases and operation isolation", () => {
    const xml = ["32-39_11_02_250206_VTSE41", "32-39_11_09_250206_VTSE41", "32-39_11_11_250206_VTSE41"].map(fixtureXml);
    const times = [1_299_822_540_001, 1_299_823_200_000, 1_299_823_920_000];
    const first = receive(emptyState(), decodeXml(xml[0], "VTSE41"), clock(times[0]));
    const classes = (state: TsunamiUnitState) => forecast(state)!.areas.reduce<Partial<Record<TsunamiAreaClass, number>>>((count, area) =>
      ({ ...count, [area.areaClass]: (count[area.areaClass] ?? 0) + 1 }), {});
    expect(classes(first.state)).toEqual({ majorWarning: 3, warning: 5, advisory: 15, forecast: 20 });
    expect(transitionsOf(first).map((item) => `${item.areaCode}:${item.transition}`).sort())
      .toEqual(expectedTransitions(new Map(), bodyKinds(xml[0]), false));
    expect(facts(first).series).toBe("escalation");
    expect(toTsunamiView(first.state).forecasts.map((item) => item.subject)).toEqual([SUBJECT]);
    expect(first.displayChanges).toMatchObject([{ unit: "U-T", subject: SUBJECT, before: null, after: { unit: "U-T", current: { effective: "active" } } }]);
    let state = first.state;
    for (const index of [1, 2]) {
      const step = receive(state, decodeXml(xml[index], "VTSE41"), clock(times[index]));
      expect(transitionsOf(step).map((item) => `${item.areaCode}:${item.transition}`).sort(), `report ${index}`)
        .toEqual(expectedTransitions(bodyKinds(xml[index - 1]), bodyKinds(xml[index]), true));
      // 報ごとに区域集合を置き換える（報に無い区域は none）。
      expect(forecast(step.state)!.areas.map((area) => area.code).sort()).toEqual([...bodyKinds(xml[index]).keys()].sort());
      if (index === 1) {
        expect(transitionsOf(step)).toEqual([{ areaCode: "201", from: "warning", to: "majorWarning", transition: "upgraded" }]);
        // corpus の訂正は元の報と Control/DateTime が同じなので、後の送信にして新しい版として受ける（P3-VM-AC03）。
        const correction = receive(step.state, decodeFixture("synthetic_VTSE41_correction", "VTSE41", sentLater), clock(times[1] + 1));
        expect(changed(correction)).toMatchObject({ decision: "changed", change: "semantic" });
        expect(facts(correction)).toMatchObject({ areaTransitions: [], series: "none" });
        expect(forecast(correction.state)!.areas.find((area) => area.code === "250")!.maxHeight?.value).toMatchObject({ value: 10 });
      }
      state = step.state;
    }
    const cancel = receive(state, decodeFixture("synthetic_VTSE41_cancel", "VTSE41"), clock(1_299_823_920_001));
    // 取消は ReportDateTime 15:05 で 15:12 の報より古いので stale。15:12 より新しい取消を作って確かめる。
    expect(changed(cancel)).toMatchObject({ decision: "unchanged", reason: "stale" });
    const later = (raw: string) => raw.replace("2011-03-11T15:05:00+09:00", "2011-03-11T15:20:00+09:00")
      .replace("2011-03-11T06:05:00Z", "2011-03-11T06:20:00Z");
    const cancelled = receive(state, decodeFixture("synthetic_VTSE41_cancel", "VTSE41", later), clock(1_299_824_400_000));
    expect(forecast(cancelled.state)).toMatchObject({ effective: "cancelled", areas: [], unkeyedAreas: [] });
    expect(toTsunamiView(cancelled.state).forecasts).toEqual([]);
    expect(cancelled.displayChanges).toMatchObject([{ subject: SUBJECT, after: null }]);
    expect(changed(receive(cancelled.state, decodeFixture("32-39_11_11_250206_VTSE41", "VTSE41"), clock(1_299_824_400_001))))
      .toMatchObject({ decision: "unchanged", reason: "stale" });
    expect(changed(receive(cancelled.state, decodeFixture("synthetic_VTSE41_cancel", "VTSE41", later), clock(1_299_824_400_001))))
      .toMatchObject({ decision: "unchanged", reason: "duplicate" });
    // 取消より新しい報は直前を全区域 none として採用し直す。
    const reissued = receive(cancelled.state, decodeXml(sentLater(xml[2].replace(/2011-03-11T15:12:00\+09:00/g, "2011-03-11T15:30:00+09:00"),
      18 * 60), "VTSE41"), clock(1_299_825_000_000));
    expect(forecast(reissued.state)!.effective).toBe("active");
    expect(new Set(transitionsOf(reissued).map((item) => item.transition))).toEqual(new Set(["issued"]));

    // 訓練（32-39_12_02）は別 subject。通常の subject は同じ参照のまま。
    const training = receive(state, decodeFixture("32-39_12_02_250206_VTSE41", "VTSE41"), clock(1_472_681_580_001));
    expect(forecast(training.state)).toBe(forecast(state));
    expect(training.state.forecasts.map((item) => item.subject)).toEqual([SUBJECT, "training/VTSE41/20160901071000"]);
    expect(training.intents.map((item) => item.channel)).toEqual(["desktop"]);

    // 降格だけでは active から外さない（P3-C5-AC02）。
    const issued = receive(emptyState(), decodeXml(vtse41({ at: "2099-01-01T09:00:00+09:00", areas: [{ code: "311", name: "千葉県内房", kind: "52" }] }),
      "VTSE41"), clock(4_070_908_800_000));
    const downgraded = receive(issued.state, decodeXml(vtse41({ at: "2099-01-01T09:10:00+09:00",
      areas: [{ code: "311", name: "千葉県内房", kind: "62" }] }), "VTSE41"), clock(4_070_909_400_000));
    expect(forecast(downgraded.state, "normal/VTSE41/20990101000011")!.effective).toBe("active");
    expect(facts(downgraded)).toMatchObject({ series: "deescalation",
      areaTransitions: [{ areaCode: "311", from: "majorWarning", to: "advisory", transition: "downgraded" }] });
    expect(downgraded.displayChanges).toMatchObject([{ after: { current: { effective: "active" } } }]);

    // 通常の解除（REST 本文の注意報解除）と訓練の解除: released は区域を保ち view に載せない。予報だけの再送は duplicate。
    for (const [file, operation] of [["test/fixtures/rest/telegram-body-vtse41-real.xml", "normal"], ["32-39_13_07_250206_VTSE41", "training"]] as const) {
      const material = decodeFixture(file, "VTSE41");
      const released = receive(emptyState(), material, clock(Date.parse(material.reportDateTimeRaw)));
      expect(released.state.forecasts).toMatchObject([{ operation, effective: "released" }]);
      expect(released.state.forecasts[0].areas.length).toBeGreaterThan(0);
      expect(toTsunamiView(released.state).forecasts).toEqual([]);
      expect(released.displayChanges).toEqual([]);
      expect(changed(receive(released.state, decodeFixture(file, "VTSE41"), clock(Date.parse(material.reportDateTimeRaw) + 1))))
        .toMatchObject({ decision: "unchanged", reason: "duplicate" });
    }
  });

  // corpusHistory: O05 の全 step と同じ時刻の食い違い（AC03・AC10、P4-NMK-T06）。
  it("P3-C5-T03 corpusHistory / AC03,AC10: O05 every step, the first of two same-time reports stays in either order, and a later correction replaces it whole", () => {
    const results = replay("O05", 1, 19);
    const stations = (state: TsunamiUnitState, family: "VTSE51" | "VTSE52") => state.observations
      .find((item) => item.family === family)!.stations;
    // results[i] は position i + 1 の結果。
    expect(stations(results[2].state, "VTSE52").map((item) => item.code).sort()).toEqual(["21050", "21090", "21091"]);
    expect(stations(results[2].state, "VTSE51").map((item) => item.code).sort()).toEqual(["20102", "21001", "21002", "21003", "22002"]);
    // ForecastのstationをObservationと混同しない: 32-39_11_10 の Forecast にだけある 20101 は無い。
    expect(stations(results[2].state, "VTSE51").some((item) => item.code === "20101")).toBe(false);
    expect(stations(results[2].state, "VTSE51").find((item) => item.code === "21003")!.maxHeight)
      .toMatchObject({ condition: "重要", height: { value: { kind: "number", value: 3.2 }, condition: "上昇中" } });
    // P4-NMK-AC05 (2)(8): 同じ時刻で中身の違う 2 通は、着いた順によらず先の報を残して未確認の印と WARN を付け、知らせない。後の訂正（O05:7・:15）も同じ時刻なので採らない。
    const codes = (state: TsunamiUnitState, family: "VTSE51" | "VTSE52") => stations(state, family).map((item) => item.code).sort();
    for (const [first, family, kept] of [[4, "VTSE51", ["20102", "21001"]], [8, "VTSE51", ["21002", "21003", "22002"]],
      [12, "VTSE52", ["21090"]], [16, "VTSE52", ["21050", "21091"]]] as const) {
      const [one, second, third] = results.slice(first, first + 3), found = (state: TsunamiUnitState) => state.observations.find((item) => item.family === family)!;
      const { unconfirmed, ...rest } = found(second.state);
      expect([codes(one.state, family), rest, unconfirmed?.subject]).toEqual([kept, found(one.state), rest.subject]);
      expect([second.intents, second.diagnostics.map((item) => [item.level, item.reason])]).toEqual([[], [["WARN", "tsunamiRevisionConflict"]]]);
      expect(stations(third.state, family)).toBe(stations(one.state, family));
      // 後の送信の訂正は新しい版で、観測点と推定の区域を丸ごと置き換え、印を外す。
      const correction = decodeFixture(family === "VTSE51" ? "synthetic_VTSE51_correction" : "synthetic_VTSE52_correction", family, sentLater);
      const corrected = found(receive(third.state, correction, clock(1_299_823_320_001)).state);
      expect([corrected.stations.map((item) => [item.code, item.areaCode]), corrected.unconfirmed]).toEqual([[family === "VTSE51" ? ["21003", "220"] : ["21090", "210"]], undefined]);
    }
    // family 独立: VTSE51 の採用は VTSE52 の watermark を変えない。
    const vtse52 = results[1].state.observations.find((item) => item.family === "VTSE52");
    expect(results[2].state.observations.find((item) => item.family === "VTSE52")).toBe(vtse52);
  });

  // corpusHistory: P4-NMK-T06（P4-NMK-AC05 (1)(4)(7)）。11_10 は釜石（21003、岩手県）の 3.2m だけが高さの値を持つ。
  it("P4-NMK-T06 corpusHistory / P4-NMK-AC05: a newer report replaces the stations whole, and a left-out station takes its area maximum with it", async () => {
    const take = (state: TsunamiUnitState, material: ReturnType<typeof decodeFixture>) => receive(state, material, clock(Date.parse(material.reportDateTimeRaw)));
    const follow = decodeFixture("38-39_02_03_250206_VTSE51", "VTSE51");
    const followed = take(take(emptyState(), decodeFixture("38-39_02_02_250206_VTSE51", "VTSE51")).state, follow).state;
    expect(followed.observations.map((item) => [item.source.inputId, item.stations.map((value) => value.code)])).toEqual([[follow.inputId, ["77203"]]]);

    const offshore = take(emptyState(), decodeFixture("61_11_01_250206_VTSE52", "VTSE52")).state;
    const before = take(offshore, decodeFixture("32-39_11_10_250206_VTSE51", "VTSE51"));
    const after = take(before.state, decodeFixture("32-39_11_10_250206_VTSE51", "VTSE51", (xml) => sentLater(xml)
      .replace(/<Station>(?:(?!<\/Station>)[\s\S])*<Code>21003<\/Code>[\s\S]*?<\/Station>/, "")));
    // 後の射影は前の射影の結果へ差分で当てる（画面に出ていた最大が消える事を見る）。
    const shown = projected(await wire({ tsunami: before.state }, before.displayChanges, null));
    const seen = (step: TsunamiUnitStep, { snapshot }: typeof shown) => [step.state.observations.find((item) => item.family === "VTSE51")!.stations.map((item) => item.code),
      snapshot.current.tsunami.wire.composites[0].observed.map(([code, height]) => [code, height?.v])];
    expect(seen(before, shown)).toEqual([["20102", "21001", "21002", "21003", "22002"], [["210", "3.2"]]]);
    expect(seen(after, projected(await wire({ tsunami: after.state }, after.displayChanges, shown.state)))).toEqual([["20102", "21001", "21002", "22002"], []]);
    expect(after.state.observations.find((item) => item.family === "VTSE52")).toBe(offshore.observations[0]);
  });

  // regression: P4-NMK-T06（P4-NMK-AC05 (2)）。時計を確かめられず画面から外した観測も中身は持つので、同じ時刻の食い違いに印と WARN を付け、画面へは戻さない。
  it("P4-NMK-T06 regression / P4-NMK-AC05 (2): a same-time report that differs from a clock-pending observation leaves the mark, and stays out of view", () => {
    const report = Date.parse("2099-01-01T09:01:00+09:00"), late = clock(report + 86_400_000), basis = "unverified" as const;
    const of = (infoType: "発表" | "訂正", height: string) => decodeXml(observation({ at: "2099-01-01T09:01:00+09:00", serial: 1, infoType, control: "2099-01-01T00:01:00Z",
      stations: [{ code: "21001", height }] }), "VTSE51");
    const pending = run(receive(emptyState(), of("発表", "1.0"), clock(report)).state, { kind: "deadline", clock: late, basis }).state;
    const [record] = pending.observations;
    expect(record.expiryPending).toBe(true);
    const second = (material: ReturnType<typeof of>) => run(pending, { kind: "receive", material, clock: late, basis });
    for (const infoType of ["発表", "訂正"] as const) {
      const material = of(infoType, "2.0"), held = second(material);
      expect([held.state.observations, held.decisions, held.diagnostics.map((item) => [item.level, item.reason]), held.intents, toTsunamiView(held.state).observations]).toEqual([
        [{ ...record, unconfirmed: expect.objectContaining({ inputId: material.inputId }) }], [expect.objectContaining({ decision: "unchanged", reason: "stale" })],
        [["WARN", "tsunamiRevisionConflict"]], [], []]);
    }
    expect(second(of("発表", "1.0"))).toMatchObject({ state: { observations: [record] }, decisions: [{ decision: "unchanged", reason: "duplicate" }], diagnostics: [] });
  });

  // regression: P4-NMK-T06（P4-NMK-AC05 (6)）。同じ取消が後の送信の時刻でもう 1 度届いても、待っている取消の知らせは残り、知らせた後なら 2 回目を作らない。
  it("P4-NMK-T06 regression / P4-NMK-AC05 (6): a resent cancellation advances the compared time only, whether its notice is waiting or delivered", () => {
    const at = clock(Date.parse("2099-01-01T09:02:00+09:00"));
    const cancel = (seconds: number) => decodeXml(observation({ at: "2099-01-01T09:02:00+09:00", serial: 2, infoType: "取消", control: `2099-01-01T00:02:0${seconds}Z` }), "VTSE51");
    const active = receive(emptyState(), decodeXml(observation({ at: "2099-01-01T09:01:00+09:00", serial: 1, stations: [{ code: "21001" }] }), "VTSE51"), at).state;
    const waiting = receive(active, cancel(0), at).state;
    expect(waiting.intents.map((item) => [item.transition, item.channel])).toEqual([["cancelled", "desktop"], ["cancelled", "sound"]]);
    const delivered = run(waiting, { kind: "intentUpdate", clock: at, intentUpdate: waiting.intents.map((item) => ({ ...item, attempts: 1, disposition: "delivered" as const, lossReason: null })) }).state;
    // 間の時刻（00:02:03）の古い報は、送り直しの後には採らない。
    const between = decodeXml(observation({ at: "2099-01-01T09:01:00+09:00", serial: 1, control: "2099-01-01T00:02:03Z", stations: [{ code: "21001" }] }), "VTSE51");
    expect([waiting, delivered].map((state) => {
      const resent = receive(state, cancel(5), at);
      return [changed(resent).decision, resent.intents.length, resent.state.intents.map((item) => item.channel), changed(receive(resent.state, between, at)).decision];
    })).toEqual([["changed", 0, ["desktop", "sound"], "unchanged"], ["changed", 0, [], "unchanged"]]);
  });

  // regression: P4-NMK-T02（P4-NMK-AC02 (4)(6)、P5-46）。
  it("P4-NMK-T02 regression / P4-NMK-AC02 (6): a told observation keeps its evidence through a repeat and the 24 h expiry; an untold one stays silent", () => {
    const T = Date.parse("2099-01-01T09:01:00+09:00"), DAY = 86_400_000;
    const report = (control: string) => decodeXml(observation({ at: "2099-01-01T09:01:00+09:00", serial: 1, stations: [{ code: "21001" }], control }), "VTSE51");
    const cancelled = (state: TsunamiUnitState, wall: number) => receive(state, decodeXml(observation({ at: new Date(wall).toISOString(), serial: 9, infoType: "取消" }), "VTSE51"), clock(wall));
    const kinds = (step: TsunamiUnitStep) => step.intents.map((item) => `${item.channel}:${item.transition}`), ONCE = ["desktop:cancelled", "sound:cancelled"];
    const untold = receive(emptyState(), report("2099-01-01T00:01:01Z"), clock(T)).state;
    const told = run(untold, { kind: "intentUpdate", intentUpdate: delivered(untold.intents), clock: clock(T) }).state;
    const memory = (state: TsunamiUnitState) => run(state, { kind: "deadline", clock: clock(T + DAY) }).state;
    const repeated = memory(receive(told, report("2099-01-01T00:01:05Z"), clock(T)).state), step = cancelled(repeated, T + DAY + 1);
    expect([repeated.observations[0].effective, kinds(step), kinds(cancelled(step.state, T + DAY + 1))]).toEqual(["expired", ONCE, []]);
    expect([kinds(cancelled(memory(untold), T + DAY + 1)), kinds(cancelled(untold, T + 60_000))]).toEqual([[], ONCE]);
    // AC02 (4): 前の保存の possible は unknown と読む。
    const saved = JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(told)).replaceAll('"evidence":"unknown"', '"evidence":"possible"')) as JsonValue;
    expect([JSON.stringify(saved).includes("possible"), tsunamiUnitCodec.decode(saved)]).toMatchObject([true, { kind: "restored", state: { observations: told.observations } }]);
  });

  // contractBoundary: P4-NMK-T07 の観測の欄（P4-NMK-AC06 (1)(2)(4)）。前の版の保存の形は saved-slots/U-T-B.json（main a0156b68 の保存）と同じ欄。
  it("P4-NMK-T07 contractBoundary / P4-NMK-AC06: a save with station revisions, the compared time and fragment keys reads back, and the next save drops them", () => {
    expect(GENERATION).toBe(11_354_432); // P4-NMK-RES-02
    const observedAt = clock(1_299_823_320_000);
    const state = receive(receive(emptyState(), decodeFixture("32-39_11_09_250206_VTSE41", "VTSE41"), observedAt).state,
      decodeFixture("synthetic_VTSE51_fragmentA", "VTSE51"), observedAt).state;
    const old = (compared: string) => { const saved = tsunamiUnitCodec.encode(state);
      return JSON.parse(JSON.stringify({ ...saved, observations: saved.observations.map((item) => ({ ...item, controlDateTimeRaw: compared,
        notice: { ...item.notice, fragments: ["0".repeat(16), "f".repeat(16)] },
        stations: item.stations.map((station) => ({ ...station, revision: { reportDateTimeRaw: item.source.reportDateTimeRaw, serialRaw: "4", infoTypeRaw: "発表" } })) })) })) as JsonValue; };
    const read = (payload: JsonValue) => { const decoded = tsunamiUnitCodec.decode(payload); if (decoded.kind !== "restored") throw new Error(decoded.reason); return decoded.state; };
    const [record] = state.observations, own = record.source.controlDateTimeRaw, merged = "2011-03-11T06:02:10Z";
    // 比べる用の時刻が報の時刻と同じ・古い・読めないなら報の時刻のまま。新しければ引き継ぎ、間の時刻（06:02:05）の古い報を採らない。
    for (const [compared, held, between] of [[own, own, "changed"], ["2011-03-11T06:01:00Z", own, "changed"], ["", own, "changed"], [merged, merged, "unchanged"]] as const) {
      const restored = read(old(compared));
      expect([restored.forecasts, restored.intents, restored.observations]).toEqual([state.forecasts, state.intents,
        [{ ...record, source: { ...record.source, controlDateTimeRaw: held } }]]);
      const next = tsunamiUnitCodec.encode(restored), saved = JSON.parse(JSON.stringify(next)) as JsonValue;
      expect([read(saved).observations, JSON.stringify(saved).match(/"revision"|"fragments"/)]).toEqual([restored.observations, null]);
      expect(next.observations[0]).not.toHaveProperty("controlDateTimeRaw");
      expect([compared, changed(receive(restored, decodeFixture("synthetic_VTSE51_fragmentB", "VTSE51", (xml) => sentLater(xml, 5)), observedAt)).decision]).toEqual([compared, between]);
    }
  });

  // contractBoundary: P3-C5-CAPACITY=A の 4 つの上限、退去の順、normal の保護、計算量（AC04）。
  it("P3-C5-T04 contractBoundary / AC04: 511/512/513 subjects, 3071/3072/3073 stations, 4 MiB, eviction order and no whole-state encode", () => {
    const at = clock(4_070_908_800_000);
    const seed = forecast(receive(emptyState(), decodeXml(vtse41({ at: "2099-01-01T09:00:00+09:00",
      areas: [{ code: "311", name: "千葉県内房", kind: "51" }] }), "VTSE41"), at).state, "normal/VTSE41/20990101000011")!;
    const clone = (index: number, patch: Partial<TsunamiForecastSubject> = {}): TsunamiForecastSubject => {
      const operation = patch.operation ?? "normal";
      const eventId = String(20980101000000 + index);
      const subject = `${operation}/VTSE41/${eventId}`;
      return { ...seed, eventId, subject, operation, source: { ...seed.source, subject, operation,
        reportDateTimeRaw: new Date(Date.parse("2098-01-01T00:00:00Z") + index * 1000).toISOString() }, ...patch };
    };
    const withForecasts = (forecasts: readonly TsunamiForecastSubject[]): TsunamiUnitState => ({ ...emptyState(), forecasts });
    const report = (eventId: string, operation: "normal" | "training" = "normal") => decodeXml(vtse41({ eventId, operation,
      at: "2099-01-01T09:00:00+09:00", areas: [{ code: "311", name: "千葉県内房", kind: "51" }] }), "VTSE41");
    // 511 → 512 は収まり、512 の normal active に 513 件目の normal は capacityExceeded（記録は不変で結果は空）。
    // P3-CC-AC10・AC07: 新しい subject には印を付けず、拒否した津波警報の段階の失敗警報と capacityRejected の 1 行だけが入る。
    const full = withForecasts(Array.from({ length: 512 }, (_, index) => clone(index)));
    expect(changed(receive(withForecasts(full.forecasts.slice(1)), report("20990101000001"), at)).decision).toBe("changed");
    const refused = receive(full, report("20990101000001"), at);
    expect(changed(refused)).toMatchObject({ decision: "capacityExceeded" });
    expect(refused.state.forecasts).toBe(full.forecasts);
    expect(refused.intents.map((item) => [item.subject, item.payload.level, item.channel])).toEqual([
      ["normal/capacityRejected", "warning", "desktop"], ["normal/capacityRejected", "warning", "sound"]]);
    expect([refused.outcomes, refused.displayChanges]).toEqual([[], []]);
    expect(refused.diagnostics.map((item) => item.reason)).toEqual(["capacityRejected"]);
    // training の受理は normal を退去させない。
    expect(changed(receive(full, report("20990101000002", "training"), at)).decision).toBe("capacityExceeded");
    // 監査 F04-T（P3-OPCAP-AC01）: normal の取消の記憶は training の受理で退去せず、取消より古い報は stale のまま。training は退去できる。
    const cancelled = clone(1, { effective: "cancelled", areas: [], unkeyedAreas: [], retainUntil: at.wallTimeMs + 1 });
    const memory = { ...cancelled, source: { ...cancelled.source, reportDateTimeRaw: "2099-01-01T09:00:01+09:00" } };
    const normals = Array.from({ length: 510 }, (_, index) => clone(index + 10));
    const kept = withForecasts([memory, clone(9), ...normals]);
    const trainingRefused = receive(kept, report("20990101000002", "training"), at);
    // 記録は退去しない（P3-CC-AC10: 入るのは training の失敗警報だけ）。
    expect([changed(trainingRefused).decision, trainingRefused.state.forecasts === kept.forecasts]).toEqual(["capacityExceeded", true]);
    expect(changed(receive(kept, report(memory.eventId), at))).toMatchObject({ decision: "unchanged", reason: "stale" });
    const drill = clone(2, { operation: "training" });
    const trainingIn = receive(withForecasts([memory, drill, ...normals]), report("20990101000002", "training"), at).state.forecasts;
    expect([trainingIn.includes(memory), trainingIn.some((item) => item.subject === drill.subject)]).toEqual([true, false]);
    // 退去の順: (1) 期限切れの非 active → (2) 最古の非 active → (3) training/test の active。候補は同じ種類だけ。
    let state = withForecasts([...Array.from({ length: 509 }, (_, index) => clone(index + 10)),
      clone(900, { effective: "released", retainUntil: at.wallTimeMs - 1 }), clone(1, { effective: "released", retainUntil: at.wallTimeMs + 1 }),
      clone(0, { operation: "training" })]);
    const evicted: string[] = [];
    for (const eventId of ["20990101000003", "20990101000004", "20990101000005"]) {
      const before = new Set(state.forecasts.map((item) => item.subject));
      const step = receive(state, report(eventId), at);
      expect(step.diagnostics).toEqual([{ level: "INFO", component: "tsunami", reason: "tsunamiCapacityEvicted", unit: "U-T", count: 1 }]);
      state = step.state;
      evicted.push(...[...before].filter((subject) => !state.forecasts.some((item) => item.subject === subject)));
    }
    expect(evicted).toEqual([clone(900).subject, clone(1).subject, "training/VTSE41/20980101000000"]);
    expect(changed(receive(state, report("20990101000006"), at)).decision).toBe("capacityExceeded");

    // 観測 subject は family ごと 512。VTSE52 の数は VTSE51 の上限に数えない。
    const obsSeed = receive(emptyState(), decodeXml(observation({ at: "2099-01-01T09:00:00+09:00", serial: 1,
      stations: [{ code: "21001" }] }), "VTSE51"), at).state.observations[0];
    const obsClone = (index: number, family: "VTSE51" | "VTSE52", patch: Partial<TsunamiObservationSubject> = {}): TsunamiObservationSubject => {
      const eventId = String(20980101000000 + index);
      const operation = patch.operation ?? "normal";
      const subject = `${operation}/tsunamiObservation:${family}/${eventId}`;
      return { ...obsSeed, eventId, subject, family, operation, source: { ...obsSeed.source, subject, family, operation }, ...patch };
    };
    const observations = [...Array.from({ length: 511 }, (_, index) => obsClone(index, "VTSE51")),
      obsClone(600, "VTSE51", { effective: "cancelled", stations: [], validUntil: null, retainUntil: at.wallTimeMs + 1 }),
      ...Array.from({ length: 512 }, (_, index) => obsClone(index, "VTSE52"))];
    const observed = receive({ ...emptyState(), observations }, decodeXml(observation({ eventId: "20990101000007", at: "2099-01-01T09:00:00+09:00",
      serial: 1, stations: [{ code: "21002" }] }), "VTSE51"), at);
    expect(observed.diagnostics).toMatchObject([{ reason: "tsunamiCapacityEvicted", count: 1 }]);
    expect(observed.state.observations.some((item) => item.subject === obsClone(600, "VTSE51").subject)).toBe(false);
    expect(observed.state.observations.filter((item) => item.family === "VTSE52")).toHaveLength(512);

    // station は family ごと 3072（三区分合算、P3-UNIT-T-CAPACITY-001）。3072 は収まり 3073 は normal なら capacityExceeded。
    const stations = (count: number, from = 0) => Array.from({ length: count }, (_, index) => ({ code: String(30000 + from + index) }));
    const stationReport = (count: number, eventId = "20990101000008", operation: "normal" | "training" = "normal", from = 0) =>
      decodeXml(observation({ eventId, operation, at: "2099-01-01T09:00:00+09:00", serial: 1, stations: stations(count, from) }), "VTSE51");
    expect(receive(emptyState(), stationReport(3071), at).state.observations[0].stations).toHaveLength(3071);
    expect(receive(emptyState(), stationReport(3072), at).state.observations[0].stations).toHaveLength(3072);
    expect(changed(receive(emptyState(), stationReport(3073), at)).decision).toBe("capacityExceeded");
    // 超過量を減らすのは同じ family の station を持つ観測 subject だけ（training の active を退去）。
    const trainingStations = receive(emptyState(), stationReport(3050, "20990101000009", "training", 5000), at).state;
    const pushed = receive(trainingStations, stationReport(25), at);
    expect(pushed.state.observations.map((item) => item.operation)).toEqual(["normal"]);
    expect(pushed.diagnostics).toMatchObject([{ reason: "tsunamiCapacityEvicted", count: 1 }]);

    // 器/世代（4 MiB＋印の分、P3-NL-AC15）: byte の超過は全 subject が候補。normal だけで超えるなら capacityExceeded。
    const wide = (index: number, operation: "normal" | "training") => clone(index, { operation,
      areas: Array.from({ length: 1000 }, (_, code) => ({ ...seed.areas[0], code: String(code).padStart(3, "0"), name: "区".repeat(40) })) });
    // P3-UM-AC11 (10): 記録が使えるのは器からカードの予約を除いた分。新しい報を足すと越え、training を 1 件外せば収まる件数にする
    // （8,192 は envelope の残りの計量と新しい報の分の見積もり。予約を引いた器が wide の倍数に近く、ceil だと 1 件外しても越えた）。
    const count = Math.floor((GENERATION - UNREADABLE_CARDS_MAX_BYTES - 8_192) / Buffer.byteLength(JSON.stringify(wide(0, "normal")))) + 1;
    const pressed = receive(withForecasts(Array.from({ length: count }, (_, index) => wide(index, index === 0 ? "training" : "normal"))),
      report("20990101000010"), at);
    expect(pressed.diagnostics).toMatchObject([{ reason: "tsunamiCapacityEvicted", count: 1 }]);
    expect(pressed.state.forecasts.some((item) => item.operation === "training")).toBe(false);
    const normalHeavy = withForecasts(Array.from({ length: count }, (_, index) => wide(index, "normal")));
    expect(changed(receive(normalHeavy, report("20990101000010"), at)).decision).toBe("capacityExceeded");

    // 受信 1 回で state 全体（配列ごと）を直列化しない。直列化は新しい subject・intent の分だけ。
    receive(normalHeavy, report("20990101000010"), at);
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      receive(normalHeavy, report("20990101000010"), at);
      const whole = new Set<unknown>([normalHeavy, normalHeavy.forecasts, normalHeavy.observations, normalHeavy.intents]);
      expect(stringify.mock.calls.filter(([value]) => whole.has(value) || normalHeavy.forecasts.includes(value as TsunamiForecastSubject)))
        .toEqual([]);
    } finally { stringify.mockRestore(); }

    // P3-UM-AC03 (6)・RES-09: 記録の上限（予報 512・観測 512×2 family）の全部に読み戻しの上限いっぱいの印と予算いっぱいの原文を足すと、
    // 前の器（印・原文・カードの項の前）ちょうどの state も、カードの予約（計量に入る、P3-UM-AC11 (10)）を足して器の内で decode が受ける。
    const gen = (state: TsunamiUnitState) => serializedEnvelope({ schemaVersion: tsunamiUnitCodec.schemaVersion, unit: "U-T", generation: 0,
      capturedAt: 0, payload: tsunamiUnitCodec.encode(state) as JsonValue, sha256: "0".repeat(64) }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES
      + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + PENDING_MARK_BYTES * state.observations.filter((item) => item.effective === "active").length;
    const records = Array.from({ length: 512 }, (_, index) => clone(index));
    const allObservations = (["VTSE51", "VTSE52"] as const).flatMap((family) => Array.from({ length: 512 }, (_, index) => obsClone(index, family)));
    const padded = (length: number, forecasts = records, observations = allObservations): TsunamiUnitState => ({ ...emptyState(), observations,
      forecasts: [{ ...forecasts[0], areas: [{ ...forecasts[0].areas[0], name: "x".repeat(length) }] }, ...forecasts.slice(1)] });
    const limit = GENERATION, atLimit = limit - gen(padded(0));
    const decodeOf = (state: TsunamiUnitState) => tsunamiUnitCodec.decode(JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(state))) as JsonValue).kind;
    expect([gen(padded(atLimit)), decodeOf(padded(atLimit)), decodeOf(padded(atLimit + 1))]).toEqual([limit, "restored", "invalid"]);
    const before = atLimit - (512 + 512 * 2) * unreadableMarkBytes("unreadable") - 131_072;
    const marked = padded(before, withLongestMarks(records, "forecastHeight", [], 131_072), withLongestMarks(allObservations, "forecastHeight", [], 0));
    console.info("P3-UM-AC03 (6) U-T", JSON.stringify({ marked: gen(marked), limit, cards: UNREADABLE_CARDS_MAX_BYTES }));
    expect([gen(marked) <= limit, decodeOf(marked)]).toEqual([true, "restored"]);
  });

  // contractBoundary: I-U-T.persisted・I-U-T.decode、復元で intent を作らない（AC05）。
  it("P3-C5-T05 contractBoundary / AC05: one codec, persisted fields only, every decode check and restore without new intents", () => {
    const first = receive(emptyState(), decodeFixture("32-39_11_02_250206_VTSE41", "VTSE41"), clock(1_299_822_540_001));
    const both = ([["32-39_11_10_250206_VTSE51", "VTSE51"], ["61_11_01_250206_VTSE52", "VTSE52"]] as const).reduce((state, [file, headType]) => receive(state, decodeFixture(file, headType), clock(1_299_823_260_000)).state, first.state); // P4-TSR-T03: 推定の高さが「巨大」の沖合の観測も往復する
    const payload = JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(both))) as JsonValue;
    expect(Object.keys(payload as object).sort()).toEqual(["failureMarks", "forecasts", "intents", "observations", "schemaVersion", "unreadableNotices"]);
    const decoded = tsunamiUnitCodec.decode(payload);
    expect(decoded).toEqual({ kind: "restored", state: { ...both, undelivered: undefined, contentRevision: 0, persistence: { kind: "saved", currentGeneration: 0,
      savedGeneration: 0, savedCapturedAt: null, savedAckAt: null, dirtySince: null } } });
    const value = payload as { forecasts: Record<string, unknown>[]; observations: Record<string, unknown>[]; intents: Record<string, unknown>[] };
    const area0 = (value.forecasts[0].areas as Record<string, unknown>[])[0];
    const measuredStation = (value.observations[0].stations as { maxHeight: { height: object | null } }[])
      .find((item) => item.maxHeight.height != null)!;
    // 実 byte は世代の上限ちょうどで、予約を足すと超える世代（P3-IUR-AC02）。終端記録は無くなった（P3-NL-AC05）ので予報の区域名で埋める。
    const withPad = (pad: number) => ({ ...value, intents: [value.intents[0]], forecasts: [{ ...value.forecasts[0],
      areas: [{ ...area0, name: `${String(area0.name)}${"x".repeat(pad)}` }, ...(value.forecasts[0].areas as unknown[]).slice(1)] }, ...value.forecasts.slice(1)] });
    const generation = (pad: number) => serializedEnvelope({ schemaVersion: "p3-tsunami-unit-v9", unit: "U-T", generation: 0, capturedAt: 0,
      payload: withoutArrivals(withPad(pad)), sha256: "0".repeat(64) }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES;
    const generationPad = GENERATION - generation(0);
    expect(generation(generationPad)).toBe(GENERATION);
    // 印の無い active の観測ごとの期限切れの保留の印の予約（P3-EF-AC10 (5)）も上限に数える。
    const marks = PENDING_MARK_BYTES * value.observations.filter((item) => item.effective === "active").length;
    expect(tsunamiUnitCodec.decode(withPad(generationPad - deliveryGrowth(value.intents[0] as unknown as TsunamiIntent) - marks) as JsonValue).kind).toBe("restored");
    expect(tsunamiUnitCodec.decode(withPad(generationPad - deliveryGrowth(value.intents[0] as unknown as TsunamiIntent) - marks + 1) as JsonValue).kind).toBe("invalid");
    const invalid: [string, unknown][] = [
      ["schemaVersion", { ...value, schemaVersion: "p3-tsunami-unit-v0" }],
      ["VTSE41 > 512", { ...value, forecasts: Array.from({ length: 513 }, (_, index) => ({ ...value.forecasts[0],
        eventId: String(20980101000000 + index), subject: `normal/VTSE41/${20980101000000 + index}`,
        source: { ...(value.forecasts[0].source as object), subject: `normal/VTSE41/${20980101000000 + index}` } })) }],
      ["duplicate subject", { ...value, forecasts: [value.forecasts[0], value.forecasts[0]] }],
      ["duplicate area code", { ...value, forecasts: [{ ...value.forecasts[0], areas: [area0, area0] }] }],
      ["areaClass and kindCode", { ...value, forecasts: [{ ...value.forecasts[0], areas: [{ ...area0, areaClass: "advisory" }] }] }],
      ["cancelled keeps areas", { ...value, forecasts: [{ ...value.forecasts[0], effective: "cancelled" }] }],
      ["intent of another unit", { ...value, intents: [{ ...value.intents[0], unit: "U-E" }] }],
      ["intent subject form", { ...value, intents: [{ ...value.intents[0], subject: "normal/VXSE43/20110311144640",
        source: { ...(value.intents[0].source as object), subject: "normal/VXSE43/20110311144640" } }] }],
      ["stations > 3072", { ...value, observations: [{ ...value.observations[0], stations: Array.from({ length: 3073 }, (_, index) =>
        ({ ...(value.observations[0].stations as Record<string, unknown>[])[0], code: String(40000 + index) })) }] }],
      ["pending > 128", { ...value, intents: Array.from({ length: 129 }, (_, index) => ({ ...value.intents[0], id: `pending-${index}` })) }],
      ["pending real 131072 + reserve", { ...value, intents: reserveOver(value.intents[0]) }],
      ["generation real limit + reserve", withPad(generationPad)],
      ["expired keeps stations", { ...value, observations: [{ ...value.observations[0], effective: "expired", retainUntil: 1 }] }],
      ["infoTypeRaw outside INFO_RANK", { ...value, forecasts: [{ ...value.forecasts[0], source: { ...(value.forecasts[0].source as object),
        infoTypeRaw: "不明" } }] }],
      ["observation serialRaw not positive", { ...value, observations: [{ ...value.observations[0],
        source: { ...(value.observations[0].source as object), serialRaw: "0" } }] }],
      ["station height kind", { ...value, observations: [{ ...value.observations[0], stations: [{ ...measuredStation,
        maxHeight: { ...measuredStation.maxHeight, height: { ...measuredStation.maxHeight.height, value: { kind: "text", value: "高い", raw: "高い" } } } }] }] }],
    ];
    for (const [name, candidate] of invalid) expect(tsunamiUnitCodec.decode(candidate as JsonValue).kind, name).toBe("invalid");
    // 容量退去の直後でも intent の subject が state に無いことは unavailable の理由にしない（I-U-T.decode）。
    expect(tsunamiUnitCodec.decode({ ...value, forecasts: [], observations: [] } as JsonValue).kind).toBe("restored");

    const restored = run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(both), clock: clock(1_299_823_260_001) });
    expect(restored.intents).toEqual([]);
    expect(restored.state.intents).toEqual(both.intents.filter((item) => item.expiresAt > 1_299_823_260_001));
    expect(restored.state.intents.every((item) => both.intents.some((original) => original.id === item.id
      && original.createdAt === item.createdAt && original.expiresAt === item.expiresAt))).toBe(true);
  });

  // 実不具合の再発防止（台帳 73）: 受理の上限ちょうどの pending が配送の更新で伸びても、保存した世代を復元できる。
  it("P3-IUR-T01 regression / P3-IUR-AC01,AC03: pending admitted at its budget survives delivery updates, save and restore through the owner", () => {
    const raw = "2099-01-01T09:00:00+09:00", now = clock(Date.parse(raw));
    const next = decodeXml(vtse41({ at: raw, eventId: "20990101000022", areas: [{ code: "311", name: "区域311", kind: "51" }] }), "VTSE41");
    const pair = receive(emptyState(), next, now).intents;
    const held = intentsOf("normal/VTSE41/20990101000011", 1, "warning", now.wallTimeMs)[0];
    const body = `${held.payload.body}境界`;
    const reserved = (items: readonly TsunamiIntent[]) => items.reduce((sum, item) => sum + deliveryGrowth(item), 0);
    const padding = 131_072 - Buffer.byteLength(JSON.stringify([{ ...held, payload: { ...held.payload, body } }, ...pair]))
      - reserved([held, ...pair]);
    let admitted: TsunamiUnitState | null = null;
    for (const extra of [0, 1]) {
      const pending = { ...held, payload: { ...held.payload, body: body + "x".repeat(padding + extra) } };
      expect(Buffer.byteLength(JSON.stringify([pending, ...pair])) + reserved([pending, ...pair])).toBe(131_072 + extra);
      const step = receive({ ...emptyState(), intents: [pending] }, next, now);
      // channel ごとに全採用か未採用（P3-C5-REPLACEMENT=A）。+1 byte では sound が入らない。
      expect(step.intents).toEqual(extra === 0 ? pair : pair.slice(0, 1));
      if (extra === 0) admitted = step.state;
    }
    const roundTrip = (state: TsunamiUnitState) => tsunamiUnitCodec.decode(JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(state))) as JsonValue);
    const first = roundTrip(admitted!);
    if (first.kind !== "restored") throw new Error("the admitted state does not decode");
    const empty = restoreOwner({ runId: "run", place: "urgent", clock: now, restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
      "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const owner = { ...empty, units: { ...empty.units, "U-T": first.state } };
    const update = (from: Parameters<typeof intentUpdateOwner>[0], split: boolean) => intentUpdateOwner(from, "U-T", from.units["U-T"]!.intents.filter((item) => item.disposition === "pending").map((item, index) => ({ ...item, attempts: Number.MAX_SAFE_INTEGER, nextAttemptAt: -0.0000018927186924017318,
      disposition: split && index % 3 === 1 ? "superseded" as const : "pending" as const, lossReason: null })), now, linkedUnitTable);
    // 全 pending が最長へ伸びる更新（予約の不変条件、AC03）→ 3 件に 1 件が終端になる更新、のそれぞれの後で保存と復元ができる。
    const widened = update(owner, false);
    expect(widened.adopted).toBe(true);
    expect(roundTrip(widened.state.units["U-T"]!).kind).toBe("restored");
    const grown = update(widened.state, true);
    expect(grown.adopted).toBe(true);
    expect(roundTrip(grown.state.units["U-T"]!).kind).toBe("restored");
  });

  // acceptance: Q-NOTICE の津波分（AC07）。
  it("P3-C5-T06 acceptance / AC07: opportunities, level formula, overlap, replacement, capacity, intentUpdate, observation, training, recovery", () => {
    const at = (minute: number) => clock(4_070_908_800_000 + minute * 60_000, minute);
    const raw = (minute: number) => new Date(4_070_908_800_000 + minute * 60_000).toISOString().replace(".000Z", "Z");
    const send = (state: TsunamiUnitState, minute: number, areas: readonly { code: string; kind: string }[],
      options: { infoType?: "発表" | "訂正" | "取消"; eventId?: string; operation?: "normal" | "training" } = {}) =>
      receive(state, decodeXml(vtse41({ at: raw(minute), ...options, areas: areas.map((area) => ({ ...area, name: `区域${area.code}` })) }),
        "VTSE41"), at(minute));
    const levels = (step: TsunamiUnitStep) => step.intents.map((item) => `${item.channel}:${item.payload.level}`);
    // 発令の段階: 大津波警報 critical、津波警報 warning、注意報 warning（P3-NL-AC11 (1)、H09）、予報だけ info（直前が active でない released の題は津波予報）。
    expect(levels(send(emptyState(), 0, [{ code: "311", kind: "52" }]))).toEqual(["desktop:critical", "sound:critical"]);
    expect(levels(send(emptyState(), 0, [{ code: "311", kind: "51" }]))).toEqual(["desktop:warning", "sound:warning"]);
    expect(levels(send(emptyState(), 0, [{ code: "311", kind: "62" }]))).toEqual(["desktop:warning", "sound:warning"]);
    const forecastOnly = send(emptyState(), 0, [{ code: "311", kind: "71" }]);
    expect(forecastOnly.intents.map((item) => [item.payload.level, item.payload.title])).toEqual([["info", "津波予報"], ["info", "津波予報"]]);
    const issued = send(emptyState(), 0, [{ code: "311", kind: "51" }, { code: "312", kind: "51" }]);
    expect(issued.intents.map((item) => [item.expiresAt - item.createdAt, item.createdAt, item.nextAttemptAt]))
      .toEqual([[180_000, at(0).wallTimeMs, at(0).wallTimeMs], [60_000, at(0).wallTimeMs, at(0).wallTimeMs]]);
    // 警報中に予報区域だけが増える報: info と残った区分 normal の大きい方で normal、緊急群に入らない。
    const expanded = send(issued.state, 1, [{ code: "311", kind: "51" }, { code: "312", kind: "51" }, { code: "320", kind: "71" }]);
    expect(transitionsOf(expanded)).toEqual([{ areaCode: "320", from: "none", to: "forecast", transition: "expanded" }]);
    expect(levels(expanded)).toEqual(["desktop:normal", "sound:normal"]);
    // 警報 A の解除と B の継続: 解除系、残った区分 normal。
    const partial = send(issued.state, 1, [{ code: "311", kind: "60" }, { code: "312", kind: "51" }]);
    expect(facts(partial).series).toBe("deescalation");
    expect(levels(partial)).toEqual(["desktop:normal", "sound:normal"]);
    // 上げと下げが混ざる報は mixed（E01 の標本にしない）で、段階は上がった区域の到達先。
    const mixed = send(issued.state, 1, [{ code: "311", kind: "52" }, { code: "312", kind: "60" }]);
    expect([facts(mixed).series, levels(mixed)]).toEqual(["mixed", ["desktop:critical", "sound:critical"]]);
    // 全区域の解除は info。訂正は機会を足さず接頭辞だけ。
    const released = send(issued.state, 1, [{ code: "311", kind: "60" }, { code: "312", kind: "60" }]);
    expect(released.intents.map((item) => [item.payload.level, item.transition])).toEqual([["info", "released"], ["info", "released"]]);
    // 直前が active の released は予報区域が残っていても解除の題。解除の後の予報だけの続報は津波予報の題。
    const releasedWithForecast = send(issued.state, 1, [{ code: "311", kind: "71" }, { code: "312", kind: "60" }]);
    expect(releasedWithForecast.intents.map((item) => item.payload.title)).toEqual(["津波警報・注意報の解除", "津波警報・注意報の解除"]);
    expect(send(releasedWithForecast.state, 2, [{ code: "311", kind: "71" }]).intents.map((item) => item.payload.title))
      .toEqual(["津波予報", "津波予報"]);
    const corrected = send(issued.state, 0, [{ code: "311", kind: "51" }, { code: "312", kind: "51" }], { infoType: "訂正" });
    expect(corrected.intents.map((item) => [item.payload.level, item.payload.title, item.payload.body.startsWith("訂正: ")]))
      .toEqual([["normal", "[訂正] 津波警報", true], ["normal", "[訂正] 津波警報", true]]);

    // 置換（P3-C5-REPLACEMENT=A）: 下位群の続報は緊急の pending を置き換えず、同群以上は置き換える。取消は全 pending。
    const pending = (state: TsunamiUnitState) => state.intents.filter((item) => item.disposition === "pending")
      .map((item) => `${item.channel}:${item.payload.level}`);
    const continued = send(issued.state, 1, [{ code: "311", kind: "51" }, { code: "312", kind: "51" }]);
    expect(pending(continued.state)).toEqual(["desktop:warning", "sound:warning", "desktop:normal", "sound:normal"]);
    const raised = send(continued.state, 2, [{ code: "311", kind: "52" }, { code: "312", kind: "51" }]);
    expect(pending(raised.state)).toEqual(["desktop:critical", "sound:critical"]);
    // P3-NL-AC05 (1): 置き換えた pending は intents から外れる（結果は印に残る）。
    expect(raised.state.intents).toHaveLength(2);
    const cancel = send(continued.state, 3, [], { infoType: "取消" });
    expect(cancel.intents.map((item) => [item.payload.level, item.payload.title, item.payload.body]))
      .toEqual([["cancel", "[取消] 津波警報（09:01 発表）", "09:01 発表の津波警報を取り消しました"], ["cancel", "[取消] 津波警報（09:01 発表）", "09:01 発表の津波警報を取り消しました"]]);
    expect(pending(cancel.state)).toEqual(["desktop:cancel", "sound:cancel"]);
    // P4-NSH-AC02 (1): 大津波警報の 2 件が待つ間に、別の地震の津波が取り消されても、別の地震の津波警報が注意報へ下がっても、その 2 件は残る。
    const major = send(emptyState(), 0, [{ code: "311", kind: "52" }], { eventId: "20990101000002" }).state;
    const other = send(major, 0.25, [{ code: "312", kind: "51" }]).state;
    expect(pending(send(other, 0.5, [], { infoType: "取消" }).state)).toEqual(["desktop:critical", "sound:critical", "desktop:cancel", "sound:cancel"]);
    expect(pending(send(other, 0.5, [{ code: "312", kind: "62" }]).state)).toEqual(["desktop:critical", "sound:critical", "desktop:normal", "sound:normal"]);
    // active でなかった subject の取消は通知しない。
    expect(send(emptyState(), 3, [], { infoType: "取消" }).intents).toEqual([]);

    // 満杯（128 件）: 緊急は下位群を A7 の選択順の逆で退去して収まる。同群以上は退去しない。
    const lowerFull = { ...emptyState(), intents: intentsOf("training/VTSE41/20980101000001", 128, "info", at(0).wallTimeMs) };
    const admitted = send(lowerFull, 0, [{ code: "311", kind: "52" }]);
    expect(admitted.intents).toHaveLength(2);
    expect(admitted.diagnostics).toEqual([{ level: "INFO", component: "tsunami", reason: "notificationCapacityEvicted", unit: "U-T", count: 2 }]);
    // P3-NL-AC05 (1): 退去した pending は intents から外れる。
    expect(admitted.state.intents.map((item) => item.id)).toEqual([...lowerFull.intents.slice(0, 126).map((item) => item.id),
      ...admitted.intents.map((item) => item.id)]);
    const sameFull = { ...emptyState(), intents: intentsOf("normal/VTSE41/20980101000001", 128, "critical", at(0).wallTimeMs) };
    const refused = send(sameFull, 0, [{ code: "311", kind: "52" }]);
    expect([refused.intents, refused.state.intents.filter((item) => item.disposition === "pending")]).toEqual([[], sameFull.intents]);
    expect(refused.diagnostics).toMatchObject([{ reason: "notificationCapacityEvicted", count: 2 }]);

    // intentUpdate: 既存 id だけを一括で更新し、保存世代を 1 つ進める。未知 id・同値は no-op。
    const [desktop] = issued.intents;
    const updated = run(issued.state, { kind: "intentUpdate", clock: at(0), intentUpdate: [{ ...desktop, attempts: 1,
      nextAttemptAt: at(0).wallTimeMs + 1_000, disposition: "pending", lossReason: null }, { id: "unknown", attempts: 1, nextAttemptAt: 0, disposition: "delivered", lastAttempt: null, replayed: false, expiresAt: 0, lossReason: null }] });
    expect(updated.state.persistence.currentGeneration).toBe(issued.state.persistence.currentGeneration + 1);
    expect(updated.decisions).toMatchObject([{ decision: "changed", change: "deliveryOnly" }]);
    expect(run(updated.state, { kind: "intentUpdate", clock: at(0), intentUpdate: { ...desktop, attempts: 1,
      nextAttemptAt: at(0).wallTimeMs + 1_000, disposition: "pending", lossReason: null } }).state).toBe(updated.state);

    // 観測は警報中でも info で desktop＋sound（緊急群に入らない）。training/test は desktop だけ。
    const warning = receive(emptyState(), decodeFixture("32-39_11_02_250206_VTSE41", "VTSE41"), clock(1_299_822_540_001));
    const observed = receive(warning.state, decodeFixture("32-39_11_10_250206_VTSE51", "VTSE51"), clock(1_299_823_260_000));
    expect(observed.intents.map((item) => [item.channel, item.payload.level, item.payload.title]))
      .toEqual([["desktop", "info", "津波観測に関する情報"], ["sound", "info", "津波観測に関する情報"]]);
    const training = send(emptyState(), 0, [{ code: "311", kind: "52" }], { operation: "training" });
    expect(training.intents.map((item) => [item.channel, item.payload.title, item.payload.body.split("\n")[0]]))
      .toEqual([["desktop", "【訓練】大津波警報", "訓練の電文です。通常運用の警報ではありません。"]]);
    // P3-REC-AC12（C16 発注 3）: origin=recovery の VTSE41 は候補の作成で意味を当てるが intent を作らない（引上げの音は採用の step）。
    const recovery = receive(warning.state, decodeXml(fixtureXml("32-39_11_09_250206_VTSE41"), "VTSE41", "recovered", "recovery"), clock(1_299_823_200_000));
    expect(recovery.state).not.toBe(warning.state);
    expect(recovery.decisions).toMatchObject([{ decision: "changed" }]);
    expect(recovery.intents).toEqual([]);
  });

  // corpusHistory: O09 の意味部、O01:61〜67、O07:27〜34、E13（AC10）。
  it("P3-C5-T09 corpusHistory / AC10: O09:14-16/20, O01:61-67, O07:27-34 and the E13 population", () => {
    // O09:17・18 は C6 の母集団の入力で unmet のまま（Q-C5-CORPUS (4)）。
    const o09 = replay("O09", 13, 16);
    replay("O09", 19, 20);
    const xml = ["32-39_11_02_250206_VTSE41", "32-39_11_09_250206_VTSE41", "32-39_11_11_250206_VTSE41"].map((file) => bodyKinds(fixtureXml(file)));
    const series = (list: readonly string[]) => {
      const up = list.some((item) => /issued|expanded|upgraded/.test(item)), down = list.some((item) => /downgraded|released/.test(item));
      return up ? down ? "mixed" : "escalation" : down ? "deescalation" : "none";
    };
    expect(o09.slice(1).map((step) => facts(step).series)).toEqual([series(expectedTransitions(new Map(), xml[0], false)),
      series(expectedTransitions(xml[0], xml[1], true)), series(expectedTransitions(xml[1], xml[2], true))]);
    const o01 = replay("O01", 61, 67);
    // O01:63 の時点で :62 の pending は残らない（:63 の合成時計は :62 の 11 分後で、TTL 180 秒を過ぎて受信前に回収される）。
    // :65 の取消は同じ subject の pending を全部置き換える。
    expect(o01[2].state.intents.filter((item) => item.disposition === "pending" && o01[1].intents.some((old) => old.id === item.id)))
      .toEqual([]);
    expect(o01[4].state.intents.filter((item) => item.disposition === "pending").map((item) => item.payload.level)).toEqual(["cancel", "cancel"]);
    const o07 = replay("O07", 27, 34);
    // 復元したstateとの差で決める: 続報は continuation の normal で、同じ発令を再び critical にしない。
    // :31 の corpus の訂正は元の報と Control/DateTime が同じで未確認（sequences.json の expected:O07:31）。後の送信の訂正で同じことを確かめる。
    const continued = receive(o07[3].state, decodeFixture("synthetic_VTSE41_correction", "VTSE41", sentLater), clock(1_299_823_260_000));
    expect(continued.intents.map((item) => item.payload.level)).toEqual(["normal", "normal"]);
    expect(o07[7].intents.map((item) => item.payload.level)).toEqual(["cancel", "cancel"]);
    // E13: 全正常の津波 fixture を空の state から受ける。恒常的な unavailable は U-T に無い。観測の無い VTSE51（各地の満潮時刻・
    // 津波到達予想時刻に関する情報）は noChange の別群（Q-ENUM の VTSE51.legalMissing。state・intent・outcome・診断なし）。
    const groups: Record<string, string[]> = { changed: [], noChange: [] };
    for (const fixture of manifest.fixtures) {
      const headType = fixture.transport.headType;
      if (headType == null || !/^VTSE(41|51|52)$/.test(headType) || !fixture.path.endsWith(".xml")) continue;
      const material = decodeFixture(fixture.path, headType);
      const base = emptyState();
      const step = receive(base, material, clock(Date.parse(material.reportDateTimeRaw)));
      const decision = changed(step);
      if (decision.decision === "changed") groups.changed.push(fixture.fixtureId);
      else if (decision.decision === "unchanged" && decision.reason === "noChange" && step.state === base
        && [step.intents, step.outcomes, step.diagnostics, step.displayChanges].every((list) => list.length === 0))
        groups.noChange.push(fixture.fixtureId);
      else throw new Error(`${fixture.fixtureId}: ${JSON.stringify(decision)}`);
    }
    expect(groups.noChange.sort()).toEqual(["test__fixtures__32-39_11_03_250206_VTSE51", "test__fixtures__38-39_02_02_250206_VTSE51"]);
    expect(groups.changed).toHaveLength(30);
  });

  // contractBoundary: 期限の境界（P3-C5-SEM-01・02、I-U-T.deadlines、AC02・AC03）。
  it("P3-C5-T12 contractBoundary / AC02,AC03: 24 h observation, forecastEnded first, 7-day retention and not-due deadlines", () => {
    const material = decodeFixture("61_11_01_250206_VTSE52", "VTSE52");
    const reported = Date.parse(material.reportDateTimeRaw);
    const adopted = receive(emptyState(), material, clock(reported)).state;
    const quiet = run(adopted, { kind: "deadline", clock: clock(reported + 180_000) }).state;
    expect(quiet.intents).toEqual([]);
    const notDue = run(quiet, { kind: "deadline", clock: clock(reported + 86_400_000 - 60_000) });
    expect(notDue.state).toBe(quiet);
    expect([notDue.decisions, notDue.outcomes, notDue.displayChanges, notDue.intents]).toEqual([[], [], [], []]);
    const expired = run(quiet, { kind: "deadline", clock: clock(reported + 86_400_000) });
    expect(expired.state.observations).toMatchObject([{ effective: "expired", stations: [], estimations: [],
      retainUntil: reported + 86_400_000 + 604_800_000 }]);
    expect(expired.outcomes).toMatchObject([{ kind: "deadlineApplied" }]);
    expect(expired.displayChanges).toMatchObject([{ after: null }]);
    expect(run(expired.state, { kind: "deadline", clock: clock(reported + 86_400_000 + 604_800_000 - 1) }).state).toBe(expired.state);
    expect(run(expired.state, { kind: "deadline", clock: clock(reported + 86_400_000 + 604_800_000) }).state.observations).toEqual([]);

    // VTSE41 の非 active 化が先: 観測は forecastEnded（stations を保ち view から外す）、retainUntil は VTSE41 から写す。
    const warning = receive(emptyState(), decodeXml(vtse41({ eventId: "20110311144640", at: "2011-03-11T14:49:00+09:00",
      areas: [{ code: "210", name: "岩手県", kind: "52" }] }), "VTSE41"), clock(reported)).state;
    const watched = receive(warning, decodeFixture("61_11_01_250206_VTSE52", "VTSE52"), clock(reported)).state;
    const releasedAt = reported + 600_000;
    const release = receive(watched, decodeXml(vtse41({ eventId: "20110311144640", at: "2011-03-11T15:00:00+09:00",
      areas: [{ code: "210", name: "岩手県", kind: "50" }] }), "VTSE41"), clock(releasedAt));
    expect(release.state.observations).toMatchObject([{ effective: "forecastEnded", retainUntil: releasedAt + 604_800_000,
      stations: watched.observations[0].stations }]);
    expect(toTsunamiView(release.state).observations).toEqual([]);
    expect(release.displayChanges.map((item) => item.after)).toEqual([null, null]);
    // 解除の後に届いた観測は採用して watermark を進めるが、表示も通知もしない（P3-C5-OBS-LIFETIME=A）。
    const late = receive(release.state, decodeFixture("61_11_02_250206_VTSE52", "VTSE52"), clock(releasedAt + 1));
    expect(late.state.observations[0]).toMatchObject({ effective: "forecastEnded", source: { serialRaw: "2" } });
    expect([late.intents, late.displayChanges]).toEqual([[], []]);
    // 24 時間を過ぎても forecastEnded は失効させず、VTSE41 と同じ 7 日で回収する。
    const day = run(late.state, { kind: "deadline", clock: clock(reported + 86_400_000) }).state;
    expect(day.observations[0].effective).toBe("forecastEnded");
    expect(run(day, { kind: "deadline", clock: clock(releasedAt + 604_800_000 - 1) }).state.forecasts).toHaveLength(1);
    const reclaimed = run(day, { kind: "deadline", clock: clock(releasedAt + 604_800_000) }).state;
    expect([reclaimed.forecasts, reclaimed.observations]).toEqual([[], []]);
    // 解除の後の再発表で forecastEnded の観測は active に戻る（validUntil を過ぎていれば expired）。
    const reissue = (minutesAfter: number) => receive(late.state, decodeXml(vtse41({ eventId: "20110311144640", at: "2011-03-11T15:30:00+09:00",
      areas: [{ code: "210", name: "岩手県", kind: "51" }] }), "VTSE41"), clock(reported + minutesAfter * 60_000)).state.observations[0].effective;
    expect([reissue(30), reissue(24 * 60 + 10)]).toEqual(["active", "expired"]);
  });
});

// P3-CURRENCY-COVERAGE-001（C1）の U-T: 容量の拒否の印、失敗した subject の desktop の title、失敗警報。
describe("P3-CURRENCY-COVERAGE-001 U-T", () => {
  const base = Date.parse("2099-01-01T09:00:00+09:00");
  const at = (minute: number) => clock(base + minute * 60_000, minute);
  const raw = (minute: number) => `2099-01-01T09:${String(minute).padStart(2, "0")}:00+09:00`;
  const CC = "normal/VTSE41/20990101000011", FAIL = "normal/capacityRejected";
  const areas = (count: number, kind = "62") => Array.from({ length: count }, (_, index) =>
    ({ code: String(100 + index), name: `区域${index}`, kind }));
  const report = (minute: number, list = areas(1), options: { infoType?: "発表" | "訂正" | "取消"; eventId?: string } = {}) =>
    decodeXml(vtse41({ at: raw(minute), areas: list, ...options }), "VTSE41");
  const generation = (state: TsunamiUnitState) => serializedEnvelope({ schemaVersion: "p3-tsunami-unit-v9", unit: "U-T", generation: 0,
    capturedAt: 0, payload: withoutArrivals(tsunamiUnitCodec.encode(state)), sha256: "0".repeat(64) }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES
    + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + state.intents.reduce((sum, item) => sum + deliveryGrowth(item), 0)
    + PENDING_MARK_BYTES * state.observations.filter((item) => item.effective === "active").length;
  // 世代を器 − slack にする別の EventID の normal の active な予報。normal の active は退去の候補にならないので、slack を越える増分は
  // 拒否になる（P3-NL-AC05 で終端記録は無くなったので、詰め物は予報に置く。器は印の分だけ 4 MiB より大きい、P3-NL-AC15）。
  const PAD = "normal/VTSE41/20990101009999";
  const crowd = (state: TsunamiUnitState, slack: number): TsunamiUnitState => {
    const { notice: _notice, arrivals: _arrivals, ...template } = state.forecasts[0];
    const pad = (name: string): TsunamiUnitState => ({ ...state, forecasts: [...state.forecasts, { ...template, subject: PAD,
      eventId: "20990101009999", source: { ...template.source, subject: PAD }, areas: template.areas.slice(0, 1).map((area) => ({ ...area, name: area.name + name })) }] });
    const crowded = pad("x".repeat(GENERATION - slack - generation(pad(""))));
    expect(generation(crowded)).toBe(GENERATION - slack);
    return crowded;
  };
  const free = (state: TsunamiUnitState): TsunamiUnitState => ({ ...state, forecasts: state.forecasts.filter((item) => item.subject !== PAD) });
  const markOf = (state: TsunamiUnitState) => forecast(state, CC)?.unavailable;
  const notices = (state: TsunamiUnitState) => state.intents.filter((item) => item.subject === FAIL);
  const first = () => receive(emptyState(), report(0), at(0)).state;
  // 新しい subject の 300 区域の報（拒否される大きさ）。kind 51 は warning、52 は critical。
  const big = (minute: number, eventId: string, kind = "51") => report(minute, areas(300, kind), { eventId });

  // 契約境界 P4-TSW-T05（P4-TSW-AC04）。字は青森県太平洋沿岸（201）と宮城県（220）。時刻は Control/DateTime（11_02 は 05:49:59、11_09 は 06:00:00、
  // 11_10 は 06:01:55、fragment は 06:02:00）。
  it("P4-TSW-T05 contractBoundary / P4-TSW-AC04: the newest arrival wins in any order, a cancel returns to VTSE41, and the arrivals take no room from the others", () => {
    const wall = Date.parse("2011-03-11T15:01:56+09:00"), DAYS = 8 * 86_400_000, seen = "第１波の到達を確認", guessed = "津波到達中と推測", due = "2011-03-11T15:30:00+09:00";
    const vtse41Of = (file: string, edit?: (xml: string) => string) => decodeFixture(file, "VTSE41", edit), vtse51Of = (file: string, edit?: (xml: string) => string) => decodeFixture(file, "VTSE51", edit);
    const f02 = vtse41Of("32-39_11_02_250206_VTSE41"), f09 = vtse41Of("32-39_11_09_250206_VTSE41"), o10 = vtse51Of("32-39_11_10_250206_VTSE51");
    const sentAt = (time: string) => (xml: string) => xml.replace(/<DateTime>[^<]*<\/DateTime>/, `<DateTime>${time}</DateTime>`);
    // 予報の欄（Tsunami/Forecast）の 1 つの予報区の FirstHeight を替える（手製）。
    const forecastFirst = (code: string, first: string) => (xml: string) => {
      const cut = xml.indexOf("<Forecast>"), edited = xml.slice(cut).replace(new RegExp(`(<Code>${code}</Code>[\\s\\S]*?)<FirstHeight>[\\s\\S]*?</FirstHeight>`), `$1<FirstHeight>${first}</FirstHeight>`);
      expect(edited).not.toBe(xml.slice(cut));
      return xml.slice(0, cut) + edited;
    };
    const cancelAt = (control: string) => decodeXml(observation({ eventId: EVENT, at: "2011-03-11T15:02:00+09:00", serial: 9, infoType: "取消", control }), "VTSE51");
    const words = (state: TsunamiUnitState, subject = SUBJECT) => { const shown = toTsunamiView(state).forecasts.find((item) => item.subject === subject);
      return ["201", "220"].map((code) => { const first = shown?.areas.find((area) => area.code === code)?.firstHeight; return first?.condition ?? first?.arrivalTimeRaw; }); };
    const take = (state: TsunamiUnitState, material: Parameters<typeof receive>[1], time = wall) => { const step = receive(state, material, clock(time)); expect(changed(step).decision).toBe("changed"); return step.state; };
    const all = (materials: readonly Parameters<typeof receive>[1][]) => materials.reduce((state, material) => take(state, material), emptyState());
    const reopen = (state: TsunamiUnitState, time = wall) => run(emptyState(), { kind: "restore", persisted: JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(state))) as ReturnType<typeof tsunamiUnitCodec.encode>, clock: clock(time) }).state;
    const later = (state: TsunamiUnitState) => { const next = run(state, { kind: "deadline", clock: clock(wall + DAYS) }).state; expect(next.observations).toEqual([]); return next; };

    // (a) 警報の報が遅れて着く。間に観測の記録の回収・保存・起こし直しがあっても同じ。
    expect(words(all([f02, o10, f09]))).toEqual([seen, seen]);
    expect(words(take(reopen(later(all([f02, o10])), wall + DAYS), f09, wall + DAYS))).toEqual([seen, seen]);
    // (b) 有効な VTSE41 の無い時に採った VTSE51 は数えない。
    expect(words(all([o10, f02, f09]))).toEqual([due, guessed]);
    // (c) 古い送信の時刻と古い字を持つ報が後から着いても、採らず、字も戻らない。
    const old = vtse51Of("synthetic_VTSE51_fragmentB", (xml) => sentAt("2011-03-11T06:01:59Z")(forecastFirst("201", `<ArrivalTime>${due}</ArrivalTime>`)(xml)));
    const stale = receive(all([f09, vtse51Of("synthetic_VTSE51_fragmentA")]), old, clock(wall));
    expect([changed(stale).decision, words(stale.state)]).toEqual(["unchanged", [seen, seen]]);
    // (d) 同じ VTSE41 がもう 1 度届いても duplicate。到達の字だけの違う同じ時刻の VTSE41 には印が付く。
    const informed = all([f09, o10]);
    for (const origin of ["live", "recovery"] as const) {
      const again = receive(informed, decodeXml(fixtureXml("32-39_11_09_250206_VTSE41"), "VTSE41", undefined, origin), clock(wall));
      expect([changed(again), again.state === informed]).toMatchObject([{ decision: "unchanged", reason: "duplicate" }, true]);
    }
    const conflict = receive(informed, vtse41Of("32-39_11_09_250206_VTSE41", forecastFirst("201", "<ArrivalTime>2011-03-11T15:40:00+09:00</ArrivalTime>")), clock(wall)).state;
    expect([forecast(conflict)?.unconfirmed != null, words(conflict)]).toEqual([true, [seen, seen]]);
    // (e) 取消で VTSE41 の字に戻る。11_10 より前の取消は、記録の回収の後に採られても外さない。取消の記録の回収の後に、取消より前に送られた同じ中身の報が
    // 着いても、取り消した字は戻らない。
    expect(words(take(informed, cancelAt("2011-03-11T06:02:00Z")))).toEqual([due, guessed]);
    expect(words(take(later(informed), cancelAt("2011-03-11T06:00:55Z"), wall + DAYS))).toEqual([seen, seen]);
    const cancelled = later(reopen(take(informed, cancelAt("2011-03-11T06:02:00Z"))));
    expect(words(take(cancelled, vtse51Of("32-39_11_10_250206_VTSE51", sentAt("2011-03-11T06:01:56Z")), wall + DAYS))).toEqual([due, guessed]);
    // (f) 同じ時刻なら VTSE41 の字。読めない到達の欄は、その予報区だけを数えず、印も WARN も付かない。
    const same = take(all([f09]), vtse51Of("32-39_11_10_250206_VTSE51", sentAt("2011-03-11T06:00:00Z")));
    expect([same.observations.length, words(same)]).toEqual([1, [due, guessed]]);
    const broken = receive(all([f09]), vtse51Of("32-39_11_10_250206_VTSE51", forecastFirst("201", "<Condition><Name>壊れた欄</Name></Condition>")), clock(wall));
    expect([words(broken.state), broken.diagnostics, broken.state.observations[0].unreadable]).toEqual([[due, seen], [], undefined]);

    // (g) 世代の上限の近くで、到達の字を持つ記録と持たない記録（予報の欄だけを除いた 11_10）に同じ報を流すと、採否・退去・通知・失敗警報が同じ。
    const bare = all([f02, vtse51Of("32-39_11_10_250206_VTSE51", (xml) => xml.replace(/<Forecast>[\s\S]*<\/Forecast>/, ""))]), full = all([f02, o10]);
    expect([forecast(bare)?.arrivals, words(bare), words(full)]).toEqual([undefined, [due, "2011-03-11T15:00:00+09:00"], [seen, seen]]);
    const warning = (eventId: string, count: number, operation: "normal" | "training" = "normal") => decodeXml(vtse41({ eventId, operation, at: "2011-03-11T15:02:00+09:00", areas: areas(count, "51") }), "VTSE41");
    const next = warning("20110311150200", 1), wide = warning("20110311150300", 300), training = warning("20110311150400", 1, "training");
    const growth = generation(receive(bare, next, clock(wall)).state) - generation(bare);
    const kinds: string[][] = [];
    for (const slack of [growth, growth - 1, 5_000]) {
      const outcomes = [bare, full].map((state) => {
        let current = crowd(state, slack);
        const steps = [slack === 5_000 ? wide : next, training, f09].map((material) => { const step = receive(current, material, clock(wall)); current = step.state; return step; });
        expect(reopen(current).forecasts.map((item) => item.subject)).toEqual(current.forecasts.map((item) => item.subject));
        return { decisions: steps.map((step) => changed(step).decision), at: generation(current), words: words(current), rest: withoutArrivals(steps.map((step) => [step.decisions, step.diagnostics, step.intents,
          step.state.intents, step.state.failureMarks, step.state.forecasts.map((item) => [item.subject, item.effective, item.unavailable ?? null]), step.state.observations.map((item) => item.subject)])) };
      });
      expect(outcomes[1].rest).toEqual(outcomes[0].rest);
      expect([outcomes[1].at, outcomes[1].words]).toEqual([outcomes[0].at, [seen, seen]]);
      kinds.push([outcomes[1].decisions[0], String(outcomes[1].at <= GENERATION)]);
    }
    expect(kinds).toEqual([["changed", "true"], ["capacityExceeded", "true"], ["capacityExceeded", "true"]]);
    // 1 世代の上限ちょうどで採る（到達の字は数えない）。
    expect(generation(receive(crowd(full, growth), next, clock(wall)).state)).toBe(GENERATION);

    // (h) 到達の字は運用区分ごとに 65,536 byte まで。越える VTSE51 からは字を受けず、観測と通知は今どおり。訓練の字は通常の字の場所を使わない。
    const sizeOf = (state: TsunamiUnitState) => state.forecasts.reduce((sum, item) => sum + (item.arrivals == null ? 0 : Buffer.byteLength(`,"arrivals":${JSON.stringify(item.arrivals).replace(/(?<="controlDateTimeMs":)\d+/g, "9".repeat(17))}`)), 0); // 時刻は 17 桁で数える
    const filled = (operation: "normal" | "training", target: number): TsunamiUnitState => {
      const base = all([f09]), { notice: _notice, ...template } = base.forecasts[0], eventId = "20990101009999", subject = `${operation}/VTSE41/${eventId}`;
      const fill = (length: number): TsunamiUnitState => ({ ...base, forecasts: [...base.forecasts, { ...template, eventId, operation, subject, source: { ...template.source, operation, subject },
        arrivals: [{ code: "201", controlDateTimeMs: wall, firstHeight: { arrivalTimeRaw: null, condition: "x".repeat(length) } }] }] });
      return fill(target - sizeOf(fill(0)));
    };
    // 取消で残した時刻が 12 桁から 13 桁へ伸びても、保存を読み戻せる（合成。実の byte で 65,536 ちょうどになる津波情報を、別の津波警報へ受けさせる）。
    const EARLY = "2001-09-09T01:00:00Z", OTHER = "20990101009999", other = (xml: string) => xml.replaceAll(EVENT, OTHER);
    const early = all([vtse41Of("32-39_11_09_250206_VTSE41", sentAt(EARLY)), vtse51Of("32-39_11_10_250206_VTSE51", sentAt("2001-09-09T01:46:00Z")), cancelAt("2001-09-09T01:46:39Z"),
      vtse41Of("32-39_11_09_250206_VTSE41", (xml) => other(sentAt(EARLY)(xml)))]);
    const stuffed = (lengths: readonly number[]) => receive(early, vtse51Of("32-39_11_10_250206_VTSE51", (xml) => other(["201", "210", "220", "250"].reduce(
      (text, code, index) => forecastFirst(code, `<Condition>${"x".repeat(lengths[index])}</Condition>`)(text), xml))), clock(wall)).state;
    const actual = (state: TsunamiUnitState) => state.forecasts.reduce((sum, item) => sum + (item.arrivals == null ? 0 : Buffer.byteLength(`,"arrivals":${JSON.stringify(item.arrivals)}`)), 0);
    const spare = (size: (state: TsunamiUnitState) => number) => { const rest = 65_536 - size(stuffed([1, 1, 1, 1])); return [1, 1, 1, 1].map((one, index) => one + Math.floor((rest + index) / 4)); };
    for (const [size, accepted] of [[sizeOf, true], [actual, false]] as const) {
      const state = stuffed(spare(size));
      expect(reopen(take(state, cancelAt("2001-09-09T01:46:40Z"))).forecasts).toHaveLength(2);
      expect([sizeOf(state) === 65_536, forecast(state, `normal/VTSE41/${OTHER}`)?.arrivals != null]).toEqual([accepted, accepted]);
    }
    const own = sizeOf(informed), plain = receive(all([f09]), o10, clock(wall));
    for (const [operation, target, expected] of [["normal", 65_536 - own, [seen, seen]], ["normal", 65_536 - own + 1, [due, guessed]], ["training", 65_536, [seen, seen]]] as const) {
      const step = receive(filled(operation, target), o10, clock(wall));
      expect([changed(step).decision, words(step.state), step.state.observations, step.intents]).toEqual(["changed", expected, plain.state.observations, plain.intents]);
      expect(reopen(step.state).forecasts).toHaveLength(2);
    }
    const saved = JSON.stringify(tsunamiUnitCodec.encode(filled("normal", 60_000))), decoded = (json: string) => tsunamiUnitCodec.decode(JSON.parse(json) as JsonValue).kind;
    expect(decoded(JSON.stringify(tsunamiUnitCodec.encode(filled("normal", 65_537))))).toBe("invalid");
    // 日時として表せない時刻の保存は読み戻さない（17 桁の数え方が成り立たない）。
    expect([wall, 8.64e15, 8.64e15 + 1, wall + 0.5].map((at) => decoded(saved.replaceAll(`"controlDateTimeMs":${wall}`, `"controlDateTimeMs":${at}`)))).toEqual(["restored", "restored", "invalid", "invalid"]);
  });

  it("P3-CC-T04 contractBoundary / AC03(3): a mark stays on an older adoption and leaves on the same, a newer or a cancelling one", () => {
    const wide = report(3, areas(300));
    const rejected = receive(crowd(first(), 5_000), wide, at(3));
    expect(changed(rejected)).toEqual({ subject: CC, operation: "normal", decision: "changed", reason: null, change: "semantic",
      currentEstablished: null });
    expect(markOf(rejected.state)).toMatchObject({ reason: "capacityExceeded", source: { reportDateTimeRaw: raw(3) } });
    expect(forecast(rejected.state, CC)?.source.reportDateTimeRaw).toBe(raw(0));
    // 印を付けた拒否も失敗そのものを 1 行残し（AC07）、unit の未確認にはしない。
    expect(rejected.diagnostics).toEqual([{ level: "WARN", component: "tsunami", reason: "capacityRejected", unit: "U-T",
      inputId: wide.inputId }]);
    expect(rejected.outcomes).toEqual([{ kind: "accepted", change: "semantic", subjects: [expect.objectContaining({ transition: "unavailable", source: expect.objectContaining({ inputId: wide.inputId }) })] }]); // P3-TCN-T03
    expect(rejected.confirmationEvidence).toEqual([]);
    const older = receive(rejected.state, report(2), at(4));
    expect([forecast(older.state, CC)?.source.reportDateTimeRaw, markOf(older.state)?.source.reportDateTimeRaw]).toEqual([raw(2), raw(3)]);
    const room = free(older.state);
    for (const [label, material] of [["same", report(3, areas(300))], ["newer", report(5)], ["cancel", report(3, [], { infoType: "取消" })]] as const) {
      const cleared = receive(room, material, at(6));
      expect(changed(cleared).decision, label).toBe("changed");
      expect(forecast(cleared.state, CC), label).not.toHaveProperty("unavailable");
      if (label === "cancel") expect(forecast(cleared.state, CC)?.effective).toBe("cancelled");
    }
  });

  it("P3-CC-T04 contractBoundary / AC03(2): a rejection no newer than the mark is covered by it and does not unconfirm the unit", () => {
    const marked = receive(crowd(first(), 5_000), report(3, areas(300)), at(3)).state;
    // 同じ報の再送と、記録より新しく印より古い報。どちらも印が覆うので負の証拠を返さず、decision は capacityExceeded のまま。
    for (const material of [report(3, areas(300)), report(2, areas(300))]) {
      const again = receive(marked, material, at(4));
      expect(changed(again)).toEqual({ subject: CC, operation: "normal", decision: "capacityExceeded" });
      expect(again.confirmationEvidence).toEqual([]);
      expect(again.state).toBe(marked);
    }
  });

  it("P3-CC-T16 contractBoundary / AC10(2): from one full state a warning rejection adds the failure notice, an advisory one does not, an observation one adds the observation notice (P3-UTON-T02)", () => {
    // 件数の上限で拒否が起き、世代には失敗警報の入る余りがある state: VTSE41 の 512 件と VTSE51 の観測点 3,072 点。
    // 取消は外す: 取消を拒否させるには世代を満たすしかなく、そこでは失敗警報も入らないので段階の門を区別できない。
    const plain = first(), seed = plain.forecasts[0];
    const clone = (index: number): TsunamiForecastSubject => {
      const eventId = String(20980101000000 + index), subject = `normal/VTSE41/${eventId}`;
      return { ...seed, eventId, subject, source: { ...seed.source, subject } };
    };
    let full: TsunamiUnitState = { ...plain, forecasts: [seed, ...Array.from({ length: 511 }, (_, index) => clone(index + 1))] };
    for (let filler = 0; filler < 12; filler++) full = receive(full, decodeXml(observation({ eventId: String(20990101000100 + filler), at: raw(1),
      serial: 1, stations: Array.from({ length: 256 }, (_, index) => ({ code: String(30_000 + filler * 256 + index) })) }), "VTSE51"), at(1)).state;
    expect(full.observations.reduce((sum, item) => sum + item.stations.length, 0)).toBe(3_072);
    for (const [label, material, count] of [["warning", report(3, areas(1, "51"), { eventId: "20990101000020" }), 2],
      ["advisory", report(3, areas(1, "62"), { eventId: "20990101000021" }), 0],
      ["observation", decodeXml(observation({ eventId: "20990101000022", at: raw(3), serial: 1, stations: [{ code: "21001" }] }), "VTSE51"), 2],
    ] as const) {
      const refused = receive(full, material, at(3));
      expect(changed(refused).decision, label).toBe("capacityExceeded");
      expect(notices(refused.state), label).toHaveLength(count);
    }
  });

  // P3-UNIT-T-OVER-NOTICE-001: 通常の運用の画面に出ている VTSE52 の観測 256 点ずつで観測点を上限ちょうど（3,072 点）にした state。
  // 通常の運用の受信では画面に出ている通常の観測は退去の候補にならないので、新しい観測点を含む続報は断られる。
  const OBS = (index: number) => String(20990101000100 + index), OBS_SUBJECT = `normal/tsunamiObservation:VTSE52/${OBS(0)}`;
  const vtse52 = (index: number, minute: number, serial: number, stations: readonly { code: string; height?: string }[],
    options: { operation?: "normal" | "training"; control?: string } = {}) =>
    decodeXml(observation({ family: "VTSE52", eventId: OBS(index), at: raw(minute), serial, stations, ...options }), "VTSE52");
  const span = (index: number) => Array.from({ length: 256 }, (_, at) => ({ code: String(30_000 + index * 256 + at) }));
  const observed = (state: TsunamiUnitState, count: number) => {
    let full = state;
    for (let index = 0; index < count; index++) full = receive(full, vtse52(index, 1, 1, span(index)), at(1)).state;
    return full;
  };
  // 前の報の 256 点（1 点は高さの更新）と新しい 1 点の続報（観測点が 1 点増えて上限を越える）。
  const grow = (serial: number, extra: string) => [{ code: "30000", height: `0.${serial}` }, ...span(0).slice(1), { code: extra }];
  // P3-CC-T16 と同じ作り方で VTSE41 を 512 件にした予報を足す（予報の新しい報も件数で断られる）。
  const forecastsFull = (): TsunamiUnitState => {
    const plain = first(), seed = plain.forecasts[0];
    return { ...plain, forecasts: [seed, ...Array.from({ length: 511 }, (_, index) => {
      const eventId = String(20980101000000 + index + 1), subject = `normal/VTSE41/${eventId}`;
      return { ...seed, eventId, subject, source: { ...seed.source, subject } };
    })] };
  };
  const desktopId = (state: TsunamiUnitState) => JSON.parse(notices(state).find((item) => item.channel === "desktop")!.id) as unknown[];

  it("P3-UTON-T01 acceptance / AC01・AC02: an observation refused at the station limit adds the failure notice in every operation", () => {
    const full = observed(emptyState(), 12);
    expect(full.observations.reduce((sum, item) => sum + item.stations.length, 0)).toBe(3_072);
    const station = (state: TsunamiUnitState, code: string) => state.observations.find((item) => item.subject === OBS_SUBJECT)?.stations
      .find((item) => item.code === code);
    const kept = structuredClone(station(full, "30000"));
    expect(kept).toBeDefined();
    const refused = receive(full, vtse52(0, 3, 2, grow(2, "39999")), at(3));
    expect(changed(refused).decision).toBe("capacityExceeded");
    // 断った報は報番号も既存の観測点の高さも変えず、新しい観測点も足さない。
    expect([refused.state.observations.find((item) => item.subject === OBS_SUBJECT)?.source.serialRaw, station(refused.state, "30000"),
      station(refused.state, "39999")]).toEqual(["1", kept, undefined]);
    expect(notices(refused.state).map((item) => [item.channel, item.payload, item.priorityGroup, JSON.parse(item.id).at(4), JSON.parse(item.id).at(-1)]))
      .toEqual((["desktop", "sound"] as const).map((channel) => [channel, expect.objectContaining({ level: "info",
        title: "【処理できず】沖合の津波観測に関する情報（09:03 発表）", body: "保持できる量の上限に達したため、この情報を処理できませんでした。" }),
      "other", at(3).wallTimeMs, OBS_SUBJECT]));
    // 訓練: 詰め物は通常の運用の観測、対象は training の観測 1 件（training の受信は通常の記録を退去させず、対象は自分を退去させない）。
    const mixed = receive(observed(emptyState(), 11), vtse52(11, 1, 1, span(11), { operation: "training" }), at(1)).state;
    expect(mixed.observations.reduce((sum, item) => sum + item.stations.length, 0)).toBe(3_072);
    const drill = receive(mixed, vtse52(11, 3, 2, [...span(11), { code: "39999" }], { operation: "training" }), at(3));
    expect(changed(drill).decision).toBe("capacityExceeded");
    expect(drill.state.intents.filter((item) => item.subject === "training/capacityRejected").map((item) => [item.channel, item.payload.title]))
      .toEqual([["desktop", "【訓練】【処理できず】沖合の津波観測に関する情報（09:03 発表）"]]);
  });

  it("P3-UTON-T03 contractBoundary / AC02・AC03: observation and forecast rejections share one mark and keep separate ids", () => {
    const full = observed(forecastsFull(), 12);
    const warning = (minute: number) => report(minute, areas(1, "51"), { eventId: "20990101000020" });
    const refused = receive(full, vtse52(0, 3, 2, grow(2, "39999")), at(3)).state;
    expect(notices(refused).map((item) => item.payload.level)).toEqual(["info", "info"]);
    expect(changed(receive(full, warning(3), at(3))).decision).toBe("capacityExceeded");
    // (a) 1 分後の次の続報は作らず、1 件目の id・期限はそのまま。期限を過ぎただけでは作らず、過ぎた後の次の拒否で作る。
    const again = receive(refused, vtse52(0, 4, 3, grow(3, "39998")), at(4));
    expect([changed(again).decision, again.intents, notices(again.state)]).toEqual(["capacityExceeded", [], notices(refused)]);
    const lapsed = run(again.state, { kind: "deadline", clock: at(7) });
    expect([notices(lapsed.state), lapsed.state.failureMarks]).toEqual([[], []]);
    // 1 件目と同じ bytes の報をもう一度断る。2 回は ReportDateTime も同じなので、5 つ目は各回の受信の時計の値でなければ一致してしまう。
    const resent = receive(lapsed.state, vtse52(0, 3, 2, grow(2, "39999")), at(7)).state;
    expect(notices(resent).map((item) => item.payload.title))
      .toEqual(["【処理できず】沖合の津波観測に関する情報（09:03 発表）", "【処理できず】沖合の津波観測に関する情報（09:03 発表）"]);
    const [once, twice] = [desktopId(refused), desktopId(resent)];
    expect(once.slice(0, 2).concat(once.slice(3))).toEqual(["U-T", FAIL, "desktop", at(3).wallTimeMs, OBS_SUBJECT]);
    expect(twice).toEqual([...once.slice(0, 4), at(7).wallTimeMs, OBS_SUBJECT]);
    // (b) 予報の津波警報の【処理できず】がある間の観測の拒否は作らず、warning の通知は残る。
    const warned = receive(full, warning(3), at(3)).state;
    expect(notices(warned).map((item) => item.payload.level)).toEqual(["warning", "warning"]);
    expect(notices(receive(warned, vtse52(0, 4, 2, grow(2, "39999")), at(4)).state)).toEqual(notices(warned));
    // (c) 観測の通知がある state で予報の津波警報を断ると、warning の通知（予報の 5 要素の id）が置き換える。
    expect(notices(receive(refused, warning(4), at(4)).state).map((item) => [item.payload.level, JSON.parse(item.id).length]))
      .toEqual([["warning", 5], ["warning", 5]]);
    // (d) 同じ送信時刻の観測と大津波警報を同じ受信の時計で断る。受信の時計は 2 つの報の ReportDateTime（09:05）と違う値にする。
    const control = new Date(base + 5 * 60_000).toISOString(), later = clock(base + 5 * 60_000 + 30_000, 5);
    const first5 = receive(full, vtse52(0, 5, 2, grow(2, "39999"), { control }), later).state;
    const major = receive(first5, decodeXml(vtse41({ at: raw(5), eventId: "20990101000030", areas: areas(1, "52"), control }), "VTSE41"), later).state;
    const [observedDesktop] = notices(first5), [majorDesktop] = notices(major);
    expect([majorDesktop.payload.level, majorDesktop.channel, observedDesktop.channel]).toEqual(["critical", "desktop", "desktop"]);
    expect(majorDesktop.id).not.toBe(observedDesktop.id);
    for (const channel of ["desktop", "sound"] as const) {
      const [one, two] = [first5, major].map((state) => JSON.parse(notices(state).find((item) => item.channel === channel)!.id) as unknown[]);
      expect([one.slice(0, 5), one[5]], channel).toEqual([two, OBS_SUBJECT]);
      expect(two[4], channel).toBe(later.wallTimeMs);
    }
    const delivered = run(major, { kind: "intentUpdate", clock: later, intentUpdate: [{ ...observedDesktop, attempts: 1,
      nextAttemptAt: observedDesktop.createdAt, disposition: "delivered" as const, lossReason: null }] }).state;
    expect(delivered.intents.find((item) => item.id === majorDesktop.id)?.disposition).toBe("pending");
  });

  type Saved = { failureMarks: Record<string, unknown>[]; intents: Record<string, unknown>[] };
  const encoded = (state: TsunamiUnitState) => JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(state))) as Saved;
  const decode = (payload: unknown) => tsunamiUnitCodec.decode(JSON.parse(JSON.stringify(payload)) as JsonValue);

  it("P3-UTON-T04 contractBoundary / AC04: an info failure mark round-trips and a normal one stays invalid", () => {
    const refused = receive(observed(emptyState(), 12), vtse52(0, 3, 2, grow(2, "39999")), at(3)).state;
    expect(refused.failureMarks.map((item) => [item.operation, item.level])).toEqual([["normal", "info"]]);
    const value = encoded(refused);
    const decoded = decode(value);
    if (decoded.kind !== "restored") throw new Error("info mark does not restore");
    expect([decoded.state.failureMarks, decoded.state.intents]).toEqual([refused.failureMarks, refused.intents]);
    expect(decode({ ...value, failureMarks: [{ ...value.failureMarks[0], level: "normal" }] }).kind).toBe("invalid");
  });

  it("P3-UTON-T04 contractBoundary / AC02: forecast failure notice ids saved by older builds (4 and 5 elements) restore", () => {
    // 前の build が保存した予報の失敗の通知: id を 4 要素（P3-NOTICE-REGEN-001 の前）と 5 要素（本契約の前）に置いた保存。
    const warning = receive(forecastsFull(), report(3, areas(1, "51"), { eventId: "20990101000020" }), at(3));
    expect(changed(warning).decision).toBe("capacityExceeded");
    const saved = encoded(warning.state);
    for (const size of [4, 5]) {
      const ids = new Map(saved.intents.filter((item) => item.subject === FAIL)
        .map((item) => [item.id, JSON.stringify((JSON.parse(item.id as string) as unknown[]).slice(0, size))]));
      expect(ids.size, String(size)).toBe(2);
      const older = { ...saved, intents: saved.intents.map((item) => ids.has(item.id) ? { ...item, id: ids.get(item.id) } : item) };
      const restored = decode(older);
      if (restored.kind !== "restored") throw new Error(`${size}-element failure notice ids do not restore`);
      expect([notices(restored.state).map((item) => item.id), restored.state.failureMarks], String(size))
        .toEqual([[...ids.values()], warning.state.failureMarks]);
    }
  });

  it("P3-CC-T05 contractBoundary / AC03(2)・AC04(3): without room for the mark only the desktop title changes, without room for that nothing", () => {
    const pending = (state: TsunamiUnitState) => state.intents.filter((item) => item.disposition === "pending")
      .map((item) => [item.id, item.channel, item.payload.title, item.expiresAt]);
    // 印（ReportRef 1 つ、約 300 byte）は入らず、title の『【09:00 発表・遅れて通知】』（36 byte）は入る。
    const tight = crowd(first(), 100);
    const step = receive(tight, report(3, areas(300)), at(3));
    expect(changed(step)).toEqual({ subject: CC, operation: "normal", decision: "capacityExceeded" });
    expect(step.state.forecasts).toBe(tight.forecasts);
    expect(step.confirmationEvidence).toEqual([{ source: "capacityExceeded", scopes: [{ unit: "U-T", operation: "normal", kind: "unit" }] }]);
    expect(pending(step.state)).toEqual(pending(tight).map(([id, channel, title, expiresAt]) =>
      [id, channel, channel === "desktop" ? `【09:00 発表・遅れて通知】${title}` : title, expiresAt]));
    const full = crowd(first(), 5);
    expect(receive(full, report(3, areas(300)), at(3)).state).toBe(full);
  });

  it("P3-CC-T09 contractBoundary / AC05: an unmarked save restores without marks, marks and failure notices round-trip, and foreign marks are invalid", () => {
    const roundTrip = (state: TsunamiUnitState) => tsunamiUnitCodec.decode(JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(state))) as JsonValue);
    const plain = roundTrip(first());
    expect(plain.kind === "restored" && plain.state.forecasts[0]).not.toHaveProperty("unavailable");
    const marked = receive(crowd(first(), 5_000), report(3, areas(300)), at(3)).state;
    const both = receive(marked, big(4, "20990101000012"), at(4)).state;
    expect(notices(both).map((item) => item.payload.level)).toEqual(["warning", "warning"]);
    const decoded = roundTrip(both);
    if (decoded.kind !== "restored") throw new Error("marked state does not restore");
    expect([decoded.state.forecasts, decoded.state.intents]).toEqual([both.forecasts, both.intents]);
    type Row = Record<string, unknown>;
    const value = JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(both))) as { forecasts: Row[]; observations: Row[]; intents: Row[] };
    const mark = value.forecasts[0].unavailable as Row, source = mark.source as Row;
    const withMark = (patch: Row) => ({ ...value, forecasts: [{ ...value.forecasts[0], unavailable: { ...mark, ...patch } }] });
    const observed = JSON.parse(JSON.stringify(receive(emptyState(), decodeXml(observation({ at: raw(1), serial: 1,
      stations: [{ code: "21001" }] }), "VTSE51"), at(1)).state.observations[0])) as Row;
    const notice = value.intents.find((item) => item.subject === FAIL)!;
    const invalid: [string, unknown][] = [
      ["reason", withMark({ reason: "historyUnavailable" })],
      ["source missing", withMark({ source: undefined })],
      ["other operation", withMark({ source: { ...source, operation: "training", subject: "training/VTSE41/20990101000011" } })],
      ["other EventID", withMark({ source: { ...source, subject: "normal/VTSE41/20990101000099" } })],
      ["other family", withMark({ source: { ...source, family: "VTSE51" } })],
      ["released record", { ...value, forecasts: [{ ...value.forecasts[0], effective: "released", areas: [], retainUntil: 1 }] }],
      ["observation", { ...value, observations: [{ ...observed, unavailable: mark }] }],
      ["notice of another unit", { ...value, intents: [...value.intents, { ...notice, id: "x", source: { ...(notice.source as Row),
        subject: "normal/VXSE53/20990101000012", family: "VXSE53" } }] }],
      ["notice of another operation", { ...value, intents: [...value.intents, { ...notice, id: "y", source: { ...(notice.source as Row),
        operation: "training", subject: "training/VTSE41/20990101000012" } }] }],
    ];
    for (const [label, payload] of invalid) expect(tsunamiUnitCodec.decode(JSON.parse(JSON.stringify(payload)) as JsonValue).kind, label).toBe("invalid");
  });

  it("P3-CC-T17 contractBoundary / AC10(5): a failure notice without room is not added and the lighter one stays pending", () => {
    const warned = receive(crowd(first(), 5_000), big(3, "20990101000012"), at(3)).state;
    const light = notices(warned);
    expect(light.map((item) => [item.payload.level, item.disposition])).toEqual([["warning", "pending"], ["warning", "pending"]]);
    // 世代: 昇格の失敗警報 2 件が入らなければ、昇格もせず軽い失敗警報がそのまま残り、何も退去しない。置き換える軽い失敗警報は
    // intents から外れる（P3-NL-AC05 (1)）ので、増えるのは題と level の数 byte。その増え分ちょうどの余りなら昇格が入り、1 byte 少なければ入らない。
    const roomy = crowd(free(warned), 5_000), promote = big(4, "20990101000013", "52"); // 同じ material を 3 回使う（作るたびに inputId の連番が進み、桁上がりで byte の境界がずれる）
    const growth = generation(receive(roomy, promote, at(4)).state) - generation(roomy);
    const fits = crowd(free(warned), growth);
    expect(notices(receive(fits, promote, at(4)).state).map((item) => item.payload.level)).toEqual(["critical", "critical"]);
    const exact = crowd(free(warned), growth - 1);
    const byGeneration = receive(exact, promote, at(4));
    expect(changed(byGeneration).decision).toBe("capacityExceeded");
    expect(byGeneration.state).toBe(exact);
    // 件数: pending が 128 件なら最初の失敗警報も入らない（置き換える軽い失敗警報が無いので件数が増える）。
    const plain = first();
    const filler = intentsOf("normal/VTSE41/20990101000099", 128 - plain.intents.filter((item) => item.disposition === "pending").length,
      "info", base);
    const counted = crowd({ ...plain, intents: [...plain.intents, ...filler] }, 5_000);
    const byCount = receive(counted, big(4, "20990101000013", "52"), at(4));
    expect(changed(byCount).decision).toBe("capacityExceeded");
    expect(byCount.state).toBe(counted);
    // byte: pending（予約込み）が 131,072 byte の 300 byte 手前なら、件数に余りがあっても失敗警報 2 件（約 1 KB）は入らない。
    const template = plain.intents[0];
    // 詰め物は退去できない緊急群の pending にする（退去した pending は intents から外れて世代が空く、P3-NL-AC05 (1)）。
    const withPending = (body: string): TsunamiUnitState => ({ ...plain, intents: [...plain.intents,
      { ...template, id: "U-T:pending-pad", priorityGroup: "normalTsunamiEmergency", payload: { ...template.payload, level: "critical", body } }] });
    const pendingBytes = (state: TsunamiUnitState) => {
      const values = state.intents.filter((item) => item.disposition === "pending");
      return Buffer.byteLength(JSON.stringify(values)) + values.reduce((sum, item) => sum + deliveryGrowth(item), 0);
    };
    const heavy = withPending("x".repeat(131_072 - 300 - pendingBytes(withPending(""))));
    expect(pendingBytes(heavy)).toBe(131_072 - 300);
    const byBytes = crowd(heavy, 5_000);
    expect(receive(byBytes, big(4, "20990101000013", "52"), at(4)).state).toBe(byBytes);
  });

  it("P3-CC-T18 contractBoundary / AC10(6)(7): the same or a lighter rejection keeps the notice, a heavier one replaces it, a reclaimed one rings again", () => {
    const warned = receive(crowd(first(), 5_000), big(3, "20990101000012"), at(3)).state;
    const light = notices(warned);
    for (const material of [big(3, "20990101000012"), big(2, "20990101000014"), big(4, "20990101000015")]) {
      const again = receive(warned, material, at(4));
      expect(changed(again).decision).toBe("capacityExceeded");
      expect(notices(again.state)).toEqual(light);
    }
    const heavy = receive(warned, big(4, "20990101000016", "52"), at(4)).state;
    // P3-NL-AC01 (4)・AC05 (1): ID は拒否した報の版の鍵から作り、置き換えた軽い失敗警報は intents から外れる。
    expect(notices(heavy).map((item) => [item.id, item.payload.level, item.disposition])).toEqual((["desktop", "sound"] as const).map((channel) =>
      [JSON.stringify(["U-T", FAIL, JSON.stringify([Date.parse(raw(4))]), channel, at(4).wallTimeMs]), "critical", "pending"]));
    // (a) 旧警報の予約の更新は、昇格の後には採られない（owner は pending でない intent への更新を採らない）。
    const empty = restoreOwner({ runId: "run", place: "urgent", clock: at(4), restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
      "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const owner = { ...empty, units: { ...empty.units, "U-T": heavy } };
    expect(intentUpdateOwner(owner, "U-T", [{ ...light[0], attempts: 1, nextAttemptAt: base, disposition: "pending", lossReason: null }], at(4),
      linkedUnitTable).adopted).toBe(false);
    // (b) 走行中の旧警報は A7 が superseded で止め、次は新しい失敗警報（緊急群）が選ばれる。
    const deadlines = Object.fromEntries(heavy.intents.filter((item) => item.disposition === "pending" && item.channel === "desktop")
      .map((item) => [JSON.stringify(["U-T", item.id]), { retryAtMonotonicMs: 0, expiresAtMonotonicMs: 1e12 }]));
    const running: NotificationAttempt = { attemptId: "old", intentId: light[0].id, unit: "U-T", subject: FAIL, operation: "normal",
      channel: "desktop", priorityGroup: "normalTsunamiEmergency", payload: light[0].payload, soundAsset: null, selectedAtMonotonicMs: 0,
      timeoutAtMonotonicMs: 1e12, expiresAt: light[0].expiresAt };
    const stopping = selectNotificationAttempt({ intents: heavy.intents, deadlines: { desktop: deadlines, sound: {} },
      channels: { desktop: { kind: "running", attempt: running }, sound: { kind: "idle" } } }, at(4));
    expect(stopping.abortRequests).toEqual([{ attemptId: "old", cause: "superseded" }]);
    const next = selectNotificationAttempt({ intents: heavy.intents, deadlines: { desktop: deadlines, sound: {} },
      channels: { desktop: { kind: "idle" }, sound: { kind: "idle" } } }, at(4));
    expect(next.attempts.map((item) => [item.intentId, item.priorityGroup])).toEqual([[notices(heavy)[0].id, "normalTsunamiEmergency"]]);
    // 保存して復元した後も判定は同じ（critical が残る間は warning を作らない）。
    const restored = tsunamiUnitCodec.decode(JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(heavy))) as JsonValue);
    if (restored.kind !== "restored") throw new Error("notice state does not restore");
    expect(notices(receive(restored.state, big(5, "20990101000017"), at(5)).state)).toEqual(notices(heavy));
    // 失敗警報の intent が期限で回収された後は、同じ段階の拒否でも再び鳴る。
    const reclaimed = run(heavy, { kind: "deadline", clock: at(10) }).state;
    expect(notices(reclaimed)).toEqual([]);
    expect(notices(receive(reclaimed, big(11, "20990101000018"), at(11)).state).map((item) => item.payload.level)).toEqual(["warning", "warning"]);
  });

  // P3-NL-AC02 (6): 失敗警報が配送されて intents から外れた後も、失敗の印の until の内は同じ段階の拒否で鳴らない。
  it("P3-NL-T01 acceptance / AC02 (6): a delivered failure notice leaves the intents and its mark keeps the same stage silent", () => {
    const warned = receive(crowd(first(), 5_000), big(3, "20990101000012"), at(3)).state;
    const delivered = run(warned, { kind: "intentUpdate", clock: at(3), intentUpdate: notices(warned).map((item) => ({ ...item, attempts: 1,
      nextAttemptAt: item.createdAt, disposition: "delivered" as const, lossReason: null })) }).state;
    expect([notices(delivered), delivered.failureMarks.map((item) => item.level)]).toEqual([[], ["warning"]]);
    const again = receive(delivered, big(4, "20990101000015"), at(4));
    expect([changed(again).decision, again.intents, notices(again.state)]).toEqual(["capacityExceeded", [], []]);
  });

  // P3-NL-AC08 (1)(4)・AC15 (4): 失敗警報の started も復元で外れ、もう一方は戻る。
  it("P3-NL-T07 contractBoundary / AC08・AC15 (4): a started failure notice is dropped at restore and the other one returns", () => {
    const warned = receive(crowd(first(), 5_000), big(3, "20990101000012"), at(3)).state;
    const [desktop, sound] = notices(warned);
    expectRestoreStarted({ intents: [desktop, sound], make: (intents) => ({ ...warned, intents }),
      restore: (state, clockAt) => run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(state), clock: clockAt }) });
  });

  it("P3-CC-T19 regression / AC08(13)・P4-NMK-AC05 (2): a second observation report of the same sent time is held without a notice", () => {
    const once = receive(emptyState(), decodeXml(observation({ at: raw(1), serial: 1, stations: [{ code: "21001" }] }), "VTSE51"), at(1));
    const second = receive(once.state, decodeXml(observation({ at: raw(1), serial: 1, stations: [{ code: "21002" }] }), "VTSE51"), at(2));
    expect([changed(second), second.intents, second.state.intents]).toEqual([expect.objectContaining({ decision: "unchanged", reason: "stale" }), [], once.state.intents]);
  });

  it("P3-CC-T20 contractBoundary / AC10(9): a rejection that only adds a failure notice is attributed to the generation it raises", () => {
    const empty = restoreOwner({ runId: "run", place: "urgent", clock: at(0), restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
      "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const state = crowd(first(), 5_000);
    const owner = { ...empty, units: { ...empty.units, "U-T": state } };
    const generationG = state.persistence.currentGeneration;
    // 世代 G の保存中（capture の後）に、新しい subject の拒否で失敗警報だけが入って G+1 へ進む。
    const captured = capturedOwner(owner, { unit: "U-T", attemptId: "save-g", generation: generationG, capturedAt: 1 }, linkedUnitTable).state;
    const material = big(3, "20990101000012");
    const rejected = receiveOwner(captured, { runId: "run", inputId: material.inputId, result: { kind: "decoded", material } }, at(3),
      linkedUnitTable);
    expect(notices(rejected.state.units["U-T"]!)).toHaveLength(2);
    expect(rejected.state.units["U-T"]!.forecasts).toBe(state.forecasts);
    expect(rejected.generationInputIds).toEqual({ "U-T": [material.inputId] });
    const acked = checkpointResultOwner(rejected.state, { kind: "acknowledged", attemptId: "save-g", unit: "U-T", generation: generationG,
      ackAt: 2, encodedByteLength: 1 }, linkedUnitTable).state.units["U-T"]!.persistence;
    expect(acked).toMatchObject({ kind: "pending", savedGeneration: generationG, currentGeneration: generationG + 1 });
  });

  it("P3-CC-T20 contractBoundary / AC08(14): after the ack of G the rejected input stays with G+1, whose save restores the failure notice", async () => {
    const directory = mkdtempSync(join(tmpdir(), "fleq-cc-t20-"));
    try {
      const crowded = crowd(first(), 5_000);
      // "seed" の入力で U-T を拒否の起きる state にする（世代を 1 つ進める）。ほかの入力は本物の U-T。
      const units: UnitTable = { ...linkedUnitTable, "U-T": { ...linkedUnitTable["U-T"], reduce: (state, input) =>
        input.kind === "receive" && input.material.inputId === "seed" ? { state: { ...crowded, persistence: { kind: "pending",
          currentGeneration: state.persistence.currentGeneration + 1, savedGeneration: state.persistence.savedGeneration,
          savedCapturedAt: state.persistence.savedCapturedAt, savedAckAt: state.persistence.savedAckAt, dirtySince: input.clock.monotonicMs } },
          nextDeadline: null, decisions: [], intents: [], outcomes: [], diagnostics: [], displayChanges: [], confirmationEvidence: [] }
          : linkedUnitTable["U-T"].reduce(state, input) } };
      // 世代 G の保存は file を開くところで止め、その間に拒否の入力を入れる。
      let release!: () => void;
      const gate = new Promise<void>((done) => { release = done; });
      const files = nodeCheckpointFileSystem();
      let opens = 0;
      const parked: CheckpointFileSystem = { ...files, open: async (path) => { if (opens++ === 0) await gate; return files.open(path); } };
      const replies: OwnerReply[] = [];
      const host = (table: UnitTable, fileSystem: CheckpointFileSystem) => new OwnerHost({ start: { place: "urgent",
        stateDirectory: join(directory, "state"), publisherTimeOriginMs: 0, measured: false, inputHeap: false }, units: table,
        codecs: linkedUnitCodecs, fileSystem, sharedNow: () => 1, reply: (reply) => { replies.push(reply); }, fail: (error) => { throw error; } });
      const input = (inputId: string, minute: number, xml: string) => ({ kind: "input" as const, clock: at(minute), sharedMs: 1, basis: "verified" as const,
        envelope: envelope("run", "VTSE41", inputId, Buffer.from(xml), at(minute)) });
      const owner = host(units, parked);
      owner.handle({ kind: "restore", runId: "run", clock: at(0), sharedMs: 1, basis: "verified" });
      owner.handle(input("seed", 1, vtse41({ at: raw(0), areas: areas(1) })));
      owner.handle({ kind: "checkpointGrant", grantId: "save-g", unit: "U-T", mode: "save", retryReason: "notRetry", inputBoundary: null, clock: at(1), sharedMs: 1, basis: "verified" });
      owner.handle(input("reject", 3, vtse41({ eventId: "20990101000012", at: raw(3), areas: areas(300, "51") })));
      release();
      const saves = () => replies.flatMap((reply) => reply.kind === "checkpointDone" ? [reply] : []);
      await vi.waitFor(() => expect(saves()).toHaveLength(1));
      owner.handle({ kind: "checkpointGrant", grantId: "save-g1", unit: "U-T", mode: "save", retryReason: "notRetry", inputBoundary: null, clock: at(3), sharedMs: 1, basis: "verified" });
      await vi.waitFor(() => expect(saves()).toHaveLength(2));
      const [saveG, saveG1] = saves();
      expect([saveG.result?.kind, saveG.result?.generation, saveG1.result?.kind, saveG1.result?.generation]).toEqual(["acknowledged", 1, "acknowledged", 2]);
      expect(saveG1.measurements.length).toBeGreaterThan(0);
      expect(saveG1.measurements.map((item) => item.inputIds)).toEqual(saveG1.measurements.map(() => ["reject"]));
      // G+1 の保存から復元すると失敗警報が pending のまま戻る（音 60 秒の期限の内）。
      replies.length = 0;
      host(linkedUnitTable, files).handle({ kind: "restore", runId: "run-2", clock: { wallTimeMs: at(3).wallTimeMs + 30_000, monotonicMs: 0 }, sharedMs: 1, basis: "verified" });
      await vi.waitFor(() => expect(replies[0]?.kind).toBe("restored"));
      const restored = replies[0];
      if (restored.kind !== "restored") throw new Error("restored expected");
      expect(restored.units.find((item) => item.unit === "U-T")?.pendingIntents.filter((item) => item.subject === FAIL)
        .map((item) => [item.channel, item.payload.level])).toEqual([["desktop", "warning"], ["sound", "warning"]]);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  // P3-NL-T06（P3-NL-AC14 の数え方。describe の最後に置く）:
  // 保存済みの U-T が容量で報を断っただけ（unit の state は不変）でも owner が世代を進めてその入力に帰属させ、unit の診断（count のある
  // tsunamiCapacityEvicted を含む）と採用した更新の lossReason を理由ごとに足す。件数は保存→復元で残り、capture が外した期限の後の行は
  // 加算元からも外れて、同じ理由をまた足すと 1 件から数え直す。publisher の失効の診断を owner で二重に数えないことは notification-wiring の T06。
  it("P3-NL-T06 contractBoundary / AC14: a refusal that leaves the unit unchanged still raises a generation, and the counts survive a restore", () => {
    const saved = { kind: "saved" as const, currentGeneration: 1, savedGeneration: 1, savedCapturedAt: null, savedAckAt: null, dirtySince: null };
    const full: TsunamiUnitState = { ...crowd(first(), 5), persistence: saved };
    // 退去の件数（count）を数えることを確かめるため、拒否の 1 歩に count 3 の tsunamiCapacityEvicted を添える unit の表（owner は unit の
    // 診断をそのまま数える）。
    const units: UnitTable = { ...linkedUnitTable, "U-T": { ...linkedUnitTable["U-T"], reduce: (state, input) => {
      const step = linkedUnitTable["U-T"].reduce(state, input);
      return input.kind !== "receive" ? step : { ...step, diagnostics: [...step.diagnostics, { level: "INFO", component: "tsunami",
        reason: "tsunamiCapacityEvicted", unit: "U-T", count: 3 }] };
    } } };
    const empty = restoreOwner({ runId: "run", place: "urgent", clock: at(0), restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
      "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const refuse = (state: typeof empty, minute: number, clockAt = at(minute)) => {
      const wide = report(minute, areas(300));
      return { wide, step: receiveOwner(state, { runId: "run", inputId: wide.inputId, result: { kind: "decoded", material: wide } }, clockAt, units) };
    };
    const { wide, step: refused } = refuse({ ...empty, units: { ...empty.units, "U-T": full } }, 3);
    const unit = refused.state.units["U-T"]!;
    expect([unit.forecasts === full.forecasts, unit.persistence, refused.generationInputIds["U-T"]]).toEqual([true,
      { ...saved, kind: "pending", currentGeneration: 2, dirtySince: 3 }, [wide.inputId]]);
    const pending = unit.intents.slice(0, 2);
    const expired = intentUpdateOwner(refused.state, "U-T", pending.map((item) => ({ ...item, disposition: "expired" as const,
      lossReason: "notificationExpiredClockUnverified" as const })), at(4), linkedUnitTable);
    const losses = [{ reason: "capacityRejected", count: 1, lastAt: at(3).wallTimeMs }, { reason: "tsunamiCapacityEvicted", count: 3, lastAt: at(3).wallTimeMs },
      { reason: "notificationExpiredClockUnverified", count: 2, lastAt: at(4).wallTimeMs }];
    expect([expired.adopted, expired.state.losses["U-T"]]).toEqual([true, losses]);
    const back = restoreOwner({ runId: "run-2", place: "urgent", clock: at(5), restored: { "U-E": { kind: "empty" }, "U-Q": { kind: "empty" },
      "U-N": { kind: "empty" }, "U-V": { kind: "empty" }, "U-T": { kind: "restored", envelope: { schemaVersion: "p3-tsunami-unit-v9", unit: "U-T",
        generation: 3, capturedAt: at(4).wallTimeMs, payload: tsunamiUnitCodec.encode(expired.state.units["U-T"]!) as JsonValue,
        losses: expired.state.losses["U-T"], sha256: "0".repeat(64) }, slot: "A" } } }, linkedUnitTable, linkedUnitCodecs);
    expect(back.state.losses["U-T"]).toEqual(losses);
    // 拒否の 2 行の lastAt＋24 時間ちょうどの capture は、その 2 行を外し、加算元からも外す。同じ理由をまた足すと 1 件から。
    const generation = expired.state.units["U-T"]!.persistence.currentGeneration;
    const captured = capturedOwner(expired.state, { attemptId: "a1", unit: "U-T", generation, capturedAt: at(3).wallTimeMs + 86_400_000 }, units);
    expect(captured.state.losses["U-T"]).toEqual([losses[2]]);
    expect(refuse(captured.state, 6).step.state.losses["U-T"]).toEqual([losses[2], { reason: "capacityRejected", count: 1, lastAt: at(6).wallTimeMs },
      { reason: "tsunamiCapacityEvicted", count: 3, lastAt: at(6).wallTimeMs }]);
  });
});

// sequences.json の履歴 oracle（expected:<seq>:<position>）を step ごとに照合する。save と restart は codec を通す。
// P3-NL-T01（P3-NL-AC01・AC02・AC05 の行。H19 の取消 AC09・AC13 は発注 2）: ID は世代番号を含まず、同じ報を保存→復元の後に origin（live・replay）
// によらず受け直しても intent を作らない。終端の更新は intent を外し、owner は intents に無く世代が進んだことで採用を確かめる。
it("P3-NL-T01 acceptance / AC01・AC02・AC05: a resent warning makes no intent after a restore, and a terminal update leaves the intents", () => {
  const warning = decodeFixture("synthetic_VTSE41_e01_311warning", "VTSE41");
  const at = clock(Date.parse(warning.reportDateTimeRaw));
  const first = receive(emptyState(), warning, at);
  expect(first.intents.map((item) => item.id)).toEqual(first.intents.map((item) => JSON.stringify(["U-T", item.subject, "", versionKey(item.source),
    item.transition, item.channel])));
  const restored = run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(first.state), clock: at }).state;
  for (const origin of ["live", "replay"] as const) expect([origin, receive(restored, { ...warning, origin }, at).intents]).toEqual([origin, []]);
  const empty = restoreOwner({ runId: "run", place: "urgent", clock: at, restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
    "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
  const updated = intentUpdateOwner({ ...empty, units: { ...empty.units, "U-T": first.state } }, "U-T", first.intents.map((item) => ({ ...item, attempts: 1,
    nextAttemptAt: at.wallTimeMs, disposition: "delivered" as const, lossReason: null })), at, linkedUnitTable);
  const unit = updated.state.units["U-T"]!;
  expect([updated.adopted, unit.intents, forecast(unit, first.intents[0].subject)?.notice?.evidence]).toEqual([true, [], "unknown"]);
});

// P3-NL-T01 の H19 の行（P3-NL-AC09・AC10・AC13）: owner を通し、synthetic_VTSE41_e01_311warning の警報への取消（synthetic_VTSE41_cancel の
// EventID と時刻をこの警報の後に替えたもの）は、警報が active のときと、解除で記憶になった後でも印の証拠（unknown）があれば通知し、文面に種類
// （取消の報の Head/Title）と取り消した記録の発表時刻を書く。印の証拠が unattempted の解除の後と、記録の無い系列の取消は通知しない。
it("P3-NL-T01 acceptance / AC09・AC10・AC13: a cancel notifies while active or after a release with notice evidence, never for an unknown series", () => {
  const warning = decodeFixture("synthetic_VTSE41_e01_311warning", "VTSE41");
  const cancel = decodeFixture("synthetic_VTSE41_cancel", "VTSE41", (xml) => xml.replaceAll("20110311144640", "20260101115800")
    .replace("2011-03-11T15:05:00+09:00", "2026-01-01T12:05:00+09:00").replace("2011-03-11T06:05:00Z", "2026-01-01T03:05:00Z"));
  const release = decodeXml(vtse41({ eventId: "20260101115800", at: "2026-01-01T12:01:00+09:00", areas: [{ code: "311", name: "千葉県内房", kind: "50" }] }),
    "VTSE41");
  const at = clock(Date.parse(cancel.reportDateTimeRaw));
  const empty = restoreOwner({ runId: "run", place: "urgent", clock: at, restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
    "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
  const owner = (state: typeof empty, material: typeof warning) => receiveOwner(state, { runId: "run", inputId: material.inputId,
    result: { kind: "decoded", material } }, at, linkedUnitTable).state;
  const cancels = (state: typeof empty) => state.units["U-T"]!.intents.filter((item) => item.transition === "cancelled")
    .map((item) => [item.channel, item.payload.level, item.payload.title, item.payload.body]);
  const expected = ["[取消] 大津波警報・津波警報・津波注意報・津波予報（11:59 発表）", "11:59 発表の大津波警報・津波警報・津波注意報・津波予報を取り消しました"];
  const active = owner(empty, warning);
  expect(cancels(owner(active, cancel))).toEqual([["desktop", "cancel", ...expected], ["sound", "cancel", ...expected]]);
  // 解除で記憶になった系列。通知を試みた印（unknown）なら取消を通知し、試みていなければ通知しない。
  const tried = intentUpdateOwner(active, "U-T", active.units["U-T"]!.intents.map((item) => ({ ...item, attempts: 1, lastAttempt: "started" as const,
    lossReason: null })), at, linkedUnitTable).state;
  for (const [base, notified] of [[tried, true], [active, false]] as const) {
    const released = owner(base, release);
    const record = released.units["U-T"]!.forecasts.find((item) => item.eventId === "20260101115800");
    expect([record?.effective, record?.notice?.evidence]).toEqual(["released", notified ? "unknown" : "unattempted"]);
    expect(cancels(owner(released, cancel)).length).toBe(notified ? 2 : 0);
  }
  expect(cancels(owner(empty, cancel))).toEqual([]);
  // P4-TSR-T05（P4-TSR-AC05）: 取り消した発表の時刻。記録の無い取消と、取消の後の新しい取消には載せない。
  const cancelledAt = (state: TsunamiUnitState, material: typeof warning) => facts(receive(state, material, at)).cancelledAt;
  const next = (infoType: "発表" | "取消", minute: number) => decodeXml(observation({ at: `2026-01-01T12:0${minute}:00+09:00`, serial: minute, infoType, stations: [{ code: "21001" }] }), "VTSE51");
  const secondCancel = decodeXml(vtse41({ eventId: "20260101115800", at: "2026-01-01T12:06:00+09:00", infoType: "取消" }), "VTSE41");
  const issued = receive(emptyState(), warning, at).state, observed = receive(emptyState(), next("発表", 1), at).state;
  expect([cancelledAt(issued, cancel), cancelledAt(observed, next("取消", 2))]).toEqual([warning.reportDateTimeRaw, "2026-01-01T12:01:00+09:00"]);
  expect([cancelledAt(emptyState(), cancel), cancelledAt(receive(issued, cancel, at).state, secondCancel)]).toEqual([undefined, undefined]);
});

// P3-NL-T05（P3-NL-AC11、H09）: 津波注意報だけの報は警報の音（warning）で、群は other のまま（A7 の選択で津波緊急の群に入らない）。
// 警報の報は normalTsunamiEmergency。容量で拒否した注意報だけの報が失敗警報を作らないことは P3-CC-T16 が確かめる。
// 32-39_13_07 は訓練の注意報の解除なので、通常運用の注意報の発令に書き換えて使う（区域は同じ 5 つ）。
it("P3-NL-T05 acceptance / AC11: an advisory-only report sounds as a warning but stays in the other group", () => {
  const advisory = decodeFixture("32-39_13_07_250206_VTSE41", "VTSE41", (xml) => xml.replace("<Status>訓練</Status>", "<Status>通常</Status>")
    .replaceAll("<Name>津波注意報解除</Name>", "<Name>津波注意報</Name>").replaceAll("<Code>60</Code>", "<Code>62</Code>"));
  const warning = decodeFixture("synthetic_VTSE41_e01_311warning", "VTSE41");
  const issued = receive(emptyState(), advisory, clock(Date.parse(advisory.reportDateTimeRaw)));
  expect(issued.intents.map((item) => [item.channel, item.payload.level, item.priorityGroup])).toEqual([["desktop", "warning", "other"],
    ["sound", "warning", "other"]]);
  const desktop = issued.intents[0];
  const selected = selectNotificationAttempt({ intents: [desktop], channels: { desktop: { kind: "idle" }, sound: { kind: "idle" } },
    deadlines: { desktop: { [JSON.stringify(["U-T", desktop.id])]: { retryAtMonotonicMs: 0, expiresAtMonotonicMs: 1e9 } }, sound: {} } },
  { wallTimeMs: desktop.createdAt, monotonicMs: 0 });
  expect(selected.attempts.map((item) => item.priorityGroup)).toEqual(["other"]);
  expect(receive(emptyState(), warning, clock(Date.parse(warning.reportDateTimeRaw))).intents.map((item) => item.priorityGroup))
    .toEqual(["normalTsunamiEmergency", "normalTsunamiEmergency"]);
});

// P3-NL-T02（P4-NMK-AC05 (2)(5)）: 観測の知らせは採った報ごとに 1 回。同じ報の受け直しは作らず、中身が同じでも後の送信の報は作る。推定の区域だけの違いも中身の違い。
it("P3-NL-T02 acceptance / P4-NMK-AC05: an adopted observation report notifies once, a resent one does not, and a later one does", () => {
  const estimationOnly = (xml: string) => xml.replace(/<Station>[\s\S]*?<\/Station>/g, "");
  const first = decodeFixture("synthetic_VTSE52_fragmentA", "VTSE52", estimationOnly), at = clock(Date.parse(first.reportDateTimeRaw));
  const one = receive(emptyState(), first, at), next = (edit: (xml: string) => string) => {
    const step = receive(one.state, decodeFixture("synthetic_VTSE52_fragmentA", "VTSE52", (xml) => edit(estimationOnly(xml))), at);
    return [step.intents.length, step.state.observations[0].unconfirmed != null];
  };
  expect([one.intents.length, next((xml) => xml), next((xml) => xml.replace("<Name>岩手県</Name><Code>210</Code>", "<Name>宮城県</Name><Code>220</Code>")), next((xml) => sentLater(xml))])
    .toEqual([2, [0, false], [0, true], [2, false]]);
});


function replay(sequenceId: string, from: number, to: number): TsunamiUnitStep[] {
  const sequence = corpus.sequences.find((item) => item.sequenceId === sequenceId)!;
  const expectations = new Map(corpus.expectations.map((item) => [item.expectedId, item]));
  let state = emptyState();
  let saved: Readonly<{ payload: JsonValue; generation: number }> | null = null;
  const steps: TsunamiUnitStep[] = [];
  for (const step of sequence.steps.filter((item) => item.position >= from && item.position <= to)) {
    const expected = expectations.get(step.expectedRef)!;
    const label = step.expectedRef;
    if (step.action === "save") {
      saved = { payload: JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(state))) as JsonValue,
        generation: state.persistence.currentGeneration };
      steps.push({ ...run(state, { kind: "deadline", clock: clock(step.evaluatedAt) }), state });
      continue;
    }
    if (step.action === "restart") {
      const restored = saved == null ? null : tsunamiUnitCodec.decode(saved.payload);
      // owner と同じく、復元した世代を persistence に置いてから restore を入れる（restoreOwner）。
      const persistence = { kind: "saved" as const, currentGeneration: saved?.generation ?? 0, savedGeneration: saved?.generation ?? 0,
        savedCapturedAt: step.evaluatedAt, savedAckAt: null, dirtySince: null };
      const next = restored?.kind === "restored" ? run({ ...emptyState(), persistence }, { kind: "restore",
        persisted: tsunamiUnitCodec.encode(restored.state), clock: clock(step.evaluatedAt) }) : null;
      if (restored != null) expect(restored.kind, label).toBe("restored");
      if (next != null) expect(next.intents, label).toEqual([]);
      state = next?.state ?? emptyState();
      saved = null;
      steps.push(next ?? run(state, { kind: "deadline", clock: clock(step.evaluatedAt) }));
      continue;
    }
    const fixture = manifest.fixtures.find((item) => item.fixtureId === step.fixtureId)!;
    // owner と同じく、受信の前に到来した期限を回収する（reclaimDeadlineBeforeReceive）。
    state = run(state, { kind: "deadline", clock: clock(step.receivedAt!) }).state;
    const result = receive(state, decodeFixture(fixture.path, fixture.transport.headType!), clock(step.receivedAt!));
    steps.push(result);
    const decision = result.decisions[0];
    if (expected.decision != null) expect({ kind: decision.decision, ...("change" in decision ? { change: decision.change } : {}),
      ...(decision.decision === "unchanged" ? { reason: decision.reason } : {}) }, label).toEqual(expected.decision);
    const subject = expected.subjects[0];
    if (expected.decision != null && subject != null) {
      expect(decision.subject, label).toBe(subject.subject);
      const current = [...result.state.forecasts, ...result.state.observations].find((item) => item.subject === subject.subject)!;
      const source = decision.decision === "changed" ? current.source : null;
      if (source != null) expect({ reportDateTimeRaw: source.reportDateTimeRaw, infoTypeRaw: source.infoTypeRaw,
        ...(subject.revision.serialRaw == null ? {} : { serialRaw: source.serialRaw }) }, label).toEqual({
        reportDateTimeRaw: subject.revision.reportDateTimeRaw, infoTypeRaw: subject.revision.infoTypeRaw,
        ...(subject.revision.serialRaw == null ? {} : { serialRaw: subject.revision.serialRaw }) });
      const effective = current.effective === "active" ? { kind: "active" }
        : { kind: "inactive", cause: { kind: current.effective === "cancelled" ? "cancelled" : "released" } };
      if (expected.effective != null) expect(effective, label).toEqual(expected.effective);
    }
    if (expected.intents != null) expect(result.intents.length > 0, label).toBe(expected.intents);
    state = result.state;
  }
  return steps;
}

// P3-VM-AC05・AC06（修正波 3）: 予約込みの上界は受理と読み戻しで同じにし、前の上限の計り方で作られた前の版の保存は版で unknownSchema として
// 読み、名前を変えて残して保存を続ける（P4-CKU-AC01）。
// 無いと、前の上限まで 430 byte 未満の余裕しか無い正常な保存が invalid になり、A/B の両方がそうなら空から始まる。
it("P3-VM-AC05 regression: old-version slots read as unknownSchema, and the next save stays within 4 MiB", async () => {
  const first = receive(emptyState(), decodeFixture("32-39_11_02_250206_VTSE41", "VTSE41"), clock(1_299_822_540_001));
  const value = JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(first.state))) as { intents: Record<string, unknown>[];
    forecasts: (Record<string, unknown> & { areas: Record<string, unknown>[] })[] };
  // 終端記録は無くなった（P3-NL-AC05）ので予報の区域名で埋める。
  const withPad = (pad: number, schemaVersion: string = tsunamiUnitCodec.schemaVersion) => ({ ...value, schemaVersion, intents: [value.intents[0]],
    forecasts: [{ ...value.forecasts[0], areas: [{ ...value.forecasts[0].areas[0], name: `${String(value.forecasts[0].areas[0].name)}${"x".repeat(pad)}` },
      ...value.forecasts[0].areas.slice(1)] }, ...value.forecasts.slice(1)] }) as unknown as JsonValue;
  const growth = deliveryGrowth(value.intents[0] as unknown as TsunamiIntent);
  const size = (pad: number, reserve: number) => serializedEnvelope({ schemaVersion: tsunamiUnitCodec.schemaVersion, unit: "U-T", generation: 0,
    capturedAt: 0, payload: withPad(pad), sha256: "0".repeat(64) }).byteLength + 62 + reserve + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + growth;
  const directory = mkdtempSync(join(tmpdir(), "fleq-vm-old-"));
  try {
    // 旧い版は容量の検査の前に版で unknownSchema になるので、slot の大きさは問わない。
    for (const [side, generation] of [["A", 1], ["B", 2]] as const) writeFileSync(join(directory, `U-T-${side}.json`),
      serializedEnvelope(hashEnvelope({ schemaVersion: "p3-tsunami-unit-v1", unit: "U-T", generation, capturedAt: 1, payload: withPad(0, "p3-tsunami-unit-v1") })));
    const events: { reason: string; unit?: string; component: string }[] = [];
    const files = nodeCheckpointFileSystem();
    const coordinator = new CheckpointCoordinator(directory, { "U-T": tsunamiUnitCodec }, files, () => ({ wallTimeMs: 5_000, monotonicMs: 5 }),
      (event) => { events.push(event); });
    expect([coordinator.restoreUnit("U-T"), events.map((event) => event.reason)]).toEqual([
      { kind: "unavailable", reason: "unknownSchema" }, ["checkpointRestoreRejected"]]);
    // The next save: the largest state the unit admits now, with the longest input boundary.
    const limit = GENERATION;
    const decoded = tsunamiUnitCodec.decode(withPad(limit - size(0, INPUT_BOUNDARY_MAX_BYTES)));
    if (decoded.kind !== "restored") throw new Error("the reserved limit must restore");
    expect(tsunamiUnitCodec.decode(withPad(limit - size(0, INPUT_BOUNDARY_MAX_BYTES) + 1)).kind).toBe("invalid");
    const longest = -0.0000012345678901234567;
    const captured = coordinator.capture("U-T", decoded.state, 3, "k7", { inputIds: ["live-1"], retryReason: "notRetry" },
      { receivedAt: { wallTimeMs: longest, basis: "unverified" }, dmdataTime: longest, dmdataId: "~".repeat(128), oldestHole: "disconnected" });
    if (captured.request == null) throw new Error("the admitted state must be captured");
    expect(captured.request.encodedByteLength).toBeLessThanOrEqual(limit);
    const executed = await coordinator.executeCheckpoint(captured.request, "k7", ["live-1"], "notRetry");
    expect(executed.result.kind).toBe("acknowledged");
    expect(new CheckpointCoordinator(directory, { "U-T": tsunamiUnitCodec }, files, () => ({ wallTimeMs: 0, monotonicMs: 0 }), () => {})
      .restoreUnit("U-T")).toMatchObject({ kind: "restored", slot: "A", envelope: { generation: 3 } });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// P3-NL-AC08 (1)(4)・AC15 (4): started の pending は復元で外れ、failed・null の pending は欄ごと戻る。
it("P3-NL-T07 contractBoundary / AC08・AC15 (4): U-T restores failed and null pending with their fields and drops a started one", () => {
  const warning = decodeFixture("synthetic_VTSE41_e01_311warning", "VTSE41");
  const issued = receive(emptyState(), warning, clock(Date.parse(warning.reportDateTimeRaw)));
  expectRestoreStarted({ intents: [issued.intents[0], issued.intents[1]], make: (intents) => ({ ...issued.state, intents }),
    restore: (state, at) => run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(state), clock: at }),
    markOf: (state, subject) => state.forecasts.find((item) => item.subject === subject)?.notice });
});

// P3-C5-T06 acceptance / AC07（2026-10-29 作者の裁定「保存待ちの古い音を残さない」、P3-C5-REPLACEMENT の ruling）: 区分の最大が直前の記録より下がる報は、
// 緊急群の終端でない pending（lastAttempt が null・owner が予約に採った started・停止で failed にして復元したもの）も置き換える。区分の最大が変わらない報は両方残す。
it("P3-C5-T06 acceptance / AC07 (lowering replacement): a lower maximum class replaces the emergency pending; the same maximum keeps it", () => {
  const at = (second: number) => clock(4_070_908_800_000 + second * 1_000, second);
  const raw = (second: number) => new Date(4_070_908_800_000 + second * 1_000).toISOString().replace(".000Z", "Z");
  const send = (state: TsunamiUnitState, second: number, kinds: readonly (readonly [string, string])[]) =>
    receive(state, decodeXml(vtse41({ at: raw(second), areas: kinds.map(([code, kind]) => ({ code, kind, name: `区域${code}` })) }), "VTSE41"), at(second));
  const pending = (state: TsunamiUnitState) => state.intents.map((item) => `${item.channel}:${item.payload.level}`);
  const lower = [["311", "51"], ["312", "51"]] as const;
  const major = send(emptyState(), 0, [["311", "52"], ["312", "52"]]).state;
  expect(pending(major)).toEqual(["desktop:critical", "sound:critical"]);
  expect(pending(send(major, 30, [["311", "52"], ["312", "51"]]).state)).toEqual(["desktop:critical", "sound:critical", "desktop:normal", "sound:normal"]);
  expect(pending(send(major, 30, lower).state)).toEqual(["desktop:normal", "sound:normal"]);
  const tried = (lastAttempt: "started" | "failed") => ({ ...major, intents: major.intents.map((item) => ({ ...item, attempts: 1, lastAttempt })) });
  expect(pending(send(tried("started"), 30, lower).state)).toEqual(["desktop:normal", "sound:normal"]);
  const restored = run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(tried("failed")), clock: at(20) }).state;
  expect(restored.intents.map((item) => [item.payload.level, item.lastAttempt])).toEqual([["critical", "failed"], ["critical", "failed"]]);
  expect(pending(send(restored, 30, lower).state)).toEqual(["desktop:normal", "sound:normal"]);
});

// 受入条件 P4-RL-T01（表 §1.2 の U-T の行、P4-RL-AC02）: 表示から外れる差分の removal は消える所が付けた語。同じ EventID の観測は予報の原因と同じ語。
it("P4-RL-T01 acceptance / P4-RL-AC02: U-T removals are evicted, expired (also clock-pending), cancelled and ended", () => {
  const removals = (step: TsunamiUnitStep) => step.displayChanges.flatMap((change) => change.after == null ? [[change.subject, change.removal, change.dueWallMs ?? null]] : []);
  const at = clock(4_070_908_800_000), area = [{ code: "311", name: "千葉県内房", kind: "51" }];
  const seed = forecast(receive(emptyState(), decodeXml(vtse41({ at: "2099-01-01T09:00:00+09:00", areas: area }), "VTSE41"), at).state, "normal/VTSE41/20990101000011")!;
  const clone = (index: number, operation: "normal" | "training" = "normal"): TsunamiForecastSubject => {
    const eventId = String(20980101000000 + index), subject = `${operation}/VTSE41/${eventId}`;
    return { ...seed, eventId, subject, operation, source: { ...seed.source, subject, operation, reportDateTimeRaw: new Date(Date.parse("2098-01-01T00:00:00Z") + index * 1000).toISOString() } };
  };
  const full: TsunamiUnitState = { ...emptyState(), forecasts: [clone(0, "training"), ...Array.from({ length: 511 }, (_, index) => clone(index + 10))] };
  const pushed = receive(full, decodeXml(vtse41({ eventId: "20990101000003", at: "2099-01-01T09:00:00+09:00", areas: area }), "VTSE41"), at);
  const material = decodeFixture("61_11_01_250206_VTSE52", "VTSE52"), reported = Date.parse(material.reportDateTimeRaw);
  const observed = receive(emptyState(), material, clock(reported)).state, OBSERVED = observed.observations[0].subject;
  const warning = receive(emptyState(), decodeXml(vtse41({ eventId: EVENT, at: "2011-03-11T14:49:00+09:00", areas: [{ code: "210", name: "岩手県", kind: "52" }] }), "VTSE41"), clock(reported)).state;
  const watched = receive(warning, decodeFixture("61_11_01_250206_VTSE52", "VTSE52"), clock(reported)).state;
  const next = (infoType: "発表" | "取消", kind: string) => receive(watched, decodeXml(vtse41({ eventId: EVENT, at: "2011-03-11T15:00:00+09:00", infoType,
    areas: [{ code: "210", name: "岩手県", kind }] }), "VTSE41"), clock(reported + 600_000));
  expect([
    removals(pushed),
    removals(run(observed, { kind: "deadline", clock: clock(reported + 86_400_000) })),
    removals(run(observed, { kind: "deadline", clock: clock(reported + 86_400_000), basis: "unverified" })), // P4-RL-D-CLOCK-PENDING
    removals(next("取消", "52")),
    removals(next("発表", "50")),
  ]).toEqual([
    [[clone(0, "training").subject, "evicted", null]],
    [[OBSERVED, "expired", reported + 86_400_000]],
    [[OBSERVED, "expired", reported + 86_400_000]],
    [[OBSERVED, "cancelled", null], [SUBJECT, "cancelled", null]],
    [[OBSERVED, "ended", null], [SUBJECT, "ended", null]],
  ]);
});

// ---- P4-TSUNAMI-RECORD-001 ----
const inBody = (xml: string, change: (body: string) => string): string => { const at = xml.indexOf("<Body"); return xml.slice(0, at) + change(xml.slice(at)); };
// 発表と送信の時刻を分だけずらす（Control/DateTime と Head/ReportDateTime）。
const shifted = (xml: string, minutes: number): string => sentLater(xml, minutes * 60).replace(/<ReportDateTime>([^<]*)</, (_, raw: string) =>
  `<ReportDateTime>${new Date(Date.parse(raw) + minutes * 60_000 + 32_400_000).toISOString().slice(0, 19)}+09:00<`);
const taken = (state: TsunamiUnitState, xml: string, origin: "replay" | "recovery" = "replay") => {
  const material = decodeXml(xml, "VTSE41", undefined, origin);
  return receive(state, material, clock(Date.parse(material.reportDateTimeRaw) + 1));
};
// 保存して起動で読み戻した state（期限の処理の前）。
const reloaded = (state: TsunamiUnitState): TsunamiUnitState => {
  const decoded = tsunamiUnitCodec.decode(JSON.parse(JSON.stringify(tsunamiUnitCodec.encode(state))) as JsonValue);
  if (decoded.kind !== "restored") throw new Error(decoded.reason);
  return decoded.state;
};
const saved = ({ forecasts, observations, intents }: TsunamiUnitState) => ({ forecasts, observations, intents });
const majors = (step: TsunamiUnitStep) => [...step.state.forecasts[0].areas, ...step.state.forecasts[0].unkeyedAreas].filter((area) => ["52", "53"].includes(area.kindCode)).length;
const parts = (step: TsunamiUnitStep) => step.state.forecasts[0].unreadable?.parts.map((part) => [part.site, part.reason, part.scope]);

it("P4-TSR-T01 acceptance / P4-TSR-AC01・AC03: a report with one unnamed area keeps every warning, its sound and a mark", () => {
  const whole = fixtureXml("32-39_11_02_250206_VTSE41"), IWATE = "<Area><Name>岩手県</Name><Code>210</Code></Area>";
  const before = taken(emptyState(), shifted(inBody(whole, (body) => body.replaceAll("<Name>大津波警報：発表</Name><Code>53</Code>", "<Name>津波注意報</Name><Code>62</Code>")), -3)).state;
  const expected = taken(before, whole);
  expect(before.forecasts[0].areas.filter((area) => area.areaClass === "majorWarning")).toEqual([]);
  for (const [area, scope] of [["<Area><Code>210</Code></Area>", "210"], ["<Area><Name></Name><Code>210</Code></Area>", "210"], ["<Area></Area>", undefined]] as const) {
    const step = taken(before, inBody(whole, (body) => body.replace(IWATE, area)));
    expect([majors(step), step.intents.map((item) => item.payload.level), step.intents.map((item) => item.payload.title)], area)
      .toEqual([3, expected.intents.map(() => "critical"), expected.intents.map((item) => item.payload.title)]);
    expect([parts(step), step.diagnostics], area).toEqual([[["areaName", "requiredStructureMissing", scope]],
      [expect.objectContaining({ level: "WARN", reason: "requiredStructureMissing" })]]);
    if (scope != null) { // 番号の無い区域は、本文の並びで上がった区域の後ろになる（先頭の 3 つに入らない）
      expect(step.intents[0].payload.body, area).toContain("（読めず）");
      expect(step.state.forecasts[0].areas, area).toEqual(expected.state.forecasts[0].areas.map((item) => item.code === scope ? { ...item, name: "" } : item));
      expect(transitionsOf(step), area).toEqual(transitionsOf(expected));
    }
    expect(saved(reloaded(step.state)), area).toEqual(saved(step.state));
  }
  // 取り直しで見つけた引上げの通知と、段が下がった時の通知も同じ字（AC01 (5)）。
  const nameless = (xml: string) => inBody(xml, (body) => body.replace(IWATE, "<Area><Code>210</Code></Area>"));
  const adopted = (live: TsunamiUnitState, candidate: TsunamiUnitState, at: string) => recoveryNotices(live, candidate, "recovery", null, clock(Date.parse(at)), live);
  const recovered = (live: TsunamiUnitState, xml: string) => adopted(live, taken(live, xml, "recovery").state, "2011-03-11T14:49:45+09:00")
    .intents.filter((item) => item.payload.recovered === true).map((item) => [item.payload.level, item.payload.body.includes("（読めず）")]);
  expect(recovered(before, nameless(whole))).toEqual([["critical", true], ["critical", true]]);
  // 続報は 30 秒後（元の通知の音の期限 60 秒の内）。
  const lowered = inBody(shifted(nameless(whole), 0.5), (body) => body.replaceAll("<Name>大津波警報：発表</Name><Code>53</Code>", "<Name>津波警報</Name><Code>51</Code>"));
  expect(recovered(expected.state, lowered)).toEqual([["normal", true], ["normal", true]]);
  // AC03 (5)・AC06 (13): 取り直しの採用で足す通知の収め方の表。津波 A の引下げと別の津波 B の大津波警報を一緒に取り直す（引下げ「無」の行は live に待ちが無く、足すのは B だけ）。
  const other = shifted(whole, 0.5).replaceAll(/<EventID>[^<]*</g, "<EventID>20110311999999<");
  const both = taken(taken(expected.state, lowered, "recovery").state, other, "recovery").state, last = both.forecasts.length - 1, B = both.forecasts[last].subject;
  const decoded = (state: TsunamiUnitState) => tsunamiUnitCodec.decode(tsunamiUnitCodec.encode(state) as unknown as JsonValue).kind;
  const roomOf = (state: TsunamiUnitState) => GENERATION - (serializedEnvelope({ schemaVersion: tsunamiUnitCodec.schemaVersion, unit: "U-T", generation: 0, capturedAt: 0, payload: withoutArrivals(tsunamiUnitCodec.encode(state)), sha256: "0".repeat(64) }).byteLength
    + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + state.intents.reduce((sum, item) => sum + deliveryGrowth(item), 0));
  // 待ちの通知を持つ候補の、世代の余りを spare byte にする。字は通知の本文に出ない最後の区域に足す。
  const candidate = (intents: readonly TsunamiIntent[], spare: number): TsunamiUnitState => {
    const pad = "x".repeat(roomOf({ ...both, intents }) - spare);
    return { ...both, intents, forecasts: both.forecasts.map((item, at) => at !== last ? item
      : { ...item, areas: item.areas.map((area, index) => index === item.areas.length - 1 ? { ...area, name: area.name + pad } : area) }) };
  };
  const quiet: TsunamiUnitState = { ...expected.state, intents: [] };
  const told = (live: TsunamiUnitState, intents: readonly TsunamiIntent[], spare: number) => adopted(live, candidate(intents, spare), "2011-03-11T14:49:45+09:00");
  const waiting = Date.parse("2011-03-11T14:49:40+09:00"), WIDE = 100_000;
  const heavy = (count: number) => intentsOf("normal/VTSE41/20110311000001", count, "critical", waiting);
  const light = (count: number, length: number) => intentsOf("normal/tsunamiObservation:VTSE51/20110311000001", count, "info", waiting).map((item) => ({ ...item, payload: { ...item.payload, body: "x".repeat(length) } }));
  const exact = WIDE - roomOf(told(quiet, [], WIDE)); // B の通知・音・印の分
  const rows: readonly (readonly [string, TsunamiUnitState, readonly TsunamiIntent[], number, readonly unknown[]])[] = [
    // [列, live, 候補の待ち, 世代の余り, [B, A, 残る警報以上の待ち, 残る軽い待ち]]
    ["余りが有れば全部", expected.state, [], WIDE, [["desktop:critical", "sound:critical"], ["desktop:normal", "sound:normal"], 0, 0]],
    ["余り 0（1 巡目）", quiet, [], 0, [[], [], 0, 0]],
    ["余りが B の分だけ（2 巡目）", expected.state, [], exact, [["desktop:critical", "sound:critical"], [], 0, 0]],
    ["B の組に 1 byte 足りない", quiet, [], exact - 1, [["sound:critical"], [], 0, 0]],
    ["件数と世代が重なる（3 巡目）", quiet, [...heavy(126), ...light(1, 4_096)], 0, [["desktop:critical", "sound:critical"], [], 126, 0]],
    ["世代だけが詰まる。退くのは要る数だけ", quiet, [...heavy(9), ...light(2, 4_096)], 0, [["desktop:critical", "sound:critical"], [], 9, 1]],
    ["軽い待ちが退いても音だけ", quiet, light(1, 600), 0, [["sound:critical"], [], 0, 0]],
    ["待ちの byte が詰まる", quiet, light(1, 130_000), WIDE, [["desktop:critical", "sound:critical"], [], 0, 0]],
    ["警報以上の待ちは退かない（世代）", quiet, heavy(10), 0, [[], [], 10, 0]],
    ["警報以上の待ちは退かない（件数）", quiet, heavy(127), WIDE, [["sound:critical"], [], 127, 0]],
    ["入らない時は軽い待ちも残す", quiet, [...heavy(9), ...light(1, 1)], 0, [[], [], 9, 1]],
  ];
  expect(decoded(candidate([], -1))).toBe("invalid");
  for (const [name, live, intents, spare, wanted] of rows) {
    const state = told(live, intents, spare), of = (subject: string) => state.intents.filter((item) => item.subject === subject).map((item) => `${item.channel}:${item.payload.level}`);
    expect.soft([decoded(candidate(intents, spare)), decoded(state), [of(B), of(SUBJECT), of(heavy(1)[0].subject).length, of(light(1, 1)[0].subject).length]], name).toEqual(["restored", "restored", wanted]);
  }
});

it("P4-TSR-T02 acceptance / P4-TSR-AC02・AC03: an empty or absent kind code is read from the kind name, and no notice has an empty title", async () => {
  const whole = fixtureXml("32-39_11_02_250206_VTSE41");
  const first = taken(emptyState(), whole);
  const second = taken(first.state, shifted(inBody(whole, (body) => body.replaceAll("<Code>53</Code>", "<Code></Code>")), 5));
  const third = taken(second.state, shifted(whole, 10));
  expect([second, third].map((step) => step.intents.map((item) => [item.payload.title, item.payload.level])))
    .toEqual([[["大津波警報", "normal"], ["大津波警報", "normal"]], [["大津波警報", "normal"], ["大津波警報", "normal"]]]);
  expect(parts(second)).toEqual(["210", "220", "250"].map((code) => ["kindCode", "requiredStructureMissing", code]));

  const absent = taken(emptyState(), inBody(whole, (body) => body.replace("<Code>53</Code>", "")));
  expect([majors(absent), absent.intents.map((item) => item.payload.level), parts(absent)]).toEqual([3, ["critical", "critical"], [["kindCode", "requiredStructureMissing", "210"]]]);
  expect(saved(reloaded(absent.state))).toEqual(saved(absent.state));

  const release = fixtureXml("32-39_13_07_250206_VTSE41");
  const advisory = taken(emptyState(), shifted(inBody(release, (body) => body.replaceAll("<Name>津波注意報解除</Name>", "<Name>津波注意報</Name>").replaceAll("<Code>60</Code>", "<Code>62</Code>")), -30));
  const released = taken(advisory.state, inBody(release, (body) => body.replaceAll("<Code>60</Code>", "<Code></Code>")));
  expect([advisory, released].map((step) => [step.state.forecasts[0].effective, toTsunamiView(step.state).forecasts.length])).toEqual([["active", 1], ["released", 0]]);

  // 番号の無い区域は区分を保存しないので、読み戻しの後と画面へ送る値は番号から引き直す。
  const one = (...areas: readonly Area[]) => taken(emptyState(), vtse41({ at: "2099-01-01T09:00:00+09:00", areas }));
  const unkeyed = one({ name: "名前だけの区域", kind: "", kindName: "大津波警報" });
  const back = run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(unkeyed.state), clock: clock(4_070_908_800_002) });
  for (const step of [unkeyed, back]) {
    expect(toTsunamiView(step.state).subjects[0].severity).toBe("majorWarning");
    expect(projected(await wire({ tsunami: step.state }, step.displayChanges, null)).snapshot.current.tsunami.wire.forecasts[0].unkeyed).toMatchObject([{ k: "majorWarning" }]);
  }

  for (const step of [one({ code: "311", name: "千葉県内房", kind: "", kindName: "" }),
    one({ code: "310", name: "千葉県九十九里・外房", kind: "62" }, { code: "311", name: "千葉県内房", kind: "99", kindName: "" })]) {
    expect(step.intents.map((item) => item.payload.title)).toEqual(["（読めず）", "（読めず）"]);
    expect(saved(reloaded(step.state))).toEqual(saved(step.state));
  }
});

// 実不具合の再発防止 P4-NTS-T11（P4-NTS-AC10、配送 4 の総合レビューの P1-1）: 最初の大津波警報の通知と音が 1 度も出ないまま期限で消えた後は、同じ中身の続報が知らせる。
it("P4-NTS-T11 regression / P4-NTS-AC10: a same-content follow-up notifies after the first major warning never got out", () => {
  const report = (minute: number) => vtse41({ at: `2099-01-01T09:0${minute}:00+09:00`, areas: [{ code: "311", name: "千葉県内房", kind: "52" }] });
  const end = (state: TsunamiUnitState, minute: number, disposition: "pending" | "expired") => run(state, { kind: "intentUpdate", clock: clock(Date.parse(`2099-01-01T09:0${minute}:00+09:00`)),
    intentUpdate: state.intents.map((item) => ({ id: item.id, attempts: item.attempts + 1, nextAttemptAt: item.nextAttemptAt + 1_000, disposition, lastAttempt: "failed" as const,
      replayed: false, expiresAt: item.expiresAt, lossReason: disposition === "expired" ? "notificationExpired" as const : null })) }).state;
  const first = taken(emptyState(), report(0));
  expect(first.intents.map((item) => `${item.channel}:${item.payload.level}`)).toEqual(["desktop:critical", "sound:critical"]);
  const gone = end(end(first.state, 0, "pending"), 3, "expired");
  expect([gone.intents, gone.forecasts[0].effective]).toEqual([[], "active"]);
  expect(taken(gone, report(4)).intents.map((item) => `${item.channel}:${item.payload.level}`)).toEqual(["desktop:normal", "sound:normal"]);
});

// ---- P4-NOTICE-MARK-001（発注 1） ----
// 世代の余り（読み戻しと同じ数え方）。
const roomIn = (payload: JsonValue, intents: readonly TsunamiIntent[]) => GENERATION - (serializedEnvelope({ schemaVersion: tsunamiUnitCodec.schemaVersion, unit: "U-T", generation: 0, capturedAt: 0,
  payload: withoutArrivals(payload), sha256: "0".repeat(64) }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + intents.reduce((sum, item) => sum + deliveryGrowth(item), 0));

it("P4-NMK-T07 contractBoundary / P4-NMK-AC06 (1)(4): an old save filled to the limit reads back without the new mark, and the next save reads back too", () => {
  const xml = fixtureXml("32-39_11_02_250206_VTSE41"), first = taken(emptyState(), xml).state, state = taken(first, shifted(xml, 0.5).replaceAll(/<EventID>[^<]*</g, "<EventID>20110311999999<")).state;
  // 前の版の証拠を 1 件ずつ。余りは、可変の区域名で合わせる。
  const old = (spare: number) => { const saved = tsunamiUnitCodec.encode(state), of = (pad: string) => JSON.parse(JSON.stringify({ ...saved, forecasts: saved.forecasts.map((item, at) => ({ ...item,
    notice: { ...item.notice, evidence: at === 0 ? "possible" : "unknown" }, areas: at === 0 ? item.areas : [{ ...item.areas[0], name: item.areas[0].name + pad }, ...item.areas.slice(1)] })) })) as JsonValue;
  return of("x".repeat(roomIn(of(""), saved.intents) - spare)); };
  const started = (payload: JsonValue) => run(emptyState(), { kind: "restore", persisted: payload as unknown as ReturnType<typeof tsunamiUnitCodec.encode>, clock: clock(state.intents[0].createdAt + 1) }).state;
  expect(tsunamiUnitCodec.decode(old(-1 - "possible".length + "unknown".length)).kind).toBe("invalid");
  for (const [spare, marks] of [[0, 0], [26, 0], [27, 2]] as const) { // 印 2 件で 28 byte。possible を unknown と読んで 1 byte 空く
    const restored = started(old(spare));
    expect([spare, restored.forecasts.map((item) => item.notice?.evidence), restored.intents.length, restored.forecasts.filter((item) => item.notice?.untold === true).length])
      .toEqual([spare, ["unknown", "unknown"], 4, marks]);
    expect([spare, saved(reloaded(restored))]).toEqual([spare, saved(restored)]);
  }
});

it("P4-NMK-T07 contractBoundary / P4-NMK-AC06 (4): the notice of an untold warning is added only while the save still reads back; otherwise the mark stays", () => {
  const first = taken(emptyState(), fixtureXml("32-39_11_02_250206_VTSE41")).state, at = first.intents[0].createdAt + 200_000;
  const started = run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(first), clock: clock(at) }).state;
  const filled = (spare: number): TsunamiUnitState => { const pad = "x".repeat(roomIn(tsunamiUnitCodec.encode(started) as unknown as JsonValue, []) - spare);
    return { ...started, forecasts: started.forecasts.map((item) => ({ ...item, areas: item.areas.map((area, index) => index === item.areas.length - 1 ? { ...area, name: area.name + pad } : area) })) }; };
  const adopted = (state: TsunamiUnitState) => recoveryNotices(state, state, "recovery", null, clock(at), state);
  const need = 100_000 - roomIn(tsunamiUnitCodec.encode(adopted(filled(100_000))) as unknown as JsonValue, adopted(filled(100_000)).intents);
  for (const [spare, wanted] of [[need, ["desktop:critical", "sound:critical", undefined]], [need - 1, ["sound:critical", undefined]], [0, [true]]] as const) { // 組が入らなければ音だけ（P4-TSR-AC03 (5)）。音が入れば知らせた物とする
    const next = adopted(filled(spare));
    expect([spare, [...next.intents.map((item) => `${item.channel}:${item.payload.level}`), next.forecasts[0].notice?.untold]]).toEqual([spare, [...wanted]]);
    expect([spare, saved(reloaded(next))]).toEqual([spare, saved(next)]);
    const late = run(next, { kind: "deadline", clock: clock(at + 60_000) }).state; // 音だけ期限切れ
    expect([spare, saved(reloaded(late))]).toEqual([spare, saved(late)]);
  }
});

it("P4-NMK-T05 acceptance / P4-NMK-AC04 (5): with room for one pair only, the newly raised warning keeps it and the heavier untold one stays untold", () => {
  const report = (eventId: string, minute: number, kind: string) => vtse41({ eventId, at: `2099-01-01T09:0${minute}:00+09:00`, areas: [{ code: "311", name: "千葉県内房", kind }] });
  const first = taken(emptyState(), report("20990101000001", 0, "52")).state, at = first.intents[0].createdAt + 200_000;
  const started = run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(first), clock: clock(at) }).state;
  // 外せない（警報以上の）待ちが 126 件。
  const waiting = Array.from({ length: 126 }, (_, index): TsunamiIntent => ({ ...first.intents[0], id: `wait-${index}`, subject: `normal/wait-${index}`, createdAt: at, expiresAt: at + 180_000, nextAttemptAt: at }));
  const live = { ...started, intents: waiting }, candidate = taken(live, report("20990101000002", 2, "62"), "recovery").state;
  const next = recoveryNotices(live, candidate, "recovery", null, clock(at), live);
  expect([next.intents.length, next.intents.slice(126).map((item) => `${item.channel}:${item.payload.level}`), next.forecasts.map((item) => item.notice?.untold)]).toEqual([128, ["desktop:info", "sound:info"], [true, undefined]]);
  // 待ちが軽い物でも外さない（P4-NMK-AC04 (3)）。
  const light = { ...started, intents: waiting.map((item): TsunamiIntent => ({ ...item, payload: { ...item.payload, level: "info" }, priorityGroup: "other", createdAt: at - 1_000, expiresAt: at + 179_000 })) };
  const yielded = recoveryNotices(light, taken(light, report("20990101000002", 2, "62"), "recovery").state, "recovery", null, clock(at), light);
  expect([yielded.intents.slice(0, 126), yielded.intents.slice(126).map((item) => `${item.channel}:${item.payload.level}`), yielded.forecasts.map((item) => item.notice?.untold)])
    .toEqual([light.intents, ["desktop:info", "sound:info"], [true, undefined]]);
});

// P4-NMK-T05（P4-NMK-AC04 (3)(5)、2 巡目の指摘）: 待ちの byte の際。区域名を延ばして、まとめた組（区域の全部）の大きさを上限の前後に動かす。
it("P4-NMK-T05 contractBoundary / P4-NMK-AC04 (3)(5): the wide notice of an untold forecast never costs another forecast its lowered notice, and its short form is no lighter than normal", () => {
  const A = "20990101000001", B = "20990101000002", names = (length: number) => ["311", "313"].map((code) => ({ code, name: "海".repeat(length) }));
  const report = (eventId: string, at: string, areas: readonly Omit<Area, "kind">[], kind: string) => vtse41({ eventId, at: `2099-01-01T09:${at}+09:00`, areas: areas.map((item) => ({ ...item, kind })) });
  const wider = { code: "312", name: "短い名前" }, other = [{ code: "314", name: "ほかの区域" }];
  const adopt = (length: number, two: boolean) => {
    const first = taken(emptyState(), report(A, "00:00", names(1), "52")).state, before = two ? taken(first, report(B, "00:05", other, "52")).state : first, at = Date.parse("2099-01-01T09:00:25+09:00");
    const live = run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(before), clock: clock(at) }).state;
    const one = receive(live, decodeXml(report(A, "00:20", [...names(length), wider], "62"), "VTSE41", undefined, "recovery"), clock(at)).state;
    const candidate = two ? receive(one, decodeXml(report(B, "00:21", other, "62"), "VTSE41", undefined, "recovery"), clock(at)).state : one;
    const next = recoveryNotices(live, candidate, "recovery", null, clock(at), live);
    expect(saved(reloaded(next))).toEqual(saved(next));
    const said = (eventId: string) => next.intents.filter((item) => item.subject.endsWith(eventId)).map((item) => `${item.channel}:${item.payload.level}${item.payload.body.includes("海") ? " all" : ""}`);
    return JSON.stringify([said(A), said(B), forecast(next, `normal/VTSE41/${A}`)?.notice?.untold === true]);
  };
  const pair = ["desktop:normal", "sound:normal"], wide = pair.map((item) => `${item} all`);
  // 名前 1 字で 12 byte。まとめた組と、もう 1 つの予報の組は、両方入るか、まとめずに両方知らせるか。
  expect([...new Set(Array.from({ length: 21 }, (_, index) => adopt(10_400 + index * 25, true)))]).toEqual([JSON.stringify([wide, pair, false]), JSON.stringify([pair, pair, true])]);
  expect(adopt(11_000, false)).toBe(JSON.stringify([pair, [], true]));
  // まとめた組が入らなくても、もう 1 つの予報の解除は知らせる（3 巡目の指摘）。
  const areas = (length: number, first: string, rest: string) => [["311", "短い名前", first], ["312", "海".repeat(length), rest], ["313", "海".repeat(length), rest]].map(([code, name, kind]) => ({ code, name, kind }));
  const both = [vtse41({ eventId: A, at: "2099-01-01T09:00:00+09:00", areas: areas(1, "52", "52") }), report(B, "00:05", other, "51")], start = Date.parse("2099-01-01T09:00:25+09:00");
  const live = run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(both.reduce((state, xml) => taken(state, xml).state, emptyState())), clock: clock(start) }).state;
  const candidate = [vtse41({ eventId: A, at: "2099-01-01T09:00:20+09:00", areas: areas(11_000, "51", "62") }), report(B, "00:21", other, "50")]
    .reduce((state, xml) => receive(state, decodeXml(xml, "VTSE41", undefined, "recovery"), clock(start)).state, live);
  const next = recoveryNotices(live, candidate, "recovery", null, clock(start), live);
  expect(next.intents.filter((item) => item.subject.endsWith(B)).map((item) => `${item.channel}:${item.payload.level}`)).toEqual(["desktop:info", "sound:info"]);
});

it("P4-NMK-T07 contractBoundary / P4-NMK-AC06 (3): the untold mark is only true, and only on a forecast", () => {
  const state = receive(taken(emptyState(), fixtureXml("32-39_11_02_250206_VTSE41")).state, decodeFixture("synthetic_VTSE51_fragmentA", "VTSE51"), clock(1_299_823_320_000)).state;
  const kind = (untold: unknown, key: "forecasts" | "observations") => { const value = tsunamiUnitCodec.encode(state);
    return tsunamiUnitCodec.decode(JSON.parse(JSON.stringify({ ...value, [key]: value[key].map((item) => ({ ...item, notice: { ...item.notice, untold } })) })) as JsonValue).kind; };
  expect([kind(true, "forecasts"), kind(false, "forecasts"), kind("true", "forecasts"), kind(null, "forecasts"), kind(true, "observations")]).toEqual(["restored", "invalid", "invalid", "invalid", "invalid"]);
});

// ---- P4-NOTICE-TEXT-SOUND-001 の P4-NTS-AC10（P4-NMK-AC04 (10)） ----
const pairs = (step: TsunamiUnitStep) => step.intents.map((item) => `${item.channel}:${item.payload.level}`);
const outcome = (state: TsunamiUnitState, change: Partial<TsunamiIntent> & Readonly<{ gated?: true }>, match: (item: TsunamiIntent) => boolean = () => true) => run(state, { kind: "intentUpdate", clock: clock(state.intents[0].createdAt),
  intentUpdate: state.intents.filter(match).map((item) => ({ ...item, attempts: 1, lossReason: null, ...change })) }).state;
const lapsed = (state: TsunamiUnitState) => run(state, { kind: "deadline", clock: clock(state.intents[0].createdAt + 180_000) }).state;

it("P4-NTS-T07 regression / P4-NTS-AC10: once its notice was delivered, a repeat of the same areas and classes makes none; a lower or higher class does", () => {
  const major = fixtureXml("32-39_11_09_250206_VTSE41"), first = outcome(taken(emptyState(), major).state, { disposition: "delivered" });
  const repeat = taken(first, shifted(major, 4));
  expect([changed(repeat).decision, repeat.intents, repeat.state.forecasts[0].source.reportDateTimeRaw]).toEqual(["changed", [], "2011-03-11T15:04:00+09:00"]);
  // 到達の字を持つ津波情報を間に挟んでも、同じ中身の続報は作らない。
  const informed = receive(first, decodeFixture("32-39_11_10_250206_VTSE51", "VTSE51"), clock(Date.parse("2011-03-11T15:02:00+09:00"))).state;
  expect([informed.forecasts[0].arrivals != null, taken(informed, shifted(major, 4)).intents]).toEqual([true, []]);
  const area = (kind: string) => vtse41({ at: "2099-01-01T09:00:00+09:00", areas: [{ code: "311", name: "千葉県内房", kind }] });
  const warned = outcome(taken(emptyState(), area("51")).state, { disposition: "delivered" });
  expect([area("62"), area("52"), area("51").replace("<InfoType>発表", "<InfoType>訂正")].map((xml) => pairs(taken(warned, shifted(xml, 4)))))
    .toEqual([["desktop:normal", "sound:normal"], ["desktop:critical", "sound:critical"], ["desktop:normal", "sound:normal"]]);
});

it("P4-NTS-T07 regression / P4-NTS-AC10・P4-NMK-AC04 (10): a repeat is told while the newest notice of the series was not delivered, or is not known to be", () => {
  const major = fixtureXml("32-39_11_02_250206_VTSE41"), first = taken(emptyState(), major).state, NORMAL = ["desktop:normal", "sound:normal"];
  const repeat = (state: TsunamiUnitState, minutes = 4) => taken(state, shifted(major, minutes));
  // 通知と音がどちらも起動に失敗し続けて、期限で待ちから消える。
  const failed = lapsed(outcome(outcome(first, { lastAttempt: "started" }), { lastAttempt: "failed" }));
  expect([failed.intents, pairs(repeat(failed))]).toEqual([[], NORMAL]);
  // 片方だけ届いた・前の版だけ届いて引上げの知らせが届かなかった・待ちがまだ在る。
  const half = lapsed(outcome(first, { disposition: "delivered" }, (item) => item.channel === "desktop"));
  const advisory = major.replaceAll("<Code>53</Code>", "<Code>62</Code>").replaceAll("<Name>大津波警報：発表</Name>", "<Name>津波注意報</Name>");
  const raised = lapsed(taken(outcome(taken(emptyState(), shifted(advisory, -3)).state, { disposition: "delivered" }), major).state);
  expect([half, raised, first].map((state) => pairs(repeat(state)))).toEqual([NORMAL, NORMAL, NORMAL]);
  // 起動の後は分からないので 1 回知らせ、それが届けば止める。
  const told = outcome(first, { disposition: "delivered" }), again = repeat(run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(told), clock: clock(first.intents[0].createdAt + 1) }).state);
  expect([pairs(again), pairs(repeat(outcome(again.state, { disposition: "delivered" }), 8))]).toEqual([NORMAL, []]);
  // 取り直しで採った、知らせを作らない新しい中身の後も知らせる。
  const lowered = taken(told, shifted(advisory, 2), "recovery").state;
  expect(pairs(taken(lowered, shifted(advisory, 4)))).toEqual(NORMAL);
});

// ---- 台帳 239・240 ----
it("ledger 239 regression: a report of the version whose warning still waits, after its record was evicted, does not add the same notice id", () => {
  const at = "2099-01-01T09:00:00+09:00", of = (kind: string) => vtse41({ at, areas: [{ code: "311", name: "千葉県内房", kind }] });
  const waiting = { ...taken(emptyState(), of("51")).state, forecasts: [] };
  const again = taken(waiting, of("62"));
  expect([again.state.intents.map((item) => item.id), saved(reloaded(again.state))]).toEqual([waiting.intents.map((item) => item.id), saved(again.state)]);
});

it("ledger 240 regression: a forecast cancel sent again with a later sent time keeps the waiting cancel, and is not told twice", () => {
  const cancel = fixtureXml("synthetic_VTSE41_cancel"), told = outcome(taken(emptyState(), fixtureXml("32-39_11_02_250206_VTSE41")).state, { disposition: "delivered" });
  const waiting = taken(told, cancel).state;
  expect([waiting, outcome(waiting, { disposition: "delivered" })].map((state) => { const again = taken(state, sentLater(cancel, 10));
    return [changed(again).decision, again.intents, again.state.intents.map((item) => item.payload.body)]; }))
    .toEqual([["changed", [], waiting.intents.map((item) => item.payload.body)], ["changed", [], []]]);
});

// 実不具合の再発防止 P4-NMK-T01（P4-NMK-AC01 (9)、総合レビューの P2-1）: 外へ出なかった取消の知らせは、送り直しで知らせる。
it("P4-NMK-T01 regression / P4-NMK-AC01 (9): a forecast cancel sent again is told when its first notice was gated or never joined the waiting list", () => {
  const cancel = fixtureXml("synthetic_VTSE41_cancel"), told = outcome(taken(emptyState(), fixtureXml("32-39_11_02_250206_VTSE41")).state, { disposition: "delivered" });
  const waiting = taken(told, cancel).state, gated = { disposition: "delivered", gated: true } as const, ONCE = ["desktop:cancel", "sound:cancel"];
  // 取り直しで採った取消が、待ちが一杯で入らない。
  const full = { ...told, intents: Array.from({ length: 128 }, (_, index): TsunamiIntent => ({ ...waiting.intents[0], id: `wait-${index}`, subject: `normal/wait-${index}` })) }, at = clock(waiting.intents[0].createdAt);
  const refused = recoveryNotices(full, taken(full, cancel, "recovery").state, "recovery", null, at, full);
  expect(refused.intents).toEqual(full.intents);
  for (const [name, state] of [["mute", outcome(waiting, gated)], ["sound off", outcome(outcome(waiting, gated, (item) => item.channel === "sound"), { disposition: "delivered" })], ["no room", { ...refused, intents: [] }]] as const) {
    const again = taken(state, sentLater(cancel, 10));
    expect([name, pairs(again)]).toEqual([name, ONCE]);
    expect([name, pairs(taken(outcome(again.state, { disposition: "delivered" }), sentLater(cancel, 20)))]).toEqual([name, []]);
  }
  // 起動の後、音だけが期限で消えて通知が待つ時も知らせる。本文に、取消そのものの時刻を「取り消した発表」と書かない。
  const later = clock(waiting.intents[0].createdAt + 61_000);
  const half = (state: TsunamiUnitState) => run(run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(state), clock: later }).state, { kind: "deadline", clock: later }).state;
  const restarted = half(waiting), again = taken(restarted, sentLater(cancel, 10));
  expect([restarted.intents.map((item) => item.channel), pairs(again), again.state.intents.length, bodyOf(again)]).toEqual([["desktop"], ONCE, 2, "大津波警報・津波警報・津波注意報・津波予報を取り消しました"]);
  // 起動の後、通知と音が揃って待つ時も知らせる（前の回の待ちは、時計を確かめられないと鳴らずに消える。総合レビュー 3 回目の P2）。
  const soon = clock(waiting.intents[0].createdAt + 10_000), both = run(emptyState(), { kind: "restore", persisted: tsunamiUnitCodec.encode(waiting), clock: soon }).state;
  expect([both.intents.length, pairs(taken(both, sentLater(cancel, 10)))]).toEqual([2, ONCE]);
  // 警報の通知が 1 度も試されていなければ作らないが、待っている取消の通知は外さない。
  const unheard = half(taken(taken(emptyState(), fixtureXml("32-39_11_02_250206_VTSE41")).state, cancel).state), kept = taken(unheard, sentLater(cancel, 10));
  expect([unheard.intents.length, pairs(kept), kept.state.intents]).toEqual([1, [], unheard.intents]);
});

// ---- P4-NOTICE-TEXT-002（発注 1） ----
const bodyOf = (step: TsunamiUnitStep) => step.intents.find((item) => item.channel === "desktop")?.payload.body;
const EVACUATE = "ただちに避難してください。";

it("P4-NTX-T01 acceptance / P4-NTX-AC02・AC01: a warning notice counts the areas by class, names the raised and lowered ones, and puts the evacuation line next to the heaviest class", () => {
  const E1111 = fixtureXml("32-39_11_11_250206_VTSE41"), E1109 = fixtureXml("32-39_11_09_250206_VTSE41");
  const HEAD = "東日本大震災クラスの津波が来襲します。\n沖合で高い津波を観測したため大津波警報・津波警報を切り替えました。\n津波到達予想時刻・予想される津波の高さに関する情報を更新しました。";
  const MAJOR = "大津波警報 6地域（新たに 茨城県、千葉県九十九里・外房）";
  const REST = "津波警報 7地域（新たに 北海道太平洋沿岸東部、北海道太平洋沿岸西部、青森県日本海沿岸 ほか 2 地域）・津波注意報 23地域";
  const whole = [MAJOR, EVACUATE, REST, HEAD].join(" / ");
  const last = (code: string, kind: string, xml = E1111) => inBody(xml, (body) => { // 1 つの区域の前の区分（LastKind）だけを替える
    const at = body.indexOf(`<Code>${code}</Code></Area>`);
    return body.slice(0, at) + body.slice(at).replace(/<LastKind>.*?<\/LastKind>/s, kind);
  });
  const headline = (text: string) => E1111.replace(/(<Headline>\s*<Text>)[^<]*/, (_, tag: string) => tag + text);
  const allNew = ["201", "210", "220", "250"].reduce((xml, code) => last(code, "<LastKind><Name>津波警報</Name><Code>51</Code></LastKind>", xml), E1111);
  // 前の区分を今の区分にそろえてから、岩手県だけを大津波警報から津波警報に下げる（上がった区域が無い）。
  const oneDown = inBody(E1111, (body) => body.replaceAll(/<Kind>(.*?)<\/Kind>(\s*)<LastKind>.*?<\/LastKind>/gs, "<Kind>$1</Kind>$2<LastKind>$1</LastKind>")
    .replace(/(<Name>岩手県<\/Name>.*?)<Kind>.*?<\/Kind>/s, "$1<Kind><Name>津波警報</Name><Code>51</Code></Kind>"));
  const released = ((at) => fixtureXml("synthetic_VTSE41_e01_released").replace("大津波警報・津波警報を解除しました。", "警報を切り替えました。").replaceAll(/<Kind>(.*?)<\/Kind>/gs, (kind) => (at += 1) === 1
    ? `${kind}<LastKind><Name>津波警報</Name><Code>51</Code></LastKind>` : "<Kind><Name>新しい区分</Name><Code>99</Code></Kind><LastKind><Name>津波なし</Name><Code>00</Code></LastKind>"))(0);
  const lessOne = whole.replace("茨城県、", "");
  const rows: readonly (readonly [string, string, string])[] = [
    ["11_11 を 1 通だけ", E1111, whole],
    ["11_02（最初の報）", fixtureXml("32-39_11_02_250206_VTSE41"), `大津波警報 3地域 岩手県、宮城県、福島県 / ${EVACUATE} / 津波警報 5地域・津波注意報 15地域 / 東日本大震災クラスの津波が来襲します。\n大津波警報・津波警報を発表しました。`],
    ["11_09（動きの無い続報）", E1109, `大津波警報 4地域 青森県太平洋沿岸、岩手県、宮城県 ほか 1 地域 / ${EVACUATE} / 津波警報 4地域・津波注意報 15地域 / 津波到達予想時刻・予想される津波の高さに関する情報を更新しました。`],
    ["大津波警報の全部が上がった", allNew, whole.replace(MAJOR, "大津波警報 6地域 青森県太平洋沿岸、岩手県、宮城県 ほか 3 地域")],
    ["1 区域だけ下がった", oneDown, `大津波警報 5地域 / ${EVACUATE} / 津波警報 8地域・津波注意報 23地域 / 大津波警報から津波警報に引き下げ 岩手県 / ${HEAD}`],
    // 前の区分が無い区域は新しく出たかもしれないので、下がった区域がある報でも名前を省かない。
    ["1 区域だけ下がり、最も重い組に前の区分の無い区域がある", last("220", "", oneDown), `大津波警報 5地域 青森県太平洋沿岸、宮城県、福島県 ほか 2 地域 / ${EVACUATE} / 津波警報 8地域・津波注意報 23地域 / 大津波警報から津波警報に引き下げ 岩手県 / ${HEAD}`],
    ["1 区域だけ解除され、今の区分が表に無い番号の区域だけが残る", released, `新しい区分 1地域 東京湾内湾 / 津波警報を解除 千葉県内房 / 警報を切り替えました。`],
    ["前の区分の無い津波なし", released.replaceAll(/<LastKind>.*?<\/LastKind>/gs, "").replaceAll(/<Kind><Name>[^<]*<\/Name><Code>\d+</g, "<Kind><Name>津波なし</Name><Code>00<"), "津波なし 千葉県内房、東京湾内湾 / 警報を切り替えました。"],
    ["前の区分の無い津波なしと津波予報", fixtureXml("synthetic_VTSE41_e01_released").replace("<Kind><Name>警報解除</Name><Code>50<", "<Kind><Name>津波なし</Name><Code>00<").replace("<Kind><Name>警報解除</Name><Code>50<", "<Kind><Name>津波予報（若干の海面変動）</Name><Code>71<"),
      "津波予報（若干の海面変動） 1地域 東京湾内湾 / 津波なし 千葉県内房 / 大津波警報・津波警報を解除しました。"],
    // 前の区分を決められない区域は、報を断らず数にだけ入る。
    ["前の区分が無い", last("300", ""), lessOne],
    ["前の区分を読めない", last("300", "<LastKind><Name><b/></Name><Code><b/></Code></LastKind>"), lessOne],
    ["前の区分が表に無い番号", last("300", "<LastKind><Name>新しい区分</Name><Code>99</Code></LastKind>"), lessOne],
    ["種別の名前が空", inBody(E1111, (body) => body.replaceAll(/<(Kind|LastKind)><Name>[^<]*</g, "<$1><Name><")), whole],
    ["区域の名前が空", inBody(E1111, (body) => body.replace("<Area><Name>茨城県<", "<Area><Name><")), whole.replace("茨城県", "（読めず）")],
    ["種別が番号 99 で名前も空", inBody(E1111, (body) => body.replace("<Kind><Name>津波警報</Name><Code>51<", "<Kind><Name></Name><Code>99<")), whole.replace(REST,
      "津波警報 6地域（新たに 北海道太平洋沿岸西部、青森県日本海沿岸、千葉県内房 ほか 1 地域）・（読めず） 1地域・津波注意報 23地域")],
    ["津波警報が最も重い", inBody(E1111, (body) => body.replaceAll(/<(Kind|LastKind)><Name>大津波警報[^<]*<\/Name><Code>5[23]</g, "<$1><Name>津波警報</Name><Code>51<")),
      `津波警報 13地域（新たに 北海道太平洋沿岸東部、北海道太平洋沿岸西部、青森県日本海沿岸 ほか 2 地域） / ${EVACUATE} / 津波注意報 23地域 / ${HEAD}`],
    // 避難の文は、同じ 1 文がある時だけ動かす。
    ["避難の文だけの見出し文", headline(EVACUATE), [MAJOR, EVACUATE, REST].join(" / ")],
    ["避難の文が途中", headline(`一文目。\n${EVACUATE}\n三文目。`), [MAJOR, EVACUATE, REST, "一文目。\n三文目。"].join(" / ")],
    ["似た別の文", headline(`沿岸部の方は${EVACUATE}`), [MAJOR, REST, `沿岸部の方は${EVACUATE}`].join(" / ")],
  ];
  for (const [name, xml, wanted] of rows) expect.soft(bodyOf(taken(emptyState(), xml)), name).toBe(wanted);
  // 解除の報は、前の報を受けていなくても解除の区域を書く。
  expect(bodyOf(taken(emptyState(), fixtureXml("32-39_13_07_250206_VTSE41"))))
    .toBe("訓練の電文です。通常運用の警報ではありません。\n津波注意報を解除 千葉県内房、東京湾内湾、伊豆諸島 ほか 2 地域 / ＊＊＊これは訓練です＊＊＊\n津波注意報を解除しました。");
  // 前の区分が無くても、電文が解除と書く区域は消えない。一部だけの解除でも同じ。
  const noLast = (xml: string) => inBody(xml, (body) => body.replaceAll(/<LastKind>.*?<\/LastKind>/gs, ""));
  expect(bodyOf(taken(emptyState(), fixtureXml("synthetic_VTSE41_e01_released")))).toBe("警報解除 千葉県内房、東京湾内湾 / 大津波警報・津波警報を解除しました。");
  expect(bodyOf(taken(emptyState(), noLast(inBody(E1109, (body) => body.replace(/(<Name>岩手県<\/Name>.*?)<Kind>.*?<\/Kind>/s, "$1<Kind><Name>警報解除</Name><Code>50</Code></Kind>"))))))
    .toBe(`大津波警報 3地域 青森県太平洋沿岸、宮城県、福島県 / ${EVACUATE} / 津波警報 4地域・津波注意報 15地域 / 警報解除 岩手県 / 津波到達予想時刻・予想される津波の高さに関する情報を更新しました。`);

  // 前の区分は記録に残らない。同じ報の受け直しは知らせず、印も付かない。
  const before = taken(emptyState(), E1109).state, first = taken(before, E1111);
  const plain = taken(before, inBody(E1111, (body) => body.replaceAll(/<LastKind>.*?<\/LastKind>/gs, "")));
  const record = (state: TsunamiUnitState) => state.forecasts.map((item) => ({ ...item, source: { ...item.source, inputId: "" } }));
  expect([bodyOf(first), record(first.state)]).toEqual([whole, record(plain.state)]);
  const again = taken(first.state, E1111);
  expect([again.intents, again.state.forecasts]).toEqual([[], first.state.forecasts]);
});

it("P4-NTX-T02 acceptance / P4-NTX-AC02 (8): the two recovery notices split by class and never say newly raised or lowered", () => {
  const live = taken(emptyState(), fixtureXml("32-39_11_09_250206_VTSE41")).state, E1111 = fixtureXml("32-39_11_11_250206_VTSE41");
  const recovered = (state: TsunamiUnitState, xml: string, at: string) => recoveryNotices(state, taken(state, xml, "recovery").state, "recovery", null, clock(Date.parse(at)), state)
    .intents.filter((item) => item.payload.recovered === true && item.channel === "desktop").map((item) => item.payload.body);
  expect(recovered(live, E1111, "2011-03-11T15:12:30+09:00")).toEqual(["大津波警報 茨城県、千葉県九十九里・外房 / 津波警報 北海道太平洋沿岸東部、北海道太平洋沿岸西部、青森県日本海沿岸 ほか 2 地域"
    + " / 津波注意報 北海道日本海沿岸南部、陸奥湾、東京湾内湾 ほか 10 地域"]);
  // 引下げは、期限の内の待ちが取り直しで外れた時だけ出る（続報は 30 秒後）。
  const lowered = inBody(shifted(E1111, 0.5), (body) => body.replaceAll(/<Kind><Name>大津波警報[^<]*<\/Name><Code>5[23]</g, "<Kind><Name>津波警報</Name><Code>51<"));
  expect(recovered(taken(live, E1111).state, lowered, "2011-03-11T15:12:45+09:00")).toEqual(["津波警報 13地域 青森県太平洋沿岸、岩手県、宮城県 ほか 10 地域 / 津波注意報 23地域"]);
});

it("P4-NTX-T03 acceptance / P4-NTX-AC03: an observation notice gives the highest height and whether some points are still observing", () => {
  const observed = (file: string, headType: "VTSE51" | "VTSE52", change?: (xml: string) => string) => {
    const material = decodeFixture(file, headType, change), headline = /<Headline>\s*<Text>([^<]*)</.exec(fixtureXml(file))?.[1] ?? "";
    const body = bodyOf(receive(emptyState(), material, clock(Date.parse(material.reportDateTimeRaw) + 1))) ?? "";
    return headline === "" ? body : body.replace(` / ${headline}`, " / 見出し文");
  };
  expect(observed("32-39_11_10_250206_VTSE51", "VTSE51")).toBe("観測の最大 釜石 3.2m / 観測中の所あり / 見出し文");
  expect(observed("38-39_02_03_250206_VTSE51", "VTSE51")).toBe("観測の最大 中之島 0.3m / 見出し文");
  expect(observed("61_11_01_250206_VTSE52", "VTSE52")).toBe("観測中 岩手釜石沖、岩手宮古沖、岩手沖９０ｋｍＡ");
  expect(observed("61_11_02_250206_VTSE52", "VTSE52")).toBe("観測の最大 青森八戸沖 1.0m / 観測中の所あり / 見出し文");
  // 「以上」の付く高さは、その数で比べる。
  expect(observed("61_11_02_250206_VTSE52", "VTSE52", (xml) => xml.replace('description="０．５ｍ">0.5<', 'description="１．２ｍ以上">1.2<')))
    .toBe("観測の最大 岩手沖９０ｋｍＡ 1.2m以上 / 観測中の所あり / 見出し文");
});
