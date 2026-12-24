import { Buffer } from "node:buffer";
import { expectRestoreStarted } from "../notice-ledger/notice-fixture";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { DecodedMaterial, Operation } from "../../contracts/p1-parser-boundary.types";
import type { NotificationIntent } from "../../contracts/p2-shared-runtime.types";
import type { NotificationAttempt } from "../../contracts/p2-notification-delivery.types";
import type { WeatherCurrentSnapshot, WeatherCurrentUnitState } from "../../contracts/p2-weather-current-unit.types";
import manifest from "../../tools/corpus/manifest.json";
import type { CheckpointFileSystem, WritableCheckpoint } from "../../src/checkpoint/checkpoint";
import { INPUT_BOUNDARY_MAX_BYTES, LOSS_TALLY_MAX_BYTES, hashEnvelope, serializedEnvelope, UNREADABLE_CARDS_MAX_BYTES } from "../../src/checkpoint/checkpoint";
import type { DiagnosticFileSystem } from "../../src/checkpoint/persistent-diagnostic-sink";
import { decodeMaterial } from "../../src/decode-material/decode-material";
import { reduceWeatherCurrentMeaning } from "../../src/domains/weather-current/weather-current";
import { ingestXmlData } from "../../src/ingress/ingress";
import { deliveryGrowth } from "../../src/notification-delivery/delivery-growth";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { initialUnits, intentUpdateOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { reduceWeatherCurrentUnit, toWeatherCurrentView, weatherCurrentUnitCodec } from "../../src/units/weather-current/weather-current-unit"; import { noticeReserve } from "../../src/units/weather-current/weather-current-notice"; import { areaCauses } from "../../src/units/weather-current/weather-current-public";
import { fixtureDriver, fixtureState, stringCodec , testNotificationChannels, recordingNotificationAdapter} from "../checkpoint-shutdown/runtime-fixture";
import { callsWith } from "../unit-table/linked-calls";
import { envelope, harnessedRoot, startHarness, submit } from "../execution-split/owner-harness";
import type { Harness } from "../execution-split/owner-harness";

const NOW = 1_800_000_000_000;
// 器（P3-UM-RES-09 で 16 MiB からカードの分を広げた codec の値）。
const LIMIT = weatherCurrentUnitCodec.maxEnvelopeBytes!;

function emptyState(): WeatherCurrentUnitState {
  return initialUnits["U-W"];
}

function clock(wallTimeMs = NOW, monotonicMs = 0) { return { wallTimeMs, monotonicMs }; }

function fixtureBody(file: string, transform: (xml: string) => string = (xml) => xml): Buffer {
  return Buffer.from(transform(readFileSync(`test/fixtures/${file}.xml`, "utf8")));
}

function decodeFixture(file: string, headType: string, transform: (xml: string) => string = (xml) => xml,
  inputId = file): DecodedMaterial {
  const body = fixtureBody(file, transform);
  const entered = ingestXmlData({ inputId, inputSequence: 1, receivedAt: NOW, origin: "replay",
    kind: "replay", body, headType });
  if (entered.kind !== "accepted") throw new Error(entered.diagnostic.reason);
  const decoded = decodeMaterial(entered.item);
  if (decoded.kind !== "decoded") throw new Error(decoded.diagnostic.reason);
  return decoded.material;
}

function receive(state: WeatherCurrentUnitState, material: DecodedMaterial, monotonicMs = 0) {
  return reduceWeatherCurrentUnit(state, { kind: "receive", material, clock: clock(NOW, monotonicMs) });
}

function withOperation(xml: string, operation: Operation): string {
  return xml.replace("<Status>通常</Status>", `<Status>${{ normal: "通常", training: "訓練", test: "試験" }[operation]}</Status>`);
}

function bodyWarning(xml: string): string {
  const information = xml.match(/<Information type="気象警報・注意報（市町村等）">([\s\S]*?)<\/Information>/)?.[1];
  if (information == null) throw new Error("fixture has no warning information");
  const items = information.replace(/<\/Kind>/g, "<Status>発表</Status></Kind>")
    .replace(/<Areas[^>]*>([\s\S]*?)<\/Areas>/g, "$1");
  return xml.replace(/<Body[^>]*\/>/, `<Body><Warning type="気象警報・注意報（市町村等）">${items}</Warning></Body>`);
}

function atTime(xml: string, time: string, serial = ""): string {
  return xml.replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${time}</ReportDateTime>`)
    .replace(/<Serial(?:\/)?>[^<]*<\/Serial>|<Serial\/>/, `<Serial>${serial}</Serial>`);
}

function cancellation(xml: string, time: string): string {
  return atTime(xml, time).replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>")
    .replace(/<Body[\s\S]*<\/Body>/, "<Body/>");
}

function replaceBodyStatus(xml: string, status: string): string {
  return xml.replace(/(<Body[\s\S]*?<Status>)[^<]*(<\/Status>)/, `$1${status}$2`);
}

// Body の中だけを書き換える（Head にも Name・Code・Status がある）。
function inBody(change: (body: string) => string): (xml: string) => string {
  return (xml) => { const at = xml.indexOf("<Body"); return xml.slice(0, at) + change(xml.slice(at)); };
}

// 全国の VPWS50 の続報（P2-A5-AC09 の回帰試験と同じ書き換えで、時刻だけ新しくする）。
function nationalSequel(index: number, prefix: string): DecodedMaterial {
  return decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-after", "VPWS50",
    (xml) => atTime(bodyWarning(xml), `2026-09-06T11:${String(index).padStart(2, "0")}:00+09:00`), `${prefix}-${index}`);
}

// JSON.stringify の引数が、targets のどれかを参照で含むか。
function holdsAny(value: unknown, targets: ReadonlySet<unknown>, seen = new Set<unknown>()): boolean {
  if (value == null || typeof value !== "object" || seen.has(value)) return false;
  if (targets.has(value)) return true;
  seen.add(value);
  return Object.values(value).some((item) => holdsAny(item, targets, seen));
}

function stringified(run: () => void): unknown[] {
  const stringify = vi.spyOn(JSON, "stringify");
  try { run(); return stringify.mock.calls.map(([value]) => value); } finally { stringify.mockRestore(); }
}

function source(operation: Operation, family: string, subject: string, time: string, inputId: string) {
  return { inputId, origin: "replay" as const, operation, family, subject,
    reportDateTimeRaw: time, controlDateTimeRaw: time, serialRaw: "", infoTypeRaw: "発表" };
}

function snapshot(operation: Operation, family: string, office: string, time: string, inputId: string,
  scope: "national" | "partial" = family === "VPWS50" ? "national" : "partial"): WeatherCurrentSnapshot {
  const subject = `${operation}/${family}/${office}`;
  return { subject, operation, scope, office, source: source(operation, family, subject, time, inputId),
    phenomena: { [JSON.stringify([family, scope, office, "all", ""])]: { inputId } } };
}

function pendingIntent(): NotificationIntent {
  const subject = "normal/VPWS50/気象庁";
  return { id: "weather-intent", unit: "U-W", subject, operation: "normal",
    source: source("normal", "VPWS50", subject, "2026-09-06T10:00:00+09:00", "intent"),
    transition: "activated", channel: "desktop", payload: { domain: "weather", level: "warning", title: "t", body: "b" }, createdAt: NOW,
    expiresAt: NOW + 10_000, nextAttemptAt: NOW, attempts: 0,
    configRevision: "test", disposition: "pending", lastAttempt: null, replayed: false, priorityGroup: "other" as const };
}

class MemoryCheckpointFileSystem implements CheckpointFileSystem {
  readonly files = new Map<string, Uint8Array>();
  seed(state: WeatherCurrentUnitState, generation: number, capturedAt: number) {
    this.files.set(resolve(config().stateDirectory, "U-W-A.json"), serializedEnvelope(hashEnvelope({
      schemaVersion: state.schemaVersion, unit: "U-W", generation, capturedAt, inputBoundary: null,
      payload: weatherCurrentUnitCodec.encode(state),
    })));
  }
  failWrite = false;
  unlinkSync(path: string): void { this.files.delete(path); }
  readFile(path: string): Uint8Array | null { return this.files.get(path) ?? null; }
  async mkdir(): Promise<void> {}
  async open(path: string): Promise<WritableCheckpoint> {
    let bytes = new Uint8Array();
    return { write: async (value) => { if (this.failWrite) throw new Error("injected write failure"); bytes = value.slice(); },
      sync: async () => {}, close: async () => { this.files.set(path, bytes); } };
  }
  async rename(from: string, to: string): Promise<void> {
    const bytes = this.files.get(from);
    if (bytes == null) throw new Error("missing temporary");
    this.files.set(to, bytes); this.files.delete(from);
  }
  async syncDirectory(): Promise<void> {}
}

class MemoryDiagnosticFileSystem implements DiagnosticFileSystem {
  readonly filesByPath = new Map<string, string>();
  async mkdir(): Promise<void> {}
  async appendFile(path: string, data: string): Promise<void> { this.filesByPath.set(path, (this.filesByPath.get(path) ?? "") + data); }
  async readLastByte(path: string): Promise<number | null> { return Buffer.from(this.filesByPath.get(path) ?? "").at(-1) ?? null; }
  async writeFile(path: string, data: string): Promise<void> { this.filesByPath.set(path, data); }
  async rename(from: string, to: string): Promise<void> { this.filesByPath.set(to, this.filesByPath.get(from) ?? ""); this.filesByPath.delete(from); }
  async readFile(path: string): Promise<string> { return this.filesByPath.get(path) ?? ""; }
  async files(): Promise<readonly { name: string; size: number; mtimeMs: number }[]> { return []; }
  async unlink(path: string): Promise<void> { this.filesByPath.delete(path); }
}

function config() {
  return { appName: "fleq-p2", stateDirectory: "weather-state", legacyAppName: "fleq",
    legacyStateDirectory: "legacy-state", diagnosticDirectory: "weather-diagnostics" } as const;
}

describe("P2 weather-current unit", () => {
  it("P2-A5-T01 contractBoundary / AC01: family validation order, legal omissions and atomic rejection", () => {
    const partial = decodeFixture("15_16_02_251222_VPWW57", "VPWW57");
    expect(receive(emptyState(), partial).decisions[0].decision).toBe("changed");
    const cancelled = decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => cancellation(xml, "2020-06-22T23:01:00+09:00"));
    expect(receive(receive(emptyState(), partial).state, cancelled).decisions[0].decision).toBe("changed");
    const emptyCancelled = decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) =>
      cancellation(xml, "2020-06-22T23:01:00+09:00").replace(/<Body[\s\S]*<\/Body>/, "<Body/>"), "empty-cancel");
    expect(receive(receive(emptyState(), partial).state, emptyCancelled).decisions[0].decision).toBe("changed");
    expect(receive(emptyState(), decodeFixture("18_00_01_260830_VPNO50_switch", "VPNO50")).decisions[0].decision).toBe("changed");
    expect(receive(emptyState(), decodeFixture("18_00_01_260830_VPNO50_issue", "VPNO50")).decisions[0])
      .toMatchObject({ decision: "unchanged", reason: "noChange" });

    const state = { ...receive(emptyState(), partial).state, intents: [pendingIntent()] };
    const cases = [
      ["identityMissing", (xml: string) => xml.replace(/<EditorialOffice>[^<]*<\/EditorialOffice>/, "<EditorialOffice/>")],
      ["identityInvalid", (xml: string) => xml.replace(/(<Body[\s\S]*?<Area>[\s\S]*?<Code>)[^<]*(<\/Code>)/, "$1bad$2")],
      ["identityInvalid", (xml: string) => xml.replace(/(<EditorialOffice>[^<]*<\/EditorialOffice>)/, "$1$1")],
      ["requiredStructureMissing", (xml: string) => xml.replace(/<Body[\s\S]*<\/Body>/, "<Body/>")],
      ["requiredStructureMissing", (xml: string) => xml.replace(/<Warning type="[^"]+">/, "<Warning>")],
      ["requiredStructureInvalid", (xml: string) => replaceBodyStatus(xml, "未知")],
      ["requiredStructureInvalid", (xml: string) => xml.replace(/(<Status>発表<\/Status>)/, "$1$1")],
    ] as const;
    for (const [reason, transform] of cases) {
      const rejected = receive(state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57", transform, reason));
      expect(rejected.decisions[0]).toMatchObject({ decision: "rejected", reason });
      expect(rejected.state.national).toBe(state.national);
      expect(rejected.state.partials).toBe(state.partials);
      expect(rejected.state.histories).toBe(state.histories);
      expect(rejected.state.intents).toBe(state.intents);
      expect(rejected.intents).toEqual([]);
      expect(rejected.outcomes).toEqual([]);
    }
    // R1: simultaneous defects must use the identity stage before structure.
    const malformedBody = '<Body><Warning type="気象警報・注意報（府県予報区等）"><Item><Area/></Item></Warning></Body>';
    for (const duplicateOffice of [false, true]) {
      const broken = decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => {
        const body = xml.replace(/<Body[\s\S]*<\/Body>/, malformedBody);
        return duplicateOffice ? body.replace(/(<EditorialOffice>[^<]*<\/EditorialOffice>)/, "$1$1") : body;
      });
      expect(receive(state, broken).decisions[0]).toMatchObject({ decision: "rejected", reason: "identityMissing" });
    }
    const duplicatedControl = decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => xml.replace(/(<Control>[\s\S]*?<\/Control>)/, "$1$1"));
    expect(receive(state, duplicatedControl).decisions[0]).toMatchObject({ reason: "identityInvalid" });
    const emptyCode = decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => xml.replace(/(<Body[\s\S]*?<Code>)[^<]*(<\/Code>)/, "$1$2"));
    expect(receive(state, emptyCode).decisions[0]).toMatchObject({ reason: "requiredStructureMissing" });
    // Third review R4: skip children of a duplicate Area, but check independent Items.
    const duplicateAreaBody = '<Body><Warning type="気象警報・注意報（府県予報区等）"><Item><Kind><Code>48</Code><Status>発表</Status></Kind><Area><Code>260000</Code></Area><Area/></Item></Warning></Body>';
    const duplicateArea = decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => xml.replace(/<Body[\s\S]*<\/Body>/, duplicateAreaBody));
    expect(receive(state, duplicateArea).decisions[0]).toMatchObject({ reason: "identityInvalid" });
    const independentMissing = decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => xml.replace(/<Body[\s\S]*<\/Body>/,
        duplicateAreaBody.replace("</Warning>", "<Item><Area/></Item></Warning>")));
    expect(receive(state, independentMissing).decisions[0]).toMatchObject({ reason: "identityMissing" });

    // R2: cancel omissions and VPNO50 structure are checked before semantic branching.
    const cancelWithBody = (body: string) => decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => cancellation(xml, "2020-06-22T23:01:00+09:00").replace("<Body/>", body));
    expect(receive(state, cancelWithBody("<Body><Warning/></Body>")).decisions[0].decision).toBe("changed");
    expect(receive(state, cancelWithBody('<Body><Warning type="気象警報・注意報（府県予報区等）"><Item><Area><Code>260000</Code></Area></Item></Warning></Body>'))
      .decisions[0]).toMatchObject({ decision: "rejected", reason: "requiredStructureMissing" });
    const vpnCases = [
      ["requiredStructureInvalid", (xml: string) => xml.replace("<Code>00</Code>", "<Code>00</Code><Code>00</Code>")],
      ["requiredStructureMissing", (xml: string) => xml.replace("<Code>00</Code>", "")],
      ["requiredStructureMissing", (xml: string) => xml.replace(/<Areas[^>]*>[\s\S]*?<\/Areas>/, "<Areas/>")],
    ] as const;
    for (const [reason, change] of vpnCases) {
      const step = receive(state, decodeFixture("18_00_01_260830_VPNO50_switch", "VPNO50", change));
      expect(step.decisions[0]).toMatchObject({ decision: "rejected", reason });
      expect(step.state.tombstones).toBe(state.tombstones);
      expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(step.state)).kind).toBe("restored");
    }
  });

  it("A8-COST regression: unchanged receives add no current lookups beyond the domain reducer", () => {
    const material = decodeFixture("15_16_02_251222_VPWW57", "VPWW57");
    const adopted = receive(emptyState(), material).state;
    let reads = 0;
    // 127 others + the adopted subject at the end fills the 128-partial capacity.
    const partials = new Proxy([...Array.from({ length: 127 }, (_, index) => snapshot("training", "VPWW55", `office-${index}`,
      "2026-09-06T10:00:00+09:00", `p${index}`)), ...adopted.partials], {
      get(target, key, receiver) { if (typeof key === "string" && /^\d+$/.test(key)) reads++; return Reflect.get(target, key, receiver); },
    });
    const state = { ...adopted, partials };
    const request = { kind: "receive", material, clock: clock() } as const;
    reads = 0;
    reduceWeatherCurrentMeaning(state, request);
    const domainReads = reads;
    reads = 0;
    const step = reduceWeatherCurrentUnit(state, request);
    expect(step.decisions[0]).toMatchObject({ reason: "duplicate" });
    expect(step.state).toBe(state);
    expect(reads).toBe(domainReads);
  });

  it("P2-A5-T13 contractBoundary / AC01: danger warning downgrades keep the current Kind level", () => {
    for (const [status, name, code] of [
      ["危険警報から注意報", "レベル２大雨注意報", "10"],
      ["危険警報から警報", "レベル３大雨警報", "03"],
    ] as const) {
      const material = decodeFixture("18_00_01_260830_VPWW55_fukui_downgrade", "VPWW55", (xml) =>
        xml.replace(
          "<Name>レベル４大雨危険警報</Name>\n<Code>43</Code>\n<Status>特別警報から危険警報</Status>\n<LastKind>\n<Name>レベル５大雨特別警報</Name>\n<Code>33</Code>",
          `<Name>${name}</Name>\n<Code>${code}</Code>\n<Status>${status}</Status>\n<LastKind>\n<Name>レベル４大雨危険警報</Name>\n<Code>43</Code>`,
        ), `downgrade-${code}`); // inputId は受理の上限（ASCII 64 文字、P3-VM-AC08）
      const step = receive(emptyState(), material);
      const token = JSON.stringify(["VPWW55", "partial", "福井地方気象台", "気象警報・注意報（府県予報区等）", "180000"]);
      expect(step.decisions[0]).toMatchObject({ decision: "changed", reason: null });
      expect(step.state.partials[0].phenomena).toMatchObject({ [token]: [{ status, code, name }] });
      expect(step.state.ownership[`normal\u0000${token}\u0000${code}`]).toBe("normal/VPWW55/福井地方気象台");
    }
  });

  it("P2-A5-T02 acceptance / AC02-03: national, partial, ownership and VPNO50 ending share one generation", () => {
    const national = decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-before", "VPWS50", bodyWarning);
    let state = receive(emptyState(), national).state;
    expect(state.national.normal?.subject).toBe("normal/VPWS50/気象庁");
    const partial = decodeFixture("18_00_01_260830_VPWW55_fukui_L5", "VPWW55");
    state = receive(state, partial).state;
    expect(state.partials[0].office).toBe("福井地方気象台");
    expect(Object.keys(state.ownership).length).toBeGreaterThan(0);
    const ended = receive(state, decodeFixture("18_00_01_260830_VPNO50_switch", "VPNO50"));
    expect(ended.state.tombstones.some((item) => item.source.family === "VPNO50")).toBe(true);
    expect(JSON.stringify(ended.state.partials).includes('"code":"33"')).toBe(false);
    expect(ended.state.persistence.currentGeneration).toBe(state.persistence.currentGeneration + 1);
    // R7: an older partial accepted after ending cannot reappear in public facts.
    const reapplied = receive({ ...ended.state, partials: [], histories: [], ownership: {} }, partial);
    expect(JSON.stringify(reapplied.state.partials)).not.toContain('"code":"33"');
    expect(JSON.stringify(reapplied.outcomes)).not.toContain('"code":"33"');
  });

  it("P2-A5-T03 contractBoundary / AC04: codec enforces combined retention counts", async () => {
    const nationals = Object.fromEntries((['normal', 'training', 'test'] as const).map((operation, index) =>
      [operation, snapshot(operation, "VPWS50", "気象庁", `2026-09-06T10:0${index}:00+09:00`, `n${index}`)]));
    const nationalHistory = [0, 1].map((index) => snapshot(index === 0 ? "training" : "test", "VPWS50", "気象庁",
      `2026-09-05T10:0${index}:00+09:00`, `h${index}`));
    // P3-UWC-T03（AC01・AC02・AC08）: v7 の境界は normal の partial 384・training/test の合算 64・同じ官署×family の partial の履歴 2。
    const partials = [...Array.from({ length: 384 }, (_, index) => snapshot("normal", "VPWW55", `office-${index}`, "2026-09-06T10:00:00+09:00", `p${index}`)),
      ...Array.from({ length: 64 }, (_, index) => snapshot(index % 2 ? "test" : "training", "VPWW58", `office-${index}`, "2026-09-06T10:00:00+09:00", `t${index}`))];
    const partialHistory = Array.from({ length: 3 }, (_, index) => snapshot(index % 2 ? "test" : "training", "VPWW57", "京都地方気象台",
      `2020-06-22T23:0${index}:00+09:00`, `ph${index}`));
    const kyoto = (reports: readonly WeatherCurrentSnapshot[]) => (["training", "test"] as const).map((operation) => ({
      subject: `${operation}/VPWW57/京都地方気象台`, operation, reports: reports.filter((item) => item.operation === operation) }));
    const state: WeatherCurrentUnitState = { ...emptyState(), national: nationals, partials, histories: [
        { subject: nationalHistory[0].subject, operation: nationalHistory[0].operation, reports: [nationalHistory[0]] },
        { subject: nationalHistory[1].subject, operation: nationalHistory[1].operation, reports: [nationalHistory[1]] },
        ...kyoto(partialHistory.slice(0, 2))] };
    const encoded = weatherCurrentUnitCodec.encode(state);
    expect(weatherCurrentUnitCodec.decode(encoded)).toMatchObject({ kind: "restored", state: { partials, histories: state.histories } });
    const overflow = (operation: Operation) => snapshot(operation, "VPWW59", "overflow", "2026-09-06T10:00:00+09:00", `overflow-${operation}`);
    expect([{ ...encoded, partials: [...partials, overflow("normal")] }, { ...encoded, partials: [...partials, overflow("training")] }, { ...encoded, histories: [...encoded.histories.slice(0, 2), ...kyoto(partialHistory)] },
      JSON.parse(JSON.stringify(encoded).replace('"p2-weather-current-unit-v8"', '"p2-weather-current-unit-v7"'))].map((value) => weatherCurrentUnitCodec.decode(value).kind)).toEqual(["invalid", "invalid", "invalid", "invalid"]);

    const intent = pendingIntent();
    const intentState = { ...emptyState(), intents: [intent] };
    expect(reduceWeatherCurrentUnit(intentState, { kind: "deadline", clock: clock(NOW + 9_999) })).toEqual({
      state: intentState, nextDeadline: { wallTimeMs: NOW + 10_000, monotonicMs: null },
      decisions: [], intents: [], outcomes: [], diagnostics: [], displayChanges: [], confirmationEvidence: [],
    });
    const selected = reduceWeatherCurrentUnit(intentState, { kind: "intentUpdate",
      intentUpdate: { ...intent, attempts: 1, nextAttemptAt: NOW + 500, disposition: "pending", lossReason: null },
      clock: clock(NOW, 7) });
    expect(selected.decisions[0]).toMatchObject({ change: "deliveryOnly" });
    expect(selected.state.persistence).toMatchObject({ currentGeneration: 1, dirtySince: 7 });
    expect(reduceWeatherCurrentUnit(selected.state, { kind: "intentUpdate",
      intentUpdate: { id: "unknown", attempts: 1, nextAttemptAt: NOW, disposition: "pending", lastAttempt: null, replayed: false, expiresAt: 0, lossReason: null }, clock: clock() }).state)
      .toBe(selected.state);
    expect(reduceWeatherCurrentUnit(intentState, { kind: "deadline", clock: clock(NOW + 10_000) }).state.intents).toEqual([]);
    // R8: A1 must find the adopted completed intent; expiry later reclaims it.
    const attempt: NotificationAttempt = {
      attemptId: "weather-attempt", intentId: intent.id, unit: "U-W", subject: intent.subject,
      operation: intent.operation, channel: intent.channel, priorityGroup: "other", payload: {},
      soundAsset: null, selectedAtMonotonicMs: 1, timeoutAtMonotonicMs: 5001, expiresAt: intent.expiresAt,
    };
    const notificationFiles = new MemoryCheckpointFileSystem();
    notificationFiles.seed(intentState, 1, NOW);
    // TEST-PATH (2): the owner restores the intent; the publisher selects it, the owner adopts the reservation and the
    // recording adapter's delivered result comes back as the owner's intent update.
    let now = clock();
    const notifying = harnessedRoot(config(), { "U-W": weatherCurrentUnitCodec }, { notificationAdapter: recordingNotificationAdapter(),
      checkpointFileSystem: notificationFiles, diagnosticFileSystem: new MemoryDiagnosticFileSystem(), clock: () => now,
      runtimeCalls: callsWith({ ...fixtureDriver().stubs, reduceWeatherCurrentUnit,
        selectNotificationAttempt: (delivery) => delivery.channels.desktop.kind !== "idle"
          || !delivery.intents.some((item) => item.disposition === "pending")
          ? { state: delivery, attempts: [], abortRequests: [], diagnostics: [] } : ({
          state: { ...delivery, channels: { ...delivery.channels, desktop: { kind: "running", attempt } },
            intents: delivery.intents.map((item) => ({ ...item, attempts: item.attempts + 1, nextAttemptAt: NOW + 500 })) },
          attempts: [attempt], abortRequests: [], diagnostics: [],
        }),
        applyNotificationResult: (delivery) => ({
          state: { ...delivery, channels: { ...delivery.channels, desktop: { kind: "idle" } },
            intents: delivery.intents.map((item) => ({ ...item, disposition: "delivered" })) },
          diagnostics: [],
        }),
      }),
    });
    await startHarness(notifying, "weather-test", now);
    now = clock(NOW + 1, 1);
    notifying.root.tick(now);
    await notifying.settle();
    const completed = notifying.unit("U-W");
    // P3-NL-AC05 (1): 終端の intent は intents から外れる。
    expect(completed.intents).toEqual([]);
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(completed)))
      .toMatchObject({ kind: "restored", state: { intents: completed.intents } });
    now = clock(intent.expiresAt, 3);
    notifying.root.tick(now);
    await notifying.settle();
    expect(notifying.unit("U-W").intents).toEqual([]);
  });

  it("P2-A1-DISPLAY-CHANGES.revision: an older stale report records a non-suspect monitor without advancing the content revision", () => {
    const state = receive(emptyState(), decodeFixture("15_16_02_251222_VPWW57", "VPWW57")).state;
    const older = receive(state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => atTime(xml, "2020-06-22T22:59:00+09:00"), "older"));
    expect(older.state.freshness).toMatchObject([{ revisionOrder: "older", freshnessSuspect: false }]);
    expect(older.state.partials).toBe(state.partials);
    expect([older.displayChanges, older.state.contentRevision]).toEqual([[], state.contentRevision]);
  });

  it("P2-A1-DISPLAY-CHANGES.revision: a monitor-only subject with a non-suspect record adds no display change", () => {
    const monitored = receive(emptyState(), { ...decodeFixture("15_16_02_251222_VPWW57", "VPWW57"), reportDateTimeRaw: "" });
    expect(monitored.state.freshness).toMatchObject([{ revisionOrder: "unknown", freshnessSuspect: false }]);
    expect([monitored.displayChanges, monitored.state.contentRevision]).toEqual([[], 0]);
  });

  it("P2-A5-T04 regression / AC05-06: rejected newer marks only the exact freshness target", () => {
    const first = decodeFixture("15_16_02_251222_VPWW57", "VPWW57");
    const state = receive(emptyState(), first).state;
    const rejected = decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) =>
      replaceBodyStatus(atTime(xml, "2020-06-22T23:01:00+09:00"), "未知"), "newer-invalid");
    const monitored = receive(state, rejected, 1);
    expect(monitored.decisions[0].decision).toBe("rejected");
    expect(monitored.state.freshness[0]).toMatchObject({ revisionOrder: "newer", freshnessSuspect: true });
    expect(monitored.state.partials).toBe(state.partials);
    expect(monitored.displayChanges).toMatchObject([{ unit: "U-W", before: { freshness: [] },
      after: { freshness: [{ freshnessSuspect: true }] } }]);
    expect(monitored.confirmationEvidence).toEqual([]);
    expect(monitored.state.contentRevision).toBe(state.contentRevision + 1);
    // R3: invalid dates still identify a target, but never manufacture newer.
    const invalidTime = decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => atTime(xml, "2030-02-30T23:01:00+09:00"), "invalid-time");
    const unknown = receive(monitored.state, invalidTime);
    expect(unknown.state.freshness[0]).toMatchObject({ revisionOrder: "unknown", freshnessSuspect: true,
      candidateSource: { inputId: "invalid-time" }, suspectedSource: { inputId: "newer-invalid" } });
    expect(receive(state, invalidTime).state.freshness[0]).toMatchObject({ revisionOrder: "unknown", freshnessSuspect: false });
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(unknown.state)).kind).toBe("restored");
    const noHistory = receive(unknown.state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => cancellation(xml, "2020-06-22T23:03:00+09:00"), "no-history"));
    expect(noHistory.state.unavailable[0].reason).toBe("historyUnavailable");
    // The unavailable replacement bypasses `touched`; its display change must still be emitted.
    expect(noHistory.displayChanges).toMatchObject([{ unit: "U-W", after: { current: null,
      unavailable: [{ reason: "historyUnavailable" }] } }, { subject: "normal/area/26", after: null }]); // P3-UWC-AC04 (5): 勝つ行の無い府県の行は消える
    expect(noHistory.state.freshness).toBe(unknown.state.freshness);
    const badArea = decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-before", "VPWS50",
      (xml) => bodyWarning(xml).replace(/(<Body[\s\S]*?<Area>[\s\S]*?<Code>)[^<]*(<\/Code>)/, "$1bad$2")
        .replace(/(<Body[\s\S]*?)<Kind>[\s\S]*?<\/Kind>/, "$1"));
    expect(receive(emptyState(), badArea).state.freshness).toEqual([]);
    const training = receive(monitored.state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => withOperation(xml, "training"))).state;
    expect(training.freshness[0].freshnessSuspect).toBe(true);
    const record = training.freshness[0];
    const cleared = reduceWeatherCurrentUnit(training, { kind: "coverageConfirmed", operation: "normal",
      family: "VPWW57", subject: record.target.subject, affectedScope: record.target.affectedScope, clock: clock(NOW, 2) });
    expect(cleared.state.freshness).toEqual([]);
    // P4-WH-T02 (a)（P4-WH-AC02 (1)）: 福井に付いた疑いは、金沢の読めない新しい報の後も残る。
    const vpww55 = (office: string, time: string, inputId: string, status?: string) => decodeFixture("18_00_01_260830_VPWW55_fukui_L5", "VPWW55", (xml) => {
      const moved = atTime(xml, time).replace("<EditorialOffice>福井地方気象台<", `<EditorialOffice>${office}<`);
      return status == null ? moved : replaceBodyStatus(moved, status);
    }, inputId);
    let offices = emptyState();
    for (const [office, id] of [["福井地方気象台", "fukui"], ["金沢地方気象台", "kanazawa"]]) offices = receive(offices, vpww55(office, "2026-08-30T07:00:00+09:00", id)).state;
    for (const [office, id] of [["福井地方気象台", "fukui-bad"], ["金沢地方気象台", "kanazawa-bad"]]) offices = receive(offices, vpww55(office, "2026-08-30T07:10:00+09:00", id, "未知")).state;
    expect(offices.freshness.map((item) => [item.target.subject, item.freshnessSuspect])).toEqual([
      ["normal/VPWW55/福井地方気象台", true], ["normal/VPWW55/金沢地方気象台", true]]);
  });

  // acceptance（P3-VM-AC03・AC04）: 同じ時刻（Head と Control/DateTime が同じ）の中身の違う報は current を残し、monitor の unknown と系列の未確認の印を
  // 付けて保存・復元する。同じ報の再送は duplicate で印を付けない。同じ時刻の取消は勝って印を外す（作者裁定 2026-10-21 昼）。
  it("P3-VM-T03 acceptance / AC03,AC04: a same-time conflict keeps the current with a saved series mark and a same-time cancel clears it", () => {
    const state = receive(emptyState(), decodeFixture("15_16_02_251222_VPWW57", "VPWW57")).state;
    const resend = receive(state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57"));
    const held = receive(state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => replaceBodyStatus(xml, "解除"), "same-time"));
    expect([resend.decisions[0], resend.state.unconfirmed, held.decisions[0], held.state.partials, held.state.freshness[0]?.revisionOrder,
      held.state.unconfirmed.map((item) => item.inputId)]).toEqual([expect.objectContaining({ decision: "unchanged", reason: "duplicate" }), [],
      expect.objectContaining({ decision: "unchanged", reason: "stale" }), state.partials, "unknown", ["same-time"]]);
    const restored = weatherCurrentUnitCodec.decode(JSON.parse(JSON.stringify(weatherCurrentUnitCodec.encode(held.state))));
    expect(restored.kind === "restored" && restored.state.unconfirmed).toEqual(held.state.unconfirmed);
    const cancelled = receive(held.state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => cancellation(xml, "2020-06-22T23:00:00+09:00"), "cancel"));
    expect([cancelled.decisions[0].decision, cancelled.state.unconfirmed]).toEqual(["changed", []]);
    // P4-WH-T02 (b)（P4-WH-AC02 (2)）: 1 分前の報が遅れて着いても、印と今の値は変わらない。
    const late = receive(held.state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => atTime(xml, "2020-06-22T22:59:00+09:00"), "late"));
    expect([late.decisions[0], late.state.unconfirmed.map((item) => item.inputId), late.state.partials]).toEqual([
      expect.objectContaining({ decision: "unchanged", reason: "stale" }), ["same-time"], held.state.partials]);
  });

  // 実不具合の再発防止（K7 発注 2b のレビュー、P3-VM-AC04）: 全国の subject が入れ替わって前の系列が state から消えたら、その印も消す。
  // codec は今ある系列に無い印を invalid にする。
  it("P3-VM-T03 regression / AC04: a national subject replaced by another office takes its series mark with it", () => {
    const vpws50 = "weather-alert-kind-area/synthetic-vpws50-change-density-before";
    const first = receive(emptyState(), decodeFixture(vpws50, "VPWS50", bodyWarning)).state;
    const held = receive(first, decodeFixture(vpws50, "VPWS50", (xml) => bodyWarning(xml).replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>"), "held"));
    const replaced = receive(held.state, decodeFixture(vpws50, "VPWS50", (xml) => atTime(bodyWarning(xml), "2026-09-06T10:05:00+09:00", "2")
      .replace("<EditorialOffice>気象庁</EditorialOffice>", "<EditorialOffice>大阪管区気象台</EditorialOffice>"), "other-office"));
    const orphan = { ...JSON.parse(JSON.stringify(weatherCurrentUnitCodec.encode(replaced.state))), unconfirmed: held.state.unconfirmed };
    expect([held.state.unconfirmed.length, Object.values(replaced.state.national).map((item) => item?.office), replaced.state.unconfirmed,
      weatherCurrentUnitCodec.decode(orphan).kind]).toEqual([1, ["大阪管区気象台"], [], "invalid"]);
  });

  // 実不具合の再発防止（K7 発注 2b のレビュー r2、P3-VM-AC04）: 訓練の全国 A に時刻の無い報の印を付け、上限まで残り 1,800 byte にした state で別の官署 B の
  // 全国を受ける。採用は収まらず B の capacityExceeded の記録で収まるとき、仮の採用で外れた A の印は戻り、保存・復元の後も残る。
  it("P3-VM-T03 regression / AC04: a capacity fallback keeps the mark of the national series that only the discarded adoption displaced", () => {
    const vpws50 = "weather-alert-kind-area/synthetic-vpws50-change-density-before";
    const training = (office: string, change: (xml: string) => string = (xml) => xml) => (xml: string) =>
      change(withOperation(bodyWarning(xml), "training")).replace("<EditorialOffice>気象庁</EditorialOffice>", `<EditorialOffice>${office}</EditorialOffice>`);
    const a = snapshot("training", "VPWS50", "官署A", "2026-09-06T10:00:00+09:00", "a"), filler = snapshot("normal", "VPWS50", "気象庁", "2026-09-06T10:00:00+09:00", "f");
    const marked = receive({ ...emptyState(), national: { training: a } }, decodeFixture(vpws50, "VPWS50",
      training("官署A", (xml) => xml.replace(/(<Control>[\s\S]*?<DateTime>)[^<]*(<\/DateTime>)/, "$1$2")), "timeless")).state;
    const size = (value: WeatherCurrentUnitState) => serializedEnvelope({ schemaVersion: value.schemaVersion, unit: "U-W", generation: value.persistence.currentGeneration,
      capturedAt: NOW, payload: weatherCurrentUnitCodec.encode(value), sha256: "0".repeat(64) }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES;
    const padded = (length: number): WeatherCurrentUnitState => ({ ...marked, national: { ...marked.national, normal: { ...filler, phenomena: { padding: "x".repeat(length) } } } });
    const full = padded(LIMIT - 1_800 - admissionExtra("training/VPWS50/官署B", "training") - size(padded(0)));
    const step = receive(full, decodeFixture(vpws50, "VPWS50", training("官署B", (xml) => atTime(xml, "2026-09-06T10:05:00+09:00", "2")), "other-office"));
    const restored = weatherCurrentUnitCodec.decode(JSON.parse(JSON.stringify(weatherCurrentUnitCodec.encode(step.state))));
    expect([marked.unconfirmed.map((item) => item.inputId), step.state.national.training?.subject, step.state.unavailable.map((item) => [item.subject, item.reason]),
      step.state.unconfirmed, restored.kind === "restored" && restored.state.unconfirmed]).toEqual([["timeless"], a.subject,
      [["training/VPWS50/官署B", "capacityExceeded"]], marked.unconfirmed, marked.unconfirmed]);
  });

  // 実不具合の再発防止（K7 発注 2b のレビュー、P3-VM-AC03・P3-AUTH-AC05）: Head が同じで Control/DateTime 14:00 の報、14:02 の断った報（疑いの上限）、
  // 14:01 の報の順では、14:01 の採用は上限より古いので疑いを解かない。上限以上（14:02）の採用で解く。
  it("P3-VM-T03 regression / AC03: a suspicion raised by a rejected 14:02 report survives the adoption of an older 14:01 report", () => {
    const control = (at: string) => (xml: string) => xml.replace(/(<Control>[\s\S]*?<DateTime>)[^<]*(<\/DateTime>)/, `$1${at}$2`);
    const state = receive(emptyState(), decodeFixture("15_16_02_251222_VPWW57", "VPWW57")).state;
    const suspected = receive(state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => replaceBodyStatus(control("2020-06-22T14:02:00Z")(xml), "未知"), "at-1402"));
    const older = receive(suspected.state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57", control("2020-06-22T14:01:00Z"), "at-1401"));
    const reached = receive(older.state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57", control("2020-06-22T14:02:00Z"), "at-1402-valid"));
    expect([suspected.decisions[0].decision, older.decisions[0].decision, older.state.freshness.map((item) => [item.freshnessSuspect, item.suspectedSource?.inputId]),
      reached.decisions[0].decision, reached.state.freshness]).toEqual(["rejected", "changed", [[true, "at-1402"]], "changed", []]);
  });

  // 実不具合の再発防止（K7 発注 2a の見直し P2、P3-VM-AC08）: 封筒の検査で断った inputId の報は freshness の対象を持たず、保存の世代が
  // 読み戻しで通らない ReportRef を持たない（修正前は candidateSource に残り、その世代全体が復元で invalid）。
  it("P3-VM-T05 regression / AC08: a VPWW57 with an inputId over the bound is refused and leaves no freshness record", () => {
    const state = receive(emptyState(), decodeFixture("15_16_02_251222_VPWW57", "VPWW57")).state;
    const refused = receive(state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => atTime(xml, "2020-06-22T23:01:00+09:00"),
      "i".repeat(65)), 1);
    expect([refused.decisions[0].decision, refused.diagnostics.map((item) => item.reason), refused.state.freshness,
      weatherCurrentUnitCodec.decode(JSON.parse(JSON.stringify(weatherCurrentUnitCodec.encode(refused.state)))).kind])
      .toEqual(["rejected", ["identityInvalid"], [], "restored"]);
  });

  // regression（監査 F09、P3-AUTH-AC05）: 修正前は T1 の不正報で疑義の上限が T1 へ後退し、正常な T1 の採用で T2 の疑義が消えた。
  it("P3-AUTH-T04 regression / AC05: the suspect bound stays at T2 through an invalid or valid T1 and a restore", () => {
    const report = (time: string, valid: boolean) => decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => valid ? atTime(xml, time) : replaceBodyStatus(atTime(xml, time), "未知"), `${time}-${valid}`);
    const [t0, t1, t2] = ["2026-01-01T10:00:00+09:00", "2026-01-01T10:01:00+09:00", "2026-01-01T10:02:00+09:00"];
    const suspected = receive(receive(receive(emptyState(), report(t0, true)).state, report(t2, false), 1).state, report(t1, false), 2).state;
    expect(suspected.freshness.map((item) => item.suspectedSource?.reportDateTimeRaw)).toEqual([t2]);
    const decoded = weatherCurrentUnitCodec.decode(JSON.parse(JSON.stringify(weatherCurrentUnitCodec.encode(suspected))));
    if (decoded.kind !== "restored") throw new Error("the suspected state does not decode");
    for (const [label, state] of [["direct", suspected], ["restored", decoded.state]] as const) {
      const older = receive(state, report(t1, true), 3);
      expect([older.decisions[0].decision, older.state.freshness.map((item) => item.suspectedSource?.reportDateTimeRaw)], label)
        .toEqual(["changed", [t2]]);
      expect(receive(older.state, report(t2, true), 4).state.freshness, label).toEqual([]);
    }
  });

  it("P2-A5-T05 corpusHistory / AC07-09: history plus A3 save failure, shutdown and E10", async () => {
    const first = decodeFixture("15_16_02_251222_VPWW57", "VPWW57");
    const second = decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => atTime(xml, "2020-06-22T23:01:00+09:00").replace(/<Code>48<\/Code>/g, "<Code>45</Code>"), "second");
    let state = receive(emptyState(), first).state;
    const originalOwnership = state.ownership;
    state = receive(state, second).state;
    const secondSnapshot = state.partials[0];
    state = { ...state, intents: [{ ...pendingIntent(), subject: secondSnapshot.subject, source: secondSnapshot.source }] };
    expect(state.histories.flatMap((item) => item.reports)).toHaveLength(1);
    const cancel = decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => cancellation(xml, "2020-06-22T23:02:00+09:00"), "cancel");
    const restored = receive(state, cancel);
    expect(restored.state.partials[0].source.inputId).toBe(first.inputId);
    expect(restored.state.tombstones[0].source.inputId).toBe("cancel");
    // R7: restored meaning, ownership, old delivery and public facts agree.
    expect(restored.state.ownership).toEqual(originalOwnership);
    expect(restored.state.intents.map((item) => [item.id === "weather-intent" ? "seeded" : item.transition, item.channel])).toEqual([["seeded", "desktop"], ["cancelled", "desktop"]]); // P3-WN-AC06 (2): 取消は pending を系列では外さない。L4 の版との取消は desktop だけ（P3-WN-D-CANCEL-HEARD=A）
    expect(JSON.stringify(restored.outcomes)).toContain('"code":"48"');
    expect(JSON.stringify(restored.outcomes)).not.toContain('"code":"45"');
    expect(receive(restored.state, second).decisions[0]).toMatchObject({ decision: "unchanged", reason: "stale" });
    const again = receive(restored.state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => cancellation(xml, "2020-06-22T23:03:00+09:00"), "cancel-again"));
    expect(again.state.unavailable[0]?.reason).toBe("historyUnavailable");
    expect(again.state.ownership).toEqual({});
    expect(again.state.intents.map((item) => [item.id === "weather-intent" ? "seeded" : item.transition, item.channel])).toEqual([["seeded", "desktop"], ["cancelled", "desktop"], ["cancelled", "desktop"]]);

    // R6: cancellation identity does not alias the operation's national slot.
    const national = receive(emptyState(), decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-before",
      "VPWS50", bodyWarning)).state;
    const otherOffice = receive(national, decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-before",
      "VPWS50", (xml) => cancellation(bodyWarning(xml), "2026-09-06T10:05:00+09:00")
        .replace("<EditorialOffice>気象庁</EditorialOffice>", "<EditorialOffice>別官署</EditorialOffice>"), "other-office"));
    expect(otherOffice.state.national.normal).toBe(national.national.normal);
    expect(otherOffice.state.unavailable[0]).toMatchObject({ lastKnown: null, subject: "normal/VPWS50/別官署" });
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(otherOffice.state)).kind).toBe("restored");

    // Restore-input continuation is a unit path, not a runtime receive integration claim.
    const recovered = reduceWeatherCurrentUnit(emptyState(), {
      kind: "restore", persisted: weatherCurrentUnitCodec.encode(restored.state), clock: clock(),
    });
    const resumed = receive(recovered.state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => atTime(xml, "2020-06-22T23:04:00+09:00"), "resumed"));
    const corrected = receive(resumed.state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => atTime(xml, "2020-06-22T23:05:00+09:00").replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>"),
      "corrected"));
    const recancelled = receive(corrected.state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57",
      (xml) => cancellation(xml, "2020-06-22T23:06:00+09:00"), "recancelled"));
    expect(recancelled.state.partials[0].source.inputId).toBe("resumed");
    expect(recancelled.state.tombstones[0].source.inputId).toBe("recancelled");

    // Third review R3: restore an opaque subject, update that stream, then cancel it.
    const original = receive(emptyState(), first).state.partials[0];
    const opaque = { ...original, subject: "s", source: { ...original.source, subject: "s" } };
    const opaqueRestore = reduceWeatherCurrentUnit(emptyState(), { kind: "restore",
      persisted: weatherCurrentUnitCodec.encode({ ...emptyState(), partials: [opaque] }), clock: clock() });
    const opaqueUpdate = receive(opaqueRestore.state, second);
    expect(opaqueUpdate.state.partials).toHaveLength(1);
    expect(opaqueUpdate.state.partials[0]).toMatchObject({ subject: "s", source: { subject: "s", inputId: "second" } });
    expect(opaqueUpdate.state.histories).toMatchObject([{ subject: "s", reports: [{ subject: "s" }] }]);
    const opaqueCancel = receive(opaqueUpdate.state, cancel);
    expect(opaqueCancel.state.partials).toHaveLength(1);
    expect(opaqueCancel.state.partials[0]).toMatchObject({ subject: "s", source: { subject: "s", inputId: first.inputId } });
    expect(opaqueCancel.state.unavailable).toEqual([]);
    expect(opaqueCancel.state.tombstones[0].subject).toBe("s");
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(opaqueCancel.state)).kind).toBe("restored");

    const targetFamilies = new Set(["VPWS50", "VPWW55", "VPWW57", "VPWW58", "VPWW59", "VPWW60", "VPWW61", "VPNO50"]);
    const covered: string[] = [];
    for (const fixture of manifest.fixtures) {
      const headType = fixture.transport.headType;
      if (headType == null || !targetFamilies.has(headType)) continue;
      const file = fixture.path.replace(/^test\/fixtures\//, "").replace(/\.xml$/, "");
      const step = receive(emptyState(), decodeFixture(file, headType));
      expect(step.state.unavailable, fixture.path).toEqual([]);
      if (file.includes("synthetic-vpws50-change-density"))
        expect(step.decisions[0], fixture.path).toMatchObject({ decision: "rejected", reason: "requiredStructureMissing" });
      covered.push(fixture.path);
    }
    expect(covered, covered.join(",")).toHaveLength(21);

    const driver = fixtureDriver();
    const calls = callsWith({ ...driver.stubs, reduceWeatherCurrentUnit, toWeatherCurrentView });
    // TEST-PATH (2): each runtime is the publisher with its in-process owners on memory file systems.
    const wired = (files: MemoryCheckpointFileSystem, at: ReturnType<typeof clock>, codecs: Parameters<typeof harnessedRoot>[1]) =>
      harnessedRoot(config(), codecs, { notificationAdapter: recordingNotificationAdapter(), checkpointFileSystem: files,
        diagnosticFileSystem: new MemoryDiagnosticFileSystem(), runtimeCalls: calls, clock: () => at });
    let inputSequence = 0;
    const send = (h: Harness, file: string, transform: (xml: string) => string, inputId: string, at: ReturnType<typeof clock>) =>
      submit(h, envelope(h.root.state.runId, "VPWW57", inputId, fixtureBody(file, transform), at, ++inputSequence));
    const adapter = new MemoryCheckpointFileSystem();
    adapter.seed(state, state.persistence.currentGeneration, NOW);
    const running = wired(adapter, clock(NOW, NOW), { "U-W": weatherCurrentUnitCodec });
    await startHarness(running, "weather-test", clock(NOW, NOW));
    adapter.failWrite = true; // the input saves at once (P3-UWR-AC03; AC10(7))
    await send(running, "15_16_02_251222_VPWW57", (xml) => cancellation(xml, "2020-06-22T23:02:00+09:00"), "cancel", clock(NOW, NOW));
    await running.root.driveCheckpoint();
    await running.settle();
    expect(running.root.state.mirror["U-W"].persistence.kind).toBe("failed");

    const shutdownFiles = new MemoryCheckpointFileSystem();
    shutdownFiles.seed(restored.state, restored.state.persistence.currentGeneration, NOW);
    const stopping = wired(shutdownFiles, clock(NOW + 2, NOW + 2), { "U-W": weatherCurrentUnitCodec });
    await startHarness(stopping, "weather-test", clock(NOW + 2, NOW + 2));
    const before = stopping.unit("U-W");
    await send(stopping, "15_16_02_251222_VPWW57", (xml) => xml, first.inputId, clock(NOW + 2, NOW + 2));
    // Wired route: the older redelivery reaches U-W as stale and records freshness only (AC06).
    const routedUnit = stopping.unit("U-W");
    for (const field of ["national", "partials", "histories", "tombstones", "intents"] as const)
      expect(routedUnit[field]).toBe(before[field]);
    expect(routedUnit.freshness.slice(restored.state.freshness.length)).toMatchObject([
      { candidateSource: { inputId: first.inputId }, decision: "unchanged", reason: "stale", revisionOrder: "older" }]);
    const nextGeneration = restored.state.persistence.currentGeneration + 1;
    expect(routedUnit.persistence.currentGeneration).toBe(nextGeneration);
    expect(stopping.root.state.mirror["U-W"].persistence.currentGeneration).toBe(nextGeneration);
    const summary = await stopping.root.shutdownRuntime(1, clock(NOW + 2, NOW + 2));
    expect(summary.code, JSON.stringify(summary)).toBe(0);
    expect(summary.persistence["U-W"]).toMatchObject({ kind: "saved",
      currentGeneration: nextGeneration, savedGeneration: nextGeneration });

    let weatherEncodes = 0;
    const counted = { ...weatherCurrentUnitCodec, encode: (value: WeatherCurrentUnitState) => {
      weatherEncodes++; return weatherCurrentUnitCodec.encode(value);
    } };
    const e10 = wired(new MemoryCheckpointFileSystem(), clock(NOW + 3, NOW + 3), { "U-E": stringCodec("U-E"), "U-W": counted });
    const otherDirty = fixtureState({ "U-E": "e10" }, { "U-E": { kind: "pending", currentGeneration: 2, savedGeneration: 1,
      savedCapturedAt: 0, savedAckAt: 0, dirtySince: 1 } }, "e10");
    await driver.update(e10, otherDirty, clock(NOW + 3, NOW + 3), { "U-E": ["e10"] });
    await e10.root.driveCheckpoint();
    await e10.settle();
    expect(e10.sent.flatMap(({ request }) => request.kind === "checkpointGrant" ? [request.unit] : [])).toEqual(["U-E"]);
    expect(weatherEncodes).toBe(0);
  });

  it("P2-A5-T06 contractBoundary / AC10: all operation orders preserve separate national bases and view keys", () => {
    const operationOrders = [["normal", "training", "test"], ["test", "training", "normal"]] as const;
    for (const order of operationOrders) {
      let state = emptyState();
      for (const operation of order) state = receive(state, decodeFixture(
        "weather-alert-kind-area/synthetic-vpws50-change-density-before", "VPWS50",
        (xml) => withOperation(bodyWarning(xml), operation), `national-${operation}`)).state;
      expect(Object.keys(state.national).sort()).toEqual(["normal", "test", "training"]);
      for (const operation of ["normal", "training", "test"] as const)
        expect(state.national[operation]?.operation).toBe(operation);
      expect(new Set(toWeatherCurrentView(state).areas.map((item) => item.operation))).toEqual(new Set(["normal", "training", "test"])); // P3-UWC-AC05
    }
  });

  it("P2-A5-T07 contractBoundary / AC10: non-normal update and cancellation leave normal base unchanged", () => {
    const material = (operation: Operation, transform: (xml: string) => string = (xml) => xml, id: string = operation) =>
      decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-before", "VPWS50",
        (xml) => transform(withOperation(bodyWarning(xml), operation)), id);
    let state = receive(emptyState(), material("normal")).state;
    const normal = state.national.normal;
    state = receive(state, material("training")).state;
    state = receive(state, material("training", (xml) => atTime(xml, "2026-09-06T10:01:00+09:00"), "training-2")).state;
    const cancelled = receive(state, material("training", (xml) => cancellation(xml, "2026-09-06T10:02:00+09:00"), "training-cancel"));
    expect(cancelled.state.national.normal).toBe(normal);
  });

  it("P2-A5-T08 contractBoundary / AC04,10: operation map roundtrips and rejects ambiguous old shapes", () => {
    let state = emptyState();
    for (const operation of ["normal", "training", "test"] as const) {
      const item = snapshot(operation, "VPWS50", "気象庁", `2026-09-06T10:0${state.persistence.currentGeneration}:00+09:00`, operation);
      state = { ...state, national: { ...state.national, [operation]: item } };
    }
    const value = weatherCurrentUnitCodec.encode(state);
    expect(weatherCurrentUnitCodec.decode(value)).toMatchObject({ kind: "restored", state: { national: value.national } });
    const { normal, training } = value.national;
    if (normal == null || training == null) throw new Error("fixture must populate every operation");
    expect(weatherCurrentUnitCodec.decode({ ...value, national: { normal: training } }).kind).toBe("invalid");
    expect(weatherCurrentUnitCodec.decode({ ...value, national: { exercise: training } }).kind).toBe("invalid");
    expect(weatherCurrentUnitCodec.decode({ ...value, national: normal }).kind).toBe("invalid");
    expect(weatherCurrentUnitCodec.decode({ ...value, national: null }).kind).toBe("invalid");
  });

  // P3-CURRENCY-COVERAGE-001 AC07 の U-W 分（最終段の拒否は下の P2-A5-T09 が capacityRejected の 1 行を確かめる）。
  it("P3-CC-T11 acceptance / AC07: U-W writes one capacityRejected for the count mark and for the byte mark", () => {
    const partialMaterial = decodeFixture("15_16_02_251222_VPWW57", "VPWW57");
    const protectedPartials = Array.from({ length: 384 }, (_, index) => snapshot("normal", "VPWW55", `office-${index}`,
      `2020-06-21T${String(index % 24).padStart(2, "0")}:00:00+09:00`, `partial-${index}`));
    const rejected = (inputId: string) => [{ level: "WARN", component: "weather-current", reason: "capacityRejected", unit: "U-W", inputId }];
    const counted = receive({ ...emptyState(), partials: protectedPartials }, partialMaterial);
    expect(counted.state.unavailable[0]?.reason).toBe("capacityExceeded");
    expect(counted.diagnostics).toEqual(rejected(partialMaterial.inputId));
    // P3-UWC-AC03: normal の履歴は器のために外れるので、byte の印は外せる物の無い場面で見る（normal の partial が器を占める）。
    const current = snapshot("normal", "VPWW55", "福井地方気象台", "2026-09-06T10:00:00+09:00", "current");
    const envelopeSize = (value: WeatherCurrentUnitState) => serializedEnvelope({ schemaVersion: value.schemaVersion, unit: "U-W", generation: value.persistence.currentGeneration, capturedAt: NOW, payload: weatherCurrentUnitCodec.encode(value), sha256: "0".repeat(64) }).byteLength;
    const filled = (value: WeatherCurrentUnitState, margin: number): WeatherCurrentUnitState => ({ ...value, partials: [{ ...current, phenomena: { padding: "x".repeat(LIMIT - envelopeSize(value) - margin) } }] });
    const base: WeatherCurrentUnitState = { ...emptyState(), partials: [{ ...current, phenomena: { padding: "" } }] };
    const full = filled(base, 100);
    expect([full.histories, full.national]).toEqual([[], {}]); // 全国報は初報で、外せる normal の履歴も前の版も無い → 印も入らない最終段の拒否
    const byBytes = receive(full, decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-after", "VPWS50", (xml) => bodyWarning(xml), "byte-new"));
    expect([byBytes.state, byBytes.decisions, byBytes.diagnostics]).toEqual([full, [expect.objectContaining({ decision: "capacityExceeded" })], rejected("byte-new")]);
    // 容量の unavailable が器に入る場面: 前の版（約 2 KB）を lastKnown に持ったまま入り、capacityRejected は 1 行（unit の容量の unavailable の段）。
    const previous = { ...snapshot("normal", "VPWS50", "気象庁本庁", "2019-01-01T00:00:00+09:00", "previous"), phenomena: { padding: "x".repeat(2_000) } };
    const byUnavailable = receive(filled({ ...base, national: { normal: previous } }, 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + 100_000 + admissionExtra("normal/VPWS50/気象庁本庁")), decodeFixture("15_18_01_250630_VPWS50", "VPWS50"));
    expect([byUnavailable.state.unavailable.map((item) => [item.reason, item.lastKnown?.source.inputId]), byUnavailable.diagnostics]).toEqual([[["capacityExceeded", "previous"]], rejected("15_18_01_250630_VPWS50")]);
  });

  it("P2-A5-T09 contractBoundary / AC11: normal evicts oldest non-normal count entries atomically", () => {
    const current = snapshot("normal", "VPWS50", "気象庁", "2026-09-06T10:00:00+09:00", "current");
    const oldTraining = snapshot("training", "VPWS50", "気象庁", "2026-09-05T10:00:00+09:00", "old-training");
    const oldTest = snapshot("test", "VPWS50", "気象庁", "2026-09-05T11:00:00+09:00", "old-test");
    const state: WeatherCurrentUnitState = { ...emptyState(), national: { normal: current }, histories: [
      { subject: oldTraining.subject, operation: "training", reports: [oldTraining] },
      { subject: oldTest.subject, operation: "test", reports: [oldTest] },
    ] };
    const candidate = decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-after", "VPWS50",
      (xml) => bodyWarning(xml), "normal-new");
    const accepted = receive(state, candidate);
    expect(accepted.decisions[0].decision).toBe("changed");
    // P3-UWC-AC05 (2): 表示の行は報の subject の監視の行と府県の行（府県の行は新しい全国報の公開形）。
    expect(accepted.displayChanges.filter((change) => change.subject === current.subject)).toHaveLength(1);
    expect(accepted.displayChanges.filter((change) => change.subject !== current.subject).every((change) => change.after?.unit === "U-W"
      && change.after.current?.source === accepted.state.national.normal?.source)).toBe(true);
    expect(accepted.state.histories.flatMap((item) => item.reports).map((item) => item.source.inputId))
      .toEqual(["old-test", "current"]);
    expect(accepted.diagnostics).toContainEqual({ level: "INFO", component: "weather-current",
      reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 });
    expect(accepted.state.unavailable).toEqual([]);

    // National normal depth rotation is covered by the AC09 regression below.
    const normalOnly = { ...state, histories: [{ subject: current.subject, operation: "normal" as const,
      reports: [0, 1].map((index) => snapshot("normal", "VPWS50", "気象庁", `2026-09-05T1${index}:00:00+09:00`, `normal-h${index}`)) }] };
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(normalOnly)).kind).not.toBe("invalid");
    // Normal protection: training over a normal-only history is adopted without keeping its previous version.
    const trainingCurrent = snapshot("training", "VPWS50", "気象庁", "2026-09-06T10:00:00+09:00", "training-current");
    const trainingOverNormal = receive({ ...normalOnly, national: { ...normalOnly.national, training: trainingCurrent } },
      decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-after", "VPWS50",
        (xml) => withOperation(bodyWarning(xml), "training"), "training-new"));
    expect(trainingOverNormal.decisions[0]).toMatchObject({ decision: "changed", operation: "training" });
    expect(trainingOverNormal.state.national.training?.source.inputId).toBe("training-new");
    expect(trainingOverNormal.state.histories).toEqual(normalOnly.histories);
    expect(trainingOverNormal.diagnostics).toEqual([]);
    expect(receive(trainingOverNormal.state, decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-after",
      "VPWS50", (xml) => cancellation(withOperation(bodyWarning(xml), "training"), "2026-09-06T10:05:00+09:00"),
      "training-cancel")).state.unavailable).toMatchObject([{ operation: "training", reason: "historyUnavailable" }]);

    const partialMaterial = decodeFixture("15_16_02_251222_VPWW57", "VPWW57");
    const fullPartials = Array.from({ length: 448 }, (_, index) => snapshot(index < 64 ? "training" : "normal",
      "VPWW55", `office-${index}`, `2020-06-21T${String(index % 24).padStart(2, "0")}:00:00+09:00`, `partial-${index}`));
    const partialAdmission = receive({ ...emptyState(), partials: fullPartials }, decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => withOperation(xml, "training"), "training-partial"));
    expect(partialAdmission.state.partials).toHaveLength(448); // P3-UWC-AC01: training・test の 64 件目の後は最古の training を退去
    expect(partialAdmission.state.partials.some((item) => item.source.inputId === "partial-0")).toBe(false);
    expect(partialAdmission.diagnostics).toContainEqual({ level: "INFO", component: "weather-current",
      reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 });
    // normal の 384 件の満杯では、新しい normal の subject は退去させずに容量の unavailable（P3-UWC-AC01）。
    const protectedPartials = fullPartials.slice(64);
    expect(protectedPartials.every((item) => item.operation === "normal")).toBe(true);
    expect(receive({ ...emptyState(), partials: protectedPartials }, partialMaterial).state.unavailable[0]?.reason)
      .toBe("capacityExceeded");

    const partialCurrent = snapshot("normal", "VPWW57", "京都地方気象台", "2020-06-22T22:59:00+09:00", "partial-current");
    const partialReports = Array.from({ length: 2 }, (_, index) => snapshot(index % 2 ? "test" : "training",
      "VPWW57", "京都地方気象台", `2020-06-22T22:${String(40 + index).padStart(2, "0")}:00+09:00`, `partial-history-${index}`));
    const partialHistoryState: WeatherCurrentUnitState = { ...emptyState(), partials: [partialCurrent], histories:
      (["training", "test"] as const).map((operation) => ({ subject: `${operation}/VPWW57/京都地方気象台`, operation,
        reports: partialReports.filter((item) => item.operation === operation) })) };
    const partialHistoryAdmission = receive(partialHistoryState, partialMaterial);
    expect(partialHistoryAdmission.state.histories.flatMap((item) => item.reports)).toHaveLength(2); // P3-UWC-AC02: 深さ 2
    expect(partialHistoryAdmission.state.histories.flatMap((item) => item.reports)
      .some((item) => item.source.inputId === "partial-history-0")).toBe(false);
    expect(partialHistoryAdmission.state.unavailable).toEqual([]);
    // Partial history depth 2 all normal: the oldest normal report rotates out silently.
    const normalPartialReports = partialReports.map((item) => ({ ...item, operation: "normal" as const,
      subject: partialCurrent.subject, source: { ...item.source, operation: "normal" as const, subject: partialCurrent.subject } }));
    const normalPartialRotation = receive({ ...emptyState(), partials: [partialCurrent],
      histories: [{ subject: partialCurrent.subject, operation: "normal", reports: normalPartialReports }] }, partialMaterial);
    expect(normalPartialRotation.decisions[0].decision).toBe("changed");
    expect(normalPartialRotation.state.histories.flatMap((item) => item.reports).map((item) => item.source.inputId))
      .toEqual([...normalPartialReports.slice(1).map((item) => item.source.inputId), "partial-current"]);
    expect(normalPartialRotation.diagnostics).toEqual([]);
    expect(normalPartialRotation.state.unavailable).toEqual([]);

    const trainingBase = { ...snapshot("training", "VPWS50", "気象庁",
      "2018-01-01T00:00:00+09:00", "byte-training"), phenomena: { padding: "x".repeat(16_700_000) } };
    const byteState: WeatherCurrentUnitState = { ...emptyState(), national: { training: trainingBase } };
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(byteState)).kind).toBe("restored");
    const largest = decodeFixture("15_18_01_250630_VPWS50", "VPWS50");
    const byteAdmission = receive(byteState, largest);
    expect(byteAdmission.state.national.normal?.source.inputId).toBe(largest.inputId);
    expect(byteAdmission.state.national.training).toBeUndefined();
    expect(byteAdmission.diagnostics).toContainEqual({ level: "INFO", component: "weather-current",
      reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 });

    // R5 diagnostic state: non-adoption must never evict business state to store monitoring.
    const normal = snapshot("normal", "VPWS50", "気象庁", "2030-01-01T00:00:00+09:00", "newer-base");
    const near = { ...emptyState(), national: { normal, training: { ...trainingBase, phenomena: { padding: "" } } } };
    const envelopeSize = (value: WeatherCurrentUnitState) => serializedEnvelope({
      schemaVersion: value.schemaVersion, unit: "U-W", generation: value.persistence.currentGeneration,
      capturedAt: NOW, payload: weatherCurrentUnitCodec.encode(value), sha256: "0".repeat(64),
    }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES; // P3-VM-AC06: codec が見る予約込みの上界で測る
    const padding = LIMIT - envelopeSize(near) - 100;
    const nearLimit = { ...near, national: { ...near.national,
      training: { ...near.national.training, phenomena: { padding: "x".repeat(padding) } } } };
    expect(envelopeSize(nearLimit)).toBe(LIMIT - 100);
    for (const material of [candidate, decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-after",
      "VPWS50", (xml) => replaceBodyStatus(atTime(bodyWarning(xml), "2031-01-01T00:00:00+09:00"), "未知"), "near-invalid")]) {
      const refusedMonitor = receive(nearLimit, material);
      expect(refusedMonitor.decisions[0].decision).not.toBe("changed");
      expect(refusedMonitor.state).toBe(nearLimit);
      expect(refusedMonitor.diagnostics.some((item) => item.reason === "weatherCurrentCapacityEvicted")).toBe(false);
      expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(refusedMonitor.state)).kind).toBe("restored");
    }

    // P3-UWC-AC03: normal の履歴は器のために外れるので、lastKnown を落とす場面は外せない normal の partial が器を占めるときに作る。
    const padded = snapshot("normal", "VPWW55", "福井地方気象台", "2026-09-06T09:00:00+09:00", "padded");

    // Third review R1: a count-refused input cannot evict a training base for byte space.
    // History depth never refuses, so the count refusal left is the all-normal partial 384 subject limit.
    const refusedBase: WeatherCurrentUnitState = { ...emptyState(), national: {
      training: { ...trainingBase, phenomena: { padding: "" } } }, partials: protectedPartials };
    const refusedFull = { ...refusedBase, national: {
      training: { ...trainingBase, phenomena: { padding: "x".repeat(LIMIT - envelopeSize(refusedBase) - 100) } } } };
    const refusedStep = receive(refusedFull, partialMaterial);
    expect(refusedStep.state).toBe(refusedFull);
    const established = receive(emptyState(), partialMaterial).decisions[0];
    if (established.decision !== "changed" || established.currentEstablished == null) throw new Error("partial not established");
    // P3-CC-AC07: 最終段の拒否の診断は checkpointEncodeFailed でなく capacityRejected（同じ入力に 2 行出さない）。
    expect(refusedStep.decisions).toEqual([{ subject: established.subject, operation: "normal", decision: "capacityExceeded" }]);
    expect(refusedStep.diagnostics).toEqual([{ level: "WARN", component: "weather-current",
      reason: "capacityRejected", unit: "U-W", inputId: partialMaterial.inputId }]);
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(refusedStep.state)).kind).toBe("restored");
    expect(refusedFull.national.training).toBeDefined();
    expect(envelopeSize(refusedFull)).toBe(LIMIT - 100);

    // Third review R2: an unsavable lastKnown is dropped so the unavailable record still persists.
    const normalBase: WeatherCurrentUnitState = { ...emptyState(),
      national: { normal: { ...snapshot("normal", "VPWS50", "気象庁本庁", "2019-01-01T00:00:00+09:00", "previous"), phenomena: { padding: "x".repeat(2_000) } } }, partials: [{ ...padded, phenomena: { padding: "" } }] };
    const normalFull = { ...normalBase, partials: [{ ...padded,
      phenomena: { padding: "x".repeat(LIMIT - envelopeSize(normalBase) - 100 - admissionExtra("normal/VPWS50/気象庁本庁")) } }] };
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(normalFull)).kind).toBe("restored");
    const droppedStep = receive(normalFull, decodeFixture("15_18_01_250630_VPWS50", "VPWS50")); // 前の版（小さい）を外しても新しい版（約 1.3 MB）が入らない
    expect(droppedStep.state.unavailable).toEqual([expect.objectContaining({
      reason: "capacityExceeded", lastKnown: null })]);
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(droppedStep.state)).kind).toBe("restored");
    expect(envelopeSize(droppedStep.state)).toBeLessThanOrEqual(LIMIT);
    expect(envelopeSize(normalFull)).toBe(LIMIT - 100 - admissionExtra("normal/VPWS50/気象庁本庁"));

    // Final scoped regression: equal restored subjects remain isolated by operation.
    const sharedNormal = { ...current, subject: "s", source: { ...current.source, subject: "s" } };
    const sharedTraining = { ...trainingBase, subject: "s", source: { ...trainingBase.source, subject: "s" },
      phenomena: { padding: "" } };
    const shared = reduceWeatherCurrentUnit(emptyState(), { kind: "restore", clock: clock(),
      persisted: weatherCurrentUnitCodec.encode({ ...emptyState(),
        national: { normal: sharedNormal, training: sharedTraining } }) }).state;
    expect(shared.national).toMatchObject({ normal: sharedNormal, training: sharedTraining });
    const cancelledShared = receive(shared, decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-after",
      "VPWS50", (xml) => cancellation(withOperation(bodyWarning(xml), "training"), "2026-09-06T10:02:00+09:00"),
      "shared-training-cancel"));
    expect(cancelledShared.state.national).toEqual({ normal: shared.national.normal });
    expect(cancelledShared.state.national.normal).toBe(shared.national.normal);
    expect(cancelledShared.state.unavailable).toMatchObject([{ subject: "s", operation: "training",
      reason: "historyUnavailable", lastKnown: shared.national.training }]);
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(cancelledShared.state)).kind).toBe("restored");

    const sharedFull = { ...shared, national: { ...shared.national, training: { ...sharedTraining,
      phenomena: { padding: "x".repeat(LIMIT - envelopeSize(shared) - 100) } } } };
    expect(envelopeSize(sharedFull)).toBe(LIMIT - 100);
    const admittedShared = receive(sharedFull, candidate);
    expect(admittedShared.decisions[0]).toMatchObject({ decision: "changed", operation: "normal", subject: "s" });
    expect(Object.keys(admittedShared.state.national)).toEqual(["normal"]);
    expect(admittedShared.state.national.normal?.source.inputId).toBe(candidate.inputId);
    expect(admittedShared.state.histories).toMatchObject([{ subject: "s", operation: "normal", reports: [sharedNormal] }]);
    expect(admittedShared.state.unavailable).toEqual([]);
    expect(admittedShared.diagnostics).toContainEqual({ level: "INFO", component: "weather-current",
      reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 });
    expect(envelopeSize(admittedShared.state)).toBeLessThanOrEqual(LIMIT);
  });

  // 監査 F10（P3-OPCAP-AC04）: 16 MiB 近くを training が占める復元可能な state でも、normal の終了（VPNO50）と取消は training を退去して採用する。
  it("P3-OPCAP-T06 regression / P3-OPCAP-AC04: a normal ending or cancel evicts training instead of refusing at the byte budget", () => {
    const envelopeSize = (value: WeatherCurrentUnitState) => serializedEnvelope({
      schemaVersion: value.schemaVersion, unit: "U-W", generation: value.persistence.currentGeneration,
      capturedAt: NOW, payload: weatherCurrentUnitCodec.encode(value), sha256: "0".repeat(64),
    }).byteLength + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES; // P3-VM-AC06: codec が見る予約込みの上界で測る
    const first = receive(emptyState(), decodeFixture("18_00_01_260830_VPWW55_fukui_L5", "VPWW55")).state;
    const partial = first.partials[0];
    const level5 = Object.entries(partial.phenomena).find(([, value]) => JSON.stringify(value).includes('"code":"33"'));
    if (level5 == null) throw new Error("Code 33 absent");
    const training = { ...snapshot("training", "VPWS50", "気象庁", "2026-09-06T09:00:00+09:00", "F10-training"), phenomena: { padding: "" } };
    // fukui_L5 が作る L5 の pending は外す（器の際の state を実 byte で組むので、配送の更新の予約を持ち込まない、Q-WN-EXISTING-TESTS (7)）。
    const base: WeatherCurrentUnitState = { ...first, intents: [], partials: [{ ...partial, phenomena: { [level5[0]]: level5[1] } }], ownership: {},
      national: { training } };
    const full = { ...base, national: { training: { ...training, phenomena: { padding: "x".repeat(LIMIT - 32 - envelopeSize(base)) } } } };
    expect([envelopeSize(full), weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(full)).kind]).toEqual([LIMIT - 32, "restored"]);
    const ended = receive(full, decodeFixture("18_00_01_260830_VPNO50_switch", "VPNO50"));
    expect(ended.decisions).toEqual([expect.objectContaining({ decision: "changed", change: "semantic", operation: "normal" })]);
    expect([ended.state.national.training, ended.state.tombstones.length, ended.state.unavailable]).toEqual([undefined, 1, []]);
    expect(ended.diagnostics).toContainEqual({ level: "INFO", component: "weather-current", reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 });
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(ended.state)).kind).toBe("restored");
    // 履歴の無い normal の取消（historyUnavailable）も同じ: training を退去し、警報 5 の active を残さない。
    const cancelled = receive(full, decodeFixture("18_00_01_260830_VPWW55_fukui_L5", "VPWW55",
      (xml) => cancellation(xml, "2026-08-30T07:00:00+09:00"), "F10-cancel"));
    expect([cancelled.state.national.training, cancelled.state.partials, cancelled.state.unavailable.map((item) => [item.reason, item.lastKnown != null])])
      .toEqual([undefined, [], [["historyUnavailable", true]]]);
  });

  it("P2-A5-AC09 regression / E13: consecutive VPWS50 normal reports never fall into capacityExceeded", () => {
    let state = emptyState();
    for (let index = 0; index < 10; index++) {
      const step = receive(state, decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-after", "VPWS50",
        (xml) => atTime(bodyWarning(xml), `2026-09-06T11:${String(index).padStart(2, "0")}:00+09:00`), `vpws50-${index}`));
      expect(step.decisions[0].decision).toBe("changed");
      expect(step.state.unavailable).toEqual([]);
      expect(step.diagnostics).toEqual([]);
      state = step.state;
    }
    expect(state.national.normal?.source.inputId).toBe("vpws50-9");
    expect(state.histories.flatMap((item) => item.reports).map((item) => item.source.inputId)).toEqual(["vpws50-7", "vpws50-8"]);
  });

  // A10 Hertz P1-1: pushing out one office's oldest report rebuilt every history entry and re-serialized all offices.
  it("P2-A5-T11 regression / AC13: a full-depth push-out keeps other offices' history entries and their cached bytes", () => {
    const offices = ["京都地方気象台", "office-b", "office-c"];
    const state: WeatherCurrentUnitState = { ...emptyState(),
      partials: offices.map((office) => snapshot("normal", "VPWW57", office, "2020-06-22T22:59:00+09:00", `${office}-current`)),
      histories: offices.map((office) => ({ subject: `normal/VPWW57/${office}`, operation: "normal" as const,
        reports: Array.from({ length: 8 }, (_, index) => snapshot("normal", "VPWW57", office,
          `2020-06-22T22:${String(40 + index).padStart(2, "0")}:00+09:00`, `${office}-h${index}`)) })) };
    const others = state.histories.filter((item) => item.subject !== "normal/VPWW57/京都地方気象台");
    const next = receive(state, decodeFixture("15_16_02_251222_VPWW57", "VPWW57"));
    expect(next.decisions[0].decision).toBe("changed");
    // The byte cache is keyed by entry identity, so the same entry object is a cache hit.
    for (const entry of others) expect(next.state.histories).toContain(entry);
  });

  // A10 AC15: the domain rebuilds ownership on each receive; its bytes were re-serialized entry by entry.
  it("P2-A5-T11 regression / A10 AC15: a receive's stringify count does not grow with retained ownership", () => {
    const first = decodeFixture("15_16_02_251222_VPWW57", "VPWW57");
    const second = decodeFixture("15_18_01_250630_VPWS50", "VPWS50");
    const count = (entries: number) => {
      const state = { ...emptyState(), ownership: Object.fromEntries(Array.from({ length: entries }, (_, index) =>
        [`training\u0000token-${index}\u0000${index}`, "training/VPWW55/office"])) };
      const primed = receive(state, first).state;
      const stringify = vi.spyOn(JSON, "stringify");
      let next: ReturnType<typeof receive>, serialized: number;
      try { next = receive(primed, second); serialized = stringify.mock.calls.length; } finally { stringify.mockRestore(); }
      expect(next.decisions[0].decision).toBe("changed");
      expect(Object.keys(next.state.ownership).length).toBeGreaterThanOrEqual(entries);
      return serialized;
    };
    expect(count(4_000)).toBe(count(2_000));
  });

  it("P2-A5-T11 contractBoundary / AC13: reserved envelope bytes set the receive boundary", () => {
    const candidate = decodeFixture("15_18_01_250630_VPWS50", "VPWS50");
    const partial = snapshot("normal", "VPWW55", "福井地方気象台", "2026-09-06T09:00:00+09:00", "partial");
    const paddingKey = '区域"\\\n';
    const prefix = '日本語"\\\n';
    const base = { ...emptyState(), partials: [{ ...partial, phenomena: { [paddingKey]: prefix } }] };
    const accepted = receive(base, candidate);
    expect(accepted.decisions[0].decision).toBe("changed");
    const actualBytes = (value: WeatherCurrentUnitState) => serializedEnvelope({
      schemaVersion: value.schemaVersion, unit: "U-W", generation: value.persistence.currentGeneration,
      capturedAt: NOW, payload: weatherCurrentUnitCodec.encode(value), sha256: "0".repeat(64),
    }).byteLength;
    const unused = 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES - (JSON.stringify(accepted.state.persistence.currentGeneration).length - 1)
      - (JSON.stringify(NOW).length - 1);
    const padding = LIMIT - actualBytes(accepted.state) - unused - admissionExtra("normal/VPWS50/気象庁本庁");
    const withPadding = (length: number) => ({ ...base,
      partials: [{ ...partial, phenomena: { [paddingKey]: prefix + "x".repeat(length) } }] });
    const exact = receive(withPadding(padding), candidate);
    expect(exact.decisions[0].decision).toBe("changed");
    expect(actualBytes(exact.state) + unused + admissionExtra("normal/VPWS50/気象庁本庁")).toBe(LIMIT);
    const over = receive(withPadding(padding + 1), candidate);
    expect(over.state.national.normal).toBeUndefined();

    // The same exact boundary after evicting training history also exercises cached unchanged records.
    const retained = withPadding(padding - 1);
    const training = snapshot("training", "VPWS50", "気象庁", "2020-01-01T00:00:00+09:00", '訓練"\\');
    const occupied = { ...retained, histories: [{ subject: training.subject, operation: training.operation, reports: [training] }] };
    const stringify = vi.spyOn(JSON, "stringify");
    let evicted: ReturnType<typeof receive>;
    try {
      evicted = receive(occupied, candidate);
      expect(stringify.mock.calls.filter(([value]) => value === retained.partials[0])).toHaveLength(1);
      stringify.mockClear();
      receive(occupied, candidate);
      expect(stringify.mock.calls.filter(([value]) => value === retained.partials[0])).toHaveLength(0);
      expect(stringify.mock.calls.filter(([value]) => value != null && typeof value === "object"
        && ("national" in value || "payload" in value))).toHaveLength(0);
    } finally { stringify.mockRestore(); }
    expect(evicted.state.histories).toEqual([]);
    expect(evicted.diagnostics).toContainEqual({ level: "INFO", component: "weather-current",
      reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 });
    expect(actualBytes(evicted.state) + unused + admissionExtra("normal/VPWS50/気象庁本庁")).toBe(LIMIT - 1);
  });

  it("P2-A5-T10 contractBoundary / AC12: canonical unavailable scope roundtrips and office containment is exact", () => {
    const token = JSON.stringify(["VPWW55", "partial", "福井地方気象台", "all", ""]);
    const record = { subject: "s", operation: "normal" as const,
      reason: "coverageIncomplete" as const, source: null, lastKnown: null, affectedScope: [token] };
    const state: WeatherCurrentUnitState = { ...emptyState(), unavailable: [record] };
    const decoded = weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(state));
    expect(decoded).toMatchObject({ kind: "restored", state: { unavailable: [record] } });
    const other = JSON.stringify(["VPWW55", "partial", "松江地方気象台", "all", ""]);
    expect(reduceWeatherCurrentUnit(state, { kind: "coverageConfirmed", operation: "normal", family: "VPWW55",
      subject: record.subject, affectedScope: [other], clock: clock() }).state).toBe(state);
    expect(reduceWeatherCurrentUnit(state, { kind: "coverageConfirmed", operation: "normal", family: "VPWW55",
      subject: record.subject, affectedScope: [token], clock: clock() }).state.unavailable).toEqual([]);
    expect(weatherCurrentUnitCodec.decode({ ...weatherCurrentUnitCodec.encode(state), unavailable: [
      { ...record, affectedScope: ['["VPWW55", "partial", "福井地方気象台", "all", ""]'] },
    ] }).kind).toBe("invalid");
    // R4: reason-specific source requirements do not infer subject from tuple text.
    for (const reason of ["capacityExceeded", "historyUnavailable"] as const) {
      expect(weatherCurrentUnitCodec.decode({ ...weatherCurrentUnitCodec.encode(state),
        unavailable: [{ ...record, reason }] }).kind).toBe("invalid");
      const bound = { ...record, reason, source: source("normal", "VPWW55", "s", "2026-09-06T10:00:00+09:00", reason),
        lastKnown: { ...snapshot("normal", "VPWW55", "福井地方気象台", "2026-09-06T09:00:00+09:00", "previous"),
          subject: "s", source: source("normal", "VPWW55", "s", "2026-09-06T09:00:00+09:00", "previous") } };
      expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode({ ...state, unavailable: [bound] })))
        .toMatchObject({ kind: "restored", state: { unavailable: [bound] } });
    }
    const part = JSON.stringify(["VPWW55", "partial", "福井地方気象台", "気象警報・注意報（府県予報区等）", "180000"]);
    expect(weatherCurrentUnitCodec.decode({ ...weatherCurrentUnitCodec.encode(state),
      unavailable: [{ ...record, affectedScope: [token, part].sort() }] }))
      .toMatchObject({ kind: "restored", state: { unavailable: [{ affectedScope: [token] }] } });
  });

  it("P3-WL1-T03 contractBoundary / P3-WL1-AC03: Kind children keep missing, empty, nested and duplicate rulings and rows", () => {
    const file = "15_16_02_251222_VPWW57";
    const state = { ...receive(emptyState(), decodeFixture(file, "VPWW57")).state, intents: [pendingIntent()] };
    const firstKind = (change: (kind: string) => string) => inBody((body) => body.replace(/<Kind>[\s\S]*?<\/Kind>/, change));
    const rejected = [
      ["requiredStructureMissing", firstKind((kind) => kind.replace("<Status>発表</Status>", "<Status/>"))],
      ["requiredStructureMissing", firstKind((kind) => kind.replace("<Status>発表</Status>", ""))],
      ["requiredStructureInvalid", firstKind((kind) => kind.replace("<Status>発表</Status>", "<Status><x/></Status>"))],
      ["requiredStructureInvalid", firstKind((kind) => kind.replace("<Code>48</Code>", "<Code><x/></Code>"))],
      ["requiredStructureInvalid", firstKind((kind) => kind.replace("<Code>48</Code>", "<Code>48</Code><Code>48</Code>"))],
      ["requiredStructureInvalid", inBody((body) => body.replace("<Status>発表警報・注意報はなし</Status>",
        "<Code>00</Code><Status>発表警報・注意報はなし</Status>"))],
      ["requiredStructureMissing", firstKind((kind) => kind.replace("<Code>48</Code>", ""))],
    ] as const;
    for (const [index, [reason, transform]] of rejected.entries()) {
      const step = receive(state, decodeFixture(file, "VPWW57", transform, `t03-${index}`));
      expect(step.decisions[0], `${index}`).toMatchObject({ decision: "rejected", reason });
      for (const field of ["national", "partials", "histories", "intents", "tombstones"] as const)
        expect(step.state[field]).toBe(state[field]);
    }
    const token = JSON.stringify(["VPWW57", "partial", "京都地方気象台", "気象警報・注意報（府県予報区等）", "260000"]);
    const accepted = [
      [firstKind((kind) => kind.replace(/<Name>[^<]*<\/Name>/, "<Name>a</Name><Name>a</Name>")), { status: "発表", code: "48", name: null }],
      [firstKind((kind) => kind.replace(/<Name>[^<]*<\/Name>/, "<Name><x/></Name>")), { status: "発表", code: "48", name: null }],
      [firstKind((kind) => kind.replace("<Code>48</Code>", "<Code>03</Code>")), { status: "発表", code: "03", name: "レベル４高潮危険警報" }],
    ] as const;
    for (const [index, [transform, row]] of accepted.entries()) {
      const step = receive(emptyState(), decodeFixture(file, "VPWW57", transform, `t03-accepted-${index}`));
      expect(step.decisions[0].decision).toBe("changed");
      expect(step.state.partials[0].phenomena[token]).toEqual([row]);
    }
  });

  it("P3-WL1-T04 regression / P3-WL1-AC04: a receive does not re-stringify the previous history or its reports", () => {
    let state = emptyState();
    for (let index = 0; index < 3; index++) state = receive(state, nationalSequel(index, "t04")).state;
    const previous = new Set<unknown>(state.histories.flatMap((item) => item.reports));
    expect(previous.size).toBe(2);
    const material = nationalSequel(3, "t04");
    let step: ReturnType<typeof receive> | null = null;
    const calls = stringified(() => { step = receive(state, material); });
    expect(step!.decisions[0].decision).toBe("changed");
    // 外側の数え方 {...history, reports: []} は reports が空なので許す（AC04）。
    expect(calls.filter((value) => value != null && typeof value === "object" && "reports" in value
      && Array.isArray(value.reports) && value.reports.length > 0)).toHaveLength(0);
    expect(calls.filter((value) => holdsAny(value, previous))).toHaveLength(0);
  });

  it("P3-WL1-T05 contractBoundary / P3-WL1-AC04: the reserved receive boundary is exact with a history entry", () => {
    const largest = "15_18_01_250630_VPWS50";
    const first = receive(emptyState(), decodeFixture(largest, "VPWS50",
      (xml) => atTime(xml, "2019-01-01T00:00:00+09:00"), "t05-first")).state;
    const candidate = decodeFixture(largest, "VPWS50");
    const partial = snapshot("normal", "VPWW55", "福井地方気象台", "2026-09-06T09:00:00+09:00", "partial");
    const paddingKey = '区域"\\\n';
    const prefix = '日本語"\\\n';
    const withPadding = (length: number): WeatherCurrentUnitState => ({ ...first,
      partials: [{ ...partial, phenomena: { [paddingKey]: prefix + "x".repeat(length) } }] });
    const actualBytes = (value: WeatherCurrentUnitState) => serializedEnvelope({
      schemaVersion: value.schemaVersion, unit: "U-W", generation: value.persistence.currentGeneration,
      capturedAt: NOW, payload: weatherCurrentUnitCodec.encode(value), sha256: "0".repeat(64),
    }).byteLength;
    const accepted = receive(withPadding(0), candidate);
    expect(accepted.state.histories.flatMap((item) => item.reports)).toHaveLength(1);
    const unused = 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES - (JSON.stringify(accepted.state.persistence.currentGeneration).length - 1)
      - (JSON.stringify(NOW).length - 1);
    const padding = LIMIT - actualBytes(accepted.state) - unused - admissionExtra("normal/VPWS50/気象庁本庁");
    const exact = receive(withPadding(padding), candidate);
    expect(exact.state.national.normal?.source.inputId).toBe(candidate.inputId);
    expect(actualBytes(exact.state) + unused + admissionExtra("normal/VPWS50/気象庁本庁")).toBe(LIMIT);
    const over = receive(withPadding(padding + 1), candidate); // P3-UWC-AC03: 1 byte 越えは normal の履歴の版を外して受ける
    expect([over.state.national.normal?.source.inputId, over.state.histories, over.diagnostics]).toEqual([candidate.inputId, [], [{ level: "INFO", component: "weather-current", reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 }]]);
  });

  it("P3-WL1-T06 contractBoundary / P3-WL1-AC05: encode keeps the 16MiB payload and pending count and byte guards", () => {
    const message = "U-W checkpoint exceeds or violates its persisted boundary";
    const partial = snapshot("normal", "VPWW55", "福井地方気象台", "2026-09-06T09:00:00+09:00", "partial");
    const padded = (length: number): WeatherCurrentUnitState => ({ ...emptyState(),
      partials: [{ ...partial, phenomena: { '区域"\\\n': '日本語"\\\n' + "x".repeat(length) } }] });
    const payloadBytes = (value: WeatherCurrentUnitState) => Buffer.byteLength(JSON.stringify(weatherCurrentUnitCodec.encode(value)));
    const empty = weatherCurrentUnitCodec.encode(emptyState()); // P3-VM-AC06: 上界は payload の外の envelope と境界の予約込み
    const outside = serializedEnvelope({ schemaVersion: empty.schemaVersion, unit: "U-W", generation: 0, capturedAt: 0, payload: empty, sha256: "0".repeat(64) }).byteLength - Buffer.byteLength(JSON.stringify(empty)) + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES;
    const length = LIMIT - outside - payloadBytes(padded(0));
    expect(payloadBytes(padded(length))).toBe(LIMIT - outside);
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(padded(length))).kind).toBe("restored");
    expect(() => weatherCurrentUnitCodec.encode(padded(length + 1))).toThrow(message);

    const intents = (count: number, pad = "") => Array.from({ length: count }, (_, index) =>
      ({ ...pendingIntent(), id: `intent-${index}`, payload: { ...pendingIntent().payload, title: `t${pad}` } }));
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode({ ...emptyState(), intents: intents(128) })).kind)
      .toBe("restored");
    expect(() => weatherCurrentUnitCodec.encode({ ...emptyState(), intents: intents(129) })).toThrow(message);
    // 境界は実 byte＋配送の更新の予約＝131,072（P3-IUR-AC05）。
    const pad = 131_072 - Buffer.byteLength(JSON.stringify(intents(1))) - deliveryGrowth(intents(1)[0]);
    expect(Buffer.byteLength(JSON.stringify(intents(1, "x".repeat(pad)))) + deliveryGrowth(intents(1)[0])).toBe(131_072);
    expect(weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode({ ...emptyState(), intents: intents(1, "x".repeat(pad)) })).kind)
      .toBe("restored");
    expect(() => weatherCurrentUnitCodec.encode({ ...emptyState(), intents: intents(1, "x".repeat(pad + 1)) })).toThrow(message);

    // 実 byte は上限ちょうどで、予約を足すと超える pending と世代は、decode が受けず encode が拒否する（P3-IUR-AC01・AC02）。
    const realLimit = intents(1, "x".repeat(pad + deliveryGrowth(pendingIntent())));
    expect(Buffer.byteLength(JSON.stringify(realLimit))).toBe(131_072);
    expect(weatherCurrentUnitCodec.decode({ ...weatherCurrentUnitCodec.encode(emptyState()), intents: realLimit }).kind).toBe("invalid");
    expect(() => weatherCurrentUnitCodec.encode({ ...emptyState(), intents: realLimit })).toThrow(message);
    // 非文字列の disposition・transition は String() で列挙値に化けて pending の計量から外れるので、型ごと拒否する（P3-IUR-AC06）。
    for (const patch of [{ disposition: ["pending"] }, { transition: ["activated"] }])
      expect(weatherCurrentUnitCodec.decode({ ...weatherCurrentUnitCodec.encode(emptyState()), intents: [{ ...pendingIntent(), ...patch }] }).kind,
        JSON.stringify(patch)).toBe("invalid");
    const withIntent = (extra: number) => ({ ...padded(extra), intents: intents(1) });
    const wire = (extra: number) => ({ ...weatherCurrentUnitCodec.encode(padded(extra)), intents: intents(1) });
    const wireLength = LIMIT - outside - Buffer.byteLength(JSON.stringify(wire(0)));
    expect(Buffer.byteLength(JSON.stringify(wire(wireLength)))).toBe(LIMIT - outside);
    expect(weatherCurrentUnitCodec.decode(wire(wireLength)).kind).toBe("invalid");
    expect(() => weatherCurrentUnitCodec.encode(withIntent(wireLength))).toThrow(message);
    const inside = wireLength - deliveryGrowth(pendingIntent());
    expect(weatherCurrentUnitCodec.decode(wire(inside)).kind).toBe("restored");
    expect(() => weatherCurrentUnitCodec.encode(withIntent(inside))).not.toThrow();
  });

  // 実不具合の再発防止（台帳 73）: 合成の保存物の pending が予約込みの上限でも、配送の更新の後の encode が拒否しない。
  it("P3-IUR-T05 regression / P3-IUR-AC01,AC02,AC03: synthetic pending at its budget survives delivery updates, encode and decode through the owner", () => {
    const make = (pad: number) => Array.from({ length: 64 }, (_, index) =>
      ({ ...pendingIntent(), id: `intent-${index}`, payload: { ...pendingIntent().payload, title: index === 0 ? `t${"x".repeat(pad)}` : "t" } }));
    const reserved = (items: readonly NotificationIntent[]) => items.reduce((sum, item) => sum + deliveryGrowth(item), 0);
    const pending = make(131_072 - Buffer.byteLength(JSON.stringify(make(0))) - reserved(make(0)));
    expect(Buffer.byteLength(JSON.stringify(pending)) + reserved(pending)).toBe(131_072);
    const roundTrip = (state: WeatherCurrentUnitState) =>
      weatherCurrentUnitCodec.decode(JSON.parse(JSON.stringify(weatherCurrentUnitCodec.encode(state))));
    const first = weatherCurrentUnitCodec.decode(JSON.parse(JSON.stringify({ ...weatherCurrentUnitCodec.encode(emptyState()), intents: pending })));
    if (first.kind !== "restored") throw new Error("the synthetic payload does not decode");
    const now = clock();
    const empty = restoreOwner({ runId: "run", place: "weatherCurrent", clock: now, restored: { "U-W": { kind: "empty" } } },
      linkedUnitTable, linkedUnitCodecs).state;
    const owner = { ...empty, units: { ...empty.units, "U-W": first.state } };
    const update = (from: Parameters<typeof intentUpdateOwner>[0], split: boolean) => intentUpdateOwner(from, "U-W", from.units["U-W"]!.intents.map((item, index) => ({ ...item, attempts: Number.MAX_SAFE_INTEGER,
      nextAttemptAt: -0.0000018927186924017318, disposition: split && index % 3 === 1 ? "superseded" as const : "pending" as const, lossReason: null })), now, linkedUnitTable);
    // 全 pending が最長へ伸びる更新（予約の不変条件、AC03）→ 3 件に 1 件が終端になる更新、のそれぞれの後で保存と復元ができる。
    const widened = update(owner, false);
    expect(widened.adopted).toBe(true);
    expect(roundTrip(widened.state.units["U-W"]!).kind).toBe("restored");
    const grown = update(widened.state, true);
    expect(grown.adopted).toBe(true);
    expect(roundTrip(grown.state.units["U-W"]!).kind).toBe("restored");
  });

  it("P3-WL1-T07 regression / P3-WL1-AC05: encode does not stringify the payload, histories or snapshots measured on receive", () => {
    let state = emptyState();
    for (let index = 0; index < 2; index++) state = receive(state, nationalSequel(index, "t07")).state;
    expect(state.histories.flatMap((item) => item.reports)).toHaveLength(1);
    const measured = new Set<unknown>([...Object.values(state.national), ...state.histories.flatMap((item) => item.reports)]);
    let payload: ReturnType<typeof weatherCurrentUnitCodec.encode> | null = null;
    const calls = stringified(() => { payload = weatherCurrentUnitCodec.encode(state); });
    const objects = calls.filter((value): value is object => value != null && typeof value === "object");
    expect(objects.filter((value) => "national" in value || "reports" in value)).toHaveLength(0);
    expect(calls.filter((value) => holdsAny(value, measured))).toHaveLength(0);
    expect(weatherCurrentUnitCodec.decode(payload!).kind).toBe("restored");
  });

});

// P3-NL-AC08 (1)(4)・AC15 (4): started の pending は復元で外れ、failed・null の pending は欄ごと戻る（U-W は印を持たない）。
it("P3-NL-T07 contractBoundary / AC08・AC15 (4): U-W restores failed and null pending with their fields and drops a started one", () => {
  const intent = pendingIntent();
  expectRestoreStarted({ intents: [intent, { ...intent, id: `${intent.id}-2` }], make: (intents) => ({ ...emptyState(), intents }),
    restore: (state, at) => reduceWeatherCurrentUnit(emptyState(), { kind: "restore", persisted: weatherCurrentUnitCodec.encode(state), clock: at }) });
});

// P3-RECOVERY-001 発注 4b-2（Q-REC-PRECHECK-8 の N3・N4）: U-W の取り直しの入口。
describe("P3-REC-T11 contractBoundary (unit side): the U-W entrance for origin=recovery (AC12)", () => {
  it("(a) an undecided version leaves no monitor, mark or WARN when recovered, and live keeps them; (b) an ignored VPNO50 is stale only when recovered", () => {
    const state = receive(emptyState(), decodeFixture("15_16_02_251222_VPWW57", "VPWW57")).state;
    const conflict = decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => replaceBodyStatus(xml, "解除"), "same-time");
    const missing = { ...decodeFixture("15_16_02_251222_VPWW57", "VPWW57"), inputId: "missing", controlDateTimeRaw: "" };
    for (const material of [conflict, missing]) {
      const recovered = receive(state, { ...material, origin: "recovery" });
      expect([recovered.state, recovered.decisions, recovered.diagnostics, recovered.displayChanges])
        .toEqual([state, [expect.objectContaining({ decision: "unchanged", reason: "noChange" })], [], []]);
      const live = receive(state, material);
      expect([live.decisions, live.state.freshness.length, live.state.unconfirmed.map((item) => item.inputId)])
        .toEqual([[expect.objectContaining({ decision: "unchanged", reason: "stale" })], 1, [material.inputId]]);
    }
    expect(receive(state, missing).diagnostics.map((item) => item.reason)).toEqual(["requiredStructureMissing"]);
    const issue = decodeFixture("18_00_01_260830_VPNO50_issue", "VPNO50");
    expect([receive(emptyState(), issue), receive(emptyState(), { ...issue, origin: "recovery" })].map((step) => step.decisions))
      .toEqual([[expect.objectContaining({ reason: "noChange" })], [expect.objectContaining({ reason: "stale" })]]);
  });
});

// P3-WN-AC06 (3)（Q-WN-EXISTING-TESTS (5)）: 受理の器の判定は intents を pending の上限 131,072 byte と数え、受けた報の系列の印 1 件の上界を足す。
// 境界を実の encode の byte から組む試験は、この分を境界の式に足す（試験の state の pending は空）。他の契約が引く行の位置を保つため末尾に置く。
function admissionExtra(subject: string, operation: Operation = "normal"): number {
  return 131_072 + noticeReserve({ subject, operation });
}

// P3-FRF-T03（O1）: 履歴の並べの最後の決め手は inputId の番号を数で比べる。字で比べると "input-10" が "input-9" より前に並び、深さの退去が新しい版を外す（P3-FINAL-REVIEW-FIX-001）。
describe("P3-FRF-T03 履歴の深さの退去の順", () => {
  it("regression / AC04: 同じ報時刻の input-9 と、Control/DateTime の新しい input-10 が履歴に並ぶと、次の版の退去は input-9 を外す", () => {
    const at = "2020-06-22T14:05:00Z", control = (xml: string) => xml.replace(/(<Control>[\s\S]*?<DateTime>)[^<]*(<\/DateTime>)/, `$1${at}$2`).replace(/<Code>48<\/Code>/g, "<Code>45</Code>");
    const versions = [decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => xml, "input-9"), decodeFixture("15_16_02_251222_VPWW57", "VPWW57", control, "input-10"),
      decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => atTime(xml, "2020-06-22T23:01:00+09:00"), "input-11"),
      decodeFixture("15_16_02_251222_VPWW57", "VPWW57", (xml) => control(atTime(xml, "2020-06-22T23:02:00+09:00")), "input-12")];
    let state = emptyState();
    const decisions = versions.map((material) => { const step = receive(state, material); state = step.state; return step.decisions[0]?.decision; });
    expect([decisions, state.histories.flatMap((item) => item.reports.map((report) => report.source.inputId))])
      .toEqual([["changed", "changed", "changed", "changed"], ["input-10", "input-11"]]);
  });

  it("P3-FRF-T07 contractBoundary / AC04: input-N の形とそれ以外が混ざっても、並べの順は並べる前の順によらず 1 つ（input-N の群が先、番号は先頭の 0 を除いた数）", async () => {
    const { compareInputId } = await import("../../src/contracts-revision/version");
    const ids = ["input-10", "input-1x", "input-2", "input-02", "x"];
    const orders = new Set<string>();
    const permute = (rest: readonly string[], head: readonly string[]): void => {
      if (rest.length === 0) { orders.add(JSON.stringify([...head].sort(compareInputId))); return; }
      rest.forEach((id, index) => permute([...rest.slice(0, index), ...rest.slice(index + 1)], [...head, id]));
    };
    permute(ids, []);
    expect([...orders]).toEqual([JSON.stringify(["input-02", "input-2", "input-10", "input-1x", "x"])]);
  });
});

// P4-AC13-REST-001 発注 1（R5・R6）: 保存の読み戻しは確かめた欄から組み立て、府県の報の履歴の深さは 1 回の走査で数える。保存の byte と受理・拒否の集合は変えない。
describe("P4-AC13R 保存の読み戻しの組み立てと履歴の深さの数え", () => {
  it("P4-AC13R-T01 acceptance / AC01 (2)(4): 実の報で組んだ national・partials・histories・unconfirmed の保存に型の外の欄を足して読み戻し、encode し直した byte が元の正規形と同じ", () => {
    const vpws50 = "weather-alert-kind-area/synthetic-vpws50-change-density-before", vpww57 = "15_16_02_251222_VPWW57";
    let state = emptyState();
    for (const material of [decodeFixture(vpws50, "VPWS50", bodyWarning, "n1"),
      decodeFixture(vpws50, "VPWS50", (xml) => withOperation(bodyWarning(xml), "training"), "t1"), nationalSequel(5, "n"),
      decodeFixture(vpww57, "VPWW57", (xml) => xml, "p1"), decodeFixture(vpww57, "VPWW57", (xml) => atTime(xml, "2020-06-22T23:01:00+09:00"), "p2"),
      decodeFixture(vpww57, "VPWW57", (xml) => replaceBodyStatus(atTime(xml, "2020-06-22T23:01:00+09:00"), "解除"), "p3")]) state = receive(state, material).state;
    expect([Object.keys(state.national), state.partials.length, state.histories.map((item) => item.reports.length), state.unconfirmed.map((item) => item.inputId)])
      .toEqual([["normal", "training"], 1, [1, 1], ["p3"]]);
    const before = JSON.stringify(weatherCurrentUnitCodec.encode(state));
    // 型の外の欄（R6 で読み戻しが落とす）を、全国の報・partial とその source・履歴とその報・印に 1 つずつ足す。
    const wire = JSON.parse(before);
    for (const item of [wire.national.normal, wire.partials[0], wire.partials[0].source, wire.histories[0], wire.histories[0].reports[0], wire.unconfirmed[0]]) item.note = "x";
    const decoded = weatherCurrentUnitCodec.decode(wire);
    expect(decoded.kind === "restored" && JSON.stringify(weatherCurrentUnitCodec.encode(decoded.state))).toBe(before);
  });

  it("P4-AC13R-T02 contractBoundary / AC01 (3): 府県の報の履歴は、partial を持つ履歴の先頭の報の官署と family の組で数え（運用区分は合算）、2 件まで受けて 3 件で断る。decode と encode で同じ", () => {
    const at = (item: WeatherCurrentSnapshot, subject: string): WeatherCurrentSnapshot => ({ ...item, subject, source: { ...item.source, subject } });
    const report = (operation: Operation, family: string, office: string, inputId: string) => snapshot(operation, family, office, "2020-06-22T23:00:00+09:00", inputId);
    const history = (reports: readonly WeatherCurrentSnapshot[]) => ({ subject: reports[0].subject, operation: reports[0].operation, reports });
    const kyoto = (operation: Operation, count: number, family = "VPWW57") => Array.from({ length: count }, (_, index) => report(operation, family, "京都地方気象台", `${operation}-${family}-${index}`));
    const mixed = (head: WeatherCurrentSnapshot) => history([head, ...Array.from({ length: 3 }, (_, index) => report("training", "VPWW57", "大阪管区気象台", `o${index}`))].map((item) => at(item, "training/mixed")));
    const cases: readonly (readonly ReturnType<typeof history>[])[] = [
      [history(kyoto("training", 1)), history(kyoto("test", 1))], // 運用区分をまたいで 2 件
      [history(kyoto("training", 2)), history(kyoto("test", 1))], // 運用区分をまたいで 3 件
      [history(kyoto("training", 3))], // 1 つの履歴に 3 件
      [history(kyoto("training", 2)), history(kyoto("training", 2).map((item) => at({ ...item, office: "大阪管区気象台" }, "training/osaka")))], // 官署が違えば別
      [history(kyoto("training", 2)), history(kyoto("training", 2, "VPWW55"))], // family が違えば別
      [mixed(report("training", "VPWW57", "京都地方気象台", "head"))], // 先頭の報の組（京都 1 件）で引き、残りの大阪 3 件は数えない
      [mixed(report("training", "VPWS50", "気象庁", "head"))], // 先頭が全国の報なら引く組に partial は無い
    ];
    const outcome = (histories: readonly ReturnType<typeof history>[]) => {
      let encoded = "encoded";
      try { weatherCurrentUnitCodec.encode({ ...emptyState(), histories }); } catch { encoded = "refused"; }
      return [weatherCurrentUnitCodec.decode({ ...weatherCurrentUnitCodec.encode(emptyState()), histories }).kind, encoded];
    };
    expect(cases.map(outcome)).toEqual([["restored", "encoded"], ["invalid", "refused"], ["invalid", "refused"], ["restored", "encoded"],
      ["restored", "encoded"], ["restored", "encoded"], ["restored", "encoded"]]);
  });

  it("P4-AC13R-T03 contractBoundary / AC01 (6): 型の外の欄を持つ保存の 16 MiB の境目はその欄も数えて決める（上限ちょうどは受け、1 byte 越えは断る。decode と encode で同じ）", () => {
    const partial = snapshot("normal", "VPWW55", "福井地方気象台", "2026-09-06T09:00:00+09:00", "partial");
    const withNote = (length: number): WeatherCurrentSnapshot => Object.assign({ ...partial }, { note: "x".repeat(length) });
    const empty = weatherCurrentUnitCodec.encode(emptyState()); // P3-WL1-T06 と同じ上界（payload の外の envelope と境界の予約込み）
    const outside = serializedEnvelope({ schemaVersion: empty.schemaVersion, unit: "U-W", generation: 0, capturedAt: 0, payload: empty, sha256: "0".repeat(64) }).byteLength - Buffer.byteLength(JSON.stringify(empty)) + 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES;
    const wireBytes = (length: number) => Buffer.byteLength(JSON.stringify({ ...empty, partials: [withNote(length)] }));
    const length = LIMIT - outside - wireBytes(0);
    const outcome = (count: number) => {
      let encoded = "encoded";
      try { weatherCurrentUnitCodec.encode({ ...emptyState(), partials: [withNote(count)] }); } catch { encoded = "refused"; }
      return [weatherCurrentUnitCodec.decode({ ...empty, partials: [withNote(count)] }).kind, encoded];
    };
    expect([wireBytes(length), outcome(length), outcome(length + 1)]).toEqual([LIMIT - outside, ["restored", "encoded"], ["invalid", "refused"]]);
  });
});

// 受入条件 P4-RL-T01（表 §1.2 の U-W の行、P4-RL-AC02 (2)）: 府県の行（operation/area/府県）は、府県から外れた報の原因の 1 語で消える。監視の行は報の原因か、印が解けた markCleared。
// U-W の府県の行の ended は、VPNO50 の終了で府県の行が特別警報だけのときにしか起きない（Q-RL-MIXED-FREQUENCY (3)）ので、福井の L5 の府県予報区等の 1 行だけの報で作る。
describe("P4-RL-T01 acceptance / P4-RL-AC02 (2): U-W rows", () => {
  const FUKUI = "18_00_01_260830_VPWW55_fukui_L5";
  let serial = 0;
  const only = (xml: string) => xml.replace(/(<Warning type="気象警報・注意報（府県予報区等）">[\s\S]*?<\/Warning>)[\s\S]*<\/Body>/, "$1</Body>");
  const shifted = (minutes: number) => (xml: string) => xml.replace(/(<Control>[\s\S]*?<DateTime>)([^<]*)/, (_all, head: string, at: string) => head + new Date(Date.parse(at) + minutes * 60_000).toISOString())
    .replace(/<ReportDateTime>([^<]*)<\/ReportDateTime>/, (_all, at: string) => `<ReportDateTime>${new Date(Date.parse(at) + minutes * 60_000 + 9 * 3_600_000).toISOString().replace(".000Z", "+09:00")}</ReportDateTime>`);
  const fukui = (edit: (xml: string) => string = (xml) => xml) => decodeFixture(FUKUI, "VPWW55", (xml) => edit(only(xml)), `rl-uw-${++serial}`);
  const removals = (step: ReturnType<typeof receive>) => step.displayChanges.flatMap((change) => change.after == null ? [[change.subject, change.removal, change.before?.current == null ? "monitor" : "area"]] : []);

  it("removals are ended, cancelled (no version to restore, also P4-RL-T02 (b)), replaced, evicted and markCleared", () => {
    const base = receive(emptyState(), fukui()).state;
    const cancelled = receive(base, fukui((xml) => shifted(1)(xml.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>").replace(/<Body[\s\S]*<\/Body>/, "<Body/>"))));
    const drill = (office: string, prefecture: string, minutes: number) => fukui((xml) => shifted(minutes)(xml.replace("<Status>通常</Status>", "<Status>訓練</Status>")
      .replace(/<EditorialOffice>[^<]*<\/EditorialOffice>/, `<EditorialOffice>${office}</EditorialOffice>`).replaceAll("<Code>180000</Code>", `<Code>${prefecture}0000</Code>`)));
    let full = receive(emptyState(), drill("官署00", "01", 0)).state;
    for (let index = 1; index < 64; index++) full = receive(full, drill(`官署${String(index).padStart(2, "0")}`, "18", index)).state;
    const token = JSON.stringify(["VPWW55", "partial", "福井地方気象台", "all", ""]);
    expect([
      removals(receive(base, decodeFixture("18_00_01_260830_VPNO50_switch", "VPNO50", (xml) => xml, `rl-uw-${++serial}`))),
      removals(cancelled),
      removals(receive(base, fukui((xml) => shifted(10)(xml).replaceAll("<Code>180000</Code>", "<Code>170000</Code>")))),
      removals(receive(full, drill("官署99", "18", 100))),
      removals(reduceWeatherCurrentUnit(cancelled.state, { kind: "coverageConfirmed", operation: "normal", family: "VPWW55",
        subject: "normal/VPWW55/福井地方気象台", affectedScope: [token], clock: clock() })),
    ]).toEqual([
      [["normal/area/18", "ended", "area"]],
      [["normal/area/18", "cancelled", "area"]],
      [["normal/area/18", "replaced", "area"]],
      [["training/VPWW55/官署00", "evicted", "monitor"], ["training/area/01", "evicted", "area"]],
      [["normal/VPWW55/福井地方気象台", "markCleared", "monitor"]],
    ]);
  });

  // 契約境界 P4-RL-AC02 (2)（品質レビューの P2 の 3、統合担当の決め 2026-11-22）: 府県報の 03 が 1 行の府県に、後着の VPNO50（終了）の後、府県報より新しく VPNO50 より古い全国報が
  // 初めて入ると、府県報の行は全国報の区域に負けて府県の行が消える。外れた報は無いが、全国報の採用で覆ったので replaced。
  it("a first national report that covers the prefecture's last row removes the row as replaced", () => {
    const level3 = (xml: string) => { const from = xml.indexOf("<Body"); return xml.slice(0, from) + xml.slice(from).replace(/<Kind>[\s\S]*?<\/Kind>/, "<Kind><Name>レベル３大雨警報</Name><Code>03</Code><Status>発表</Status></Kind>"); };
    const ended = receive(receive(emptyState(), fukui(level3)).state, decodeFixture("18_00_01_260830_VPNO50_switch", "VPNO50", (xml) => xml, `rl-uw-${++serial}`)).state;
    const late = decodeFixture("weather-alert-kind-area/synthetic-vpws50-change-density-before", "VPWS50", (xml) => atTime(bodyWarning(xml), "2026-08-30T10:00:00+09:00")
      .replace(/(<Control>[\s\S]*?<DateTime>)[^<]*/, "$12026-08-30T01:00:00Z").replace(/<Code>18(\d{5})<\/Code>/g, "<Code>19$1</Code>")
      .replace("</Warning></Body>", "</Warning><Warning type=\"気象警報・注意報（府県予報区等）\"><Item><Kind><Name>レベル５大雨特別警報</Name><Code>33</Code><Status>発表</Status></Kind>"
        + "<Area><Name>福井県</Name><Code>180000</Code></Area></Item></Warning></Body>"), `rl-uw-${++serial}`);
    expect(removals(receive(ended, late))).toEqual([["normal/area/18", "replaced", "area"]]);
  });
});

// 契約境界 P4-RL-AC02 (2)・AC03 (5)（統合担当の規則 2026-11-22、発注 2 の 3 巡目）: 府県の行の語は、消える前に出ていた行ごとに、行の報が変わったならその原因、
// 変わっていないなら行を負かした報の原因で決め、2 語以上に分かれたら mixed（作者裁定 2026-11-22 A）。表（外れる報・覆う報の原因の語）の欄ごとに 1 本。
describe("P4-RL-AC02 (2) contractBoundary: a U-W prefecture row is named from the rows shown before", () => {
  const FUKUI = "18_00_01_260830_VPWW55_fukui_L5", PREF = "気象警報・注意報（府県予報区等）", PRIMARY = "気象警報・注意報（一次細分区域等）";
  type Item = readonly [type: string, code: string | null, area: string];
  let serial = 0;
  const T = (hhmm: string) => `2026-08-30T${hhmm}:00+09:00`;
  // 福井の fixture の Head を借りて、報時刻・官署・Body の区域と Code を書き換える（Code が null の行は「発表警報・注意報はなし」）。
  const report = (headType: string, office: string, at: string, items: readonly Item[], operation: Operation = "normal", control = at) => decodeFixture(FUKUI, headType, (xml) => {
    const groups = new Map<string, string[]>();
    for (const [type, code, area] of items) groups.set(type, [...groups.get(type) ?? [], `<Item><Kind>${code == null ? "" : `<Name>警報${code}</Name><Code>${code}</Code>`}`
      + `<Status>${code == null ? "発表警報・注意報はなし" : "発表"}</Status></Kind><Area><Name>区域${area}</Name><Code>${area}</Code></Area></Item>`]);
    const body = [...groups].map(([type, list]) => `<Warning type="${type}">${list.join("")}</Warning>`).join("");
    const timed = xml.replace(/(<Control>[\s\S]*?<DateTime>)[^<]*/, `$1${new Date(Date.parse(control)).toISOString()}`).replace(/<ReportDateTime>[^<]*/, `<ReportDateTime>${at}`)
      .replace(/<EditorialOffice>[^<]*/, `<EditorialOffice>${office}`).replace(/<Body([^>]*)>[\s\S]*<\/Body>/, items.length === 0 ? "<Body/>" : `<Body$1>${body}</Body>`);
    return withOperation(items.length === 0 ? timed.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>") : timed, operation);
  }, `rl-uw3-${++serial}`);
  const national = (at: string, items: readonly Item[], office = "気象庁本庁", operation: Operation = "normal", control = at) => report("VPWS50", office, at, items, operation, control);
  const fukui = (at: string, items: readonly Item[], office = "福井地方気象台", operation: Operation = "normal") => report("VPWW55", office, at, items, operation);
  const run = (...materials: DecodedMaterial[]) => materials.reduce<ReturnType<typeof receive> | null>((step, material) => receive(step?.state ?? emptyState(), material), null)!;
  const row = (step: ReturnType<typeof receive>, subject = "normal/area/18") => {
    const change = step.displayChanges.find((item) => item.subject === subject);
    return change == null ? null : change.after == null ? change.removal : change.departed ?? [];
  };
  const switchVpno50 = () => decodeFixture("18_00_01_260830_VPNO50_switch", "VPNO50", (xml) => xml, `rl-uw3-${++serial}`);

  it("cancel with a version to restore, outgoing: the restored national has no row in the prefecture → cancelled", () => {
    expect(row(run(national(T("06:00"), [[PREF, "03", "170000"]]), national(T("06:10"), [[PREF, "03", "180000"]]), national(T("06:20"), [])))).toBe("cancelled");
  });

  // ヘルツの 2 巡目の (b): 全国報 B の取消で前の版 A に戻り、A の区域（VPNO50 の終了で 33 が外れて空）が府県の報の行を覆う。
  it("cancel with a version to restore, covering (national, S4.5): the restored national covers the partial's last row → cancelled", () => {
    expect(row(run(national(T("10:00"), [[PREF, "33", "180000"], [PREF, "03", "190000"]]), fukui(T("09:00"), [[PREF, "03", "180000"]]),
      national(T("10:30"), [[PREF, "03", "190000"]]), switchVpno50(), national(T("10:40"), [])))).toBe("cancelled");
  });

  it("cancel with a version to restore, covering (prefectural, S5): the restored 'none' version drops the national row → cancelled", () => {
    const steps = [national(T("06:00"), [[PREF, "03", "180000"]]), fukui(T("07:00"), [[PREF, null, "180000"]]), fukui(T("07:10"), [[PREF, "03", "170000"]]), fukui(T("07:20"), [])];
    expect([row(run(...steps.slice(0, 2))), row(run(...steps))]).toEqual(["replaced", "cancelled"]);
  });

  it("national replacement, outgoing: the displaced national's rows leave with it → replaced", () => {
    expect(row(run(national(T("06:00"), [[PREF, "03", "180000"]]), national(T("06:10"), [[PREF, "03", "190000"]], "大阪管区気象台")))).toBe("replaced");
  });

  it("national replacement, covering: the new national covers a partial row and the row stays with departed replaced", () => {
    expect(row(run(national(T("06:00"), [[PREF, "03", "190000"]]), fukui(T("05:00"), [[PREF, "10", "180000"]]),
      national(T("06:10"), [[PREF, "03", "180000"]], "大阪管区気象台")))).toEqual(["replaced"]);
  });

  it("report update, covering: a national update (departed) and a prefectural 'none' update (S2, removal) are replaced", () => {
    expect([
      row(run(national(T("06:00"), [[PREF, "03", "190000"]]), fukui(T("05:00"), [[PREF, "10", "180000"]]), national(T("06:10"), [[PREF, "03", "180000"]]))),
      row(run(national(T("06:00"), [[PREF, "03", "180000"]]), fukui(T("07:00"), [[PREF, "03", "170000"]]), fukui(T("07:10"), [[PREF, null, "180000"]]))),
    ]).toEqual([["replaced"], "replaced"]);
  });

  it("first adoption, covering (S1): a first prefectural 'none' report drops the national row → replaced", () => {
    expect(row(run(national(T("06:00"), [[PREF, "03", "180000"]]), fukui(T("07:00"), [[PREF, null, "180000"]])))).toBe("replaced");
  });

  // S3: 件数の退去（最古の府県報 E の行が出ていた）と、福井の初報 C の「なし」が全国報 N の行を外す受理が重なる。行ごとの語が evicted と replaced に分かれる。
  const drills = (eItems: readonly Item[]) => [national(T("06:00"), [[PREF, "03", "180000"]], "気象庁本庁", "training"), fukui(T("03:00"), eItems, "官署E", "training"),
    ...Array.from({ length: 63 }, (_, index) => fukui(T(`0${4 + Math.floor(index / 60)}:${String(index % 60).padStart(2, "0")}`), [[PREF, "20", "010000"]], `官署${String(index + 1).padStart(2, "0")}`, "training")),
    fukui(T("07:30"), [[PREF, null, "180000"]], "福井地方気象台", "training")];
  it("count eviction overlapping a new report's covering (S3) is mixed — author's ruling 2026-11-22 A", () => {
    const step = run(...drills([[PRIMARY, "03", "180010"]]));
    expect([row(step, "training/area/18"), step.state.partials.some((item) => item.office === "官署E")]).toEqual(["mixed", false]);
  });

  // 見分ける試し: 府県に区域を持つ E が同じ step で退去されても、E の行は N に負けて出ていなかったので、行は C の変化だけで消える（evicted を混ぜない）。
  it("a report evicted in the same step whose rows were not shown does not mix in: the row is replaced", () => {
    expect(row(run(...drills([[PREF, "03", "180000"]])), "training/area/18")).toBe("replaced");
  });

  // ヘルツの再レビューの P2（作者裁定 2026-11-22 16:17 A）: 全国報 N が Control の時刻だけ進んだ更新で公開の area を使い回しても、行は今の N の出どころを持つ。
  // 無いと、後で X の「なし」が N の行を外したとき、負かした報の判定が旧 N の source で全国報の分岐を通らず unknown になる。
  it("a national update that only moves Control keeps the row's rows on the current national, so a later 'none' is replaced", () => {
    expect(row(run(national(T("10:00"), [[PREF, "03", "180000"]]), fukui(T("11:00"), [[PRIMARY, "03", "180010"]]),
      national(T("10:00"), [[PREF, "03", "180000"]], "気象庁本庁", "normal", T("10:01")), fukui(T("12:00"), [[PREF, null, "180000"]])))).toBe("replaced");
  });

  // 規則 2（作者裁定 2026-11-22 16:17 A）: 既知の違う 2 語が揃えば語の付かない行が混ざっても mixed、既知 1 語と語なしは unknown。
  it("known two words with a row without a word are mixed; one known word with it stays unknown", () => {
    const office = (name: string, area: string) => ({ ...snapshot("normal", "VPWW55", name, "2026-08-30T10:00:00+09:00", name),
      phenomena: { [JSON.stringify(["VPWW55", "partial", name, PREF, area])]: [{ status: "発表", code: "03", name: "警報03" }] } });
    const shown = [office("官署A", "180000"), office("官署B", "180010"), office("官署C", "180020")];
    const before: WeatherCurrentUnitState = { ...emptyState(), partials: shown }, after = emptyState();
    const gone = (...causes: ("evicted" | "replaced" | undefined)[]) => areaCauses(before, after, "normal", "18",
      causes.map((cause, index) => ({ before: shown[index], after: null, cause }))).removal;
    expect([gone("evicted", "replaced", undefined), gone("evicted", undefined)]).toEqual(["mixed", "unknown"]);
  });

  it("byte eviction and capacity unavailable remove the prefecture row as evicted", () => {
    const cells = (family: string, scope: "national" | "partial", office: string) => ({ [JSON.stringify([family, scope, office, PREF, "180000"])]: [{ status: "発表", code: "03", name: "警報03" }] });
    const envelopeSize = (value: WeatherCurrentUnitState) => serializedEnvelope({ schemaVersion: value.schemaVersion, unit: "U-W", generation: value.persistence.currentGeneration, capturedAt: NOW, payload: weatherCurrentUnitCodec.encode(value), sha256: "0".repeat(64) }).byteLength;
    // byte: training の府県報が器を占め、normal の受理で退去される。
    const drill = snapshot("training", "VPWW55", "官署D", "2026-08-30T05:00:00+09:00", "drill");
    const withDrill = (padding: string): WeatherCurrentUnitState => ({ ...emptyState(), partials: [{ ...drill, phenomena: { ...cells("VPWW55", "partial", "官署D"), padding } }] });
    const byBytes = receive(withDrill("x".repeat(LIMIT - envelopeSize(withDrill("")) - 100)), fukui(T("07:00"), [[PREF, "03", "170000"]]));
    // 容量の unavailable: P3-CC-T11 と同じ器の際で、前の版の全国報（府県 18 に行）が lastKnown に移る。
    const current = snapshot("normal", "VPWW55", "福井地方気象台", "2026-09-06T10:00:00+09:00", "current");
    const previous = { ...snapshot("normal", "VPWS50", "気象庁本庁", "2019-01-01T00:00:00+09:00", "previous"), phenomena: { ...cells("VPWS50", "national", "気象庁本庁"), padding: "x".repeat(2_000) } };
    const base: WeatherCurrentUnitState = { ...emptyState(), national: { normal: previous }, partials: [{ ...current, phenomena: { padding: "" } }] };
    const margin = 62 + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES + UNREADABLE_CARDS_MAX_BYTES + 100_000 + admissionExtra("normal/VPWS50/気象庁本庁");
    const byUnavailable = receive({ ...base, partials: [{ ...current, phenomena: { padding: "x".repeat(LIMIT - envelopeSize(base) - margin) } }] }, decodeFixture("15_18_01_250630_VPWS50", "VPWS50"));
    expect([row(byBytes, "training/area/18"), row(byUnavailable), byUnavailable.state.unavailable.map((item) => item.reason)]).toEqual(["evicted", "evicted", ["capacityExceeded"]]);
  });
});

// P3-UW-VPNO50-KINDS-001: 府県予報区等の Item の Kind は発表中の特別警報の種類数だけ出る（気象特別警報報知の解説資料、公式サンプル 62_02_01 は 4 つ）。
describe("VPNO50 prefecture items with several kinds (P3-UW-VPNO50-KINDS-001)", () => {
  const PREF_INFO = /<Information type="気象特別警報報知（府県予報区等）">[\s\S]*?<\/Information>/;
  const NAMES: Record<string, string> = { "00": "解除", "33": "大雨特別警報", "35": "暴風特別警報", "37": "波浪特別警報", "38": "高潮特別警報" };
  const kinds = (codes: readonly string[]) => codes.map((code) => `<Kind><Name>${NAMES[code]}</Name><Code>${code}</Code></Kind>`).join("");
  // 府県予報区等の Information の中だけを書き換え、それ以外の XML が同じで、書き換えが当たったことを確かめる。
  const inPrefecture = (change: (information: string) => string) => (xml: string) => {
    const changed = xml.replace(PREF_INFO, change);
    expect([changed !== xml, changed.replace(PREF_INFO, "")]).toEqual([true, xml.replace(PREF_INFO, "")]);
    return changed;
  };
  const withKinds = (codes: readonly string[]) => inPrefecture((information) => information.replace(/<Kind>[\s\S]*?<\/Kind>/, kinds(codes)));
  const withOtherItem = (codes: readonly string[]) => inPrefecture((information) => information.replace("</Information>",
    `<Item>${kinds(codes)}<Areas codeType="気象情報／府県予報区・細分区域等"><Area><Name>石川県</Name><Code>170000</Code></Area></Areas></Item></Information>`));
  let serial = 0;
  const vpno50 = (file: "issue" | "switch", transform: (xml: string) => string) =>
    decodeFixture(`18_00_01_260830_VPNO50_${file}`, "VPNO50", transform, `vk-${++serial}`);
  const at1200 = (xml: string) => xml.replace(/2026-08-30T10:57:00\+09:00/g, "2026-08-30T12:00:00+09:00");

  // P3-VK-T01（実不具合の再発防止、読み通しの N-02）
  it("accepts a non-ending report whose prefecture item has two or four kinds without changing state", () => {
    for (const codes of [["33", "35"], ["33", "35", "37", "38"]]) {
      const step = receive(emptyState(), vpno50("issue", withKinds(codes)));
      expect([step.decisions[0], step.state.freshness]).toMatchObject([{ decision: "unchanged", reason: "noChange" }, []]);
    }
    const ended = receive(emptyState(), vpno50("switch", (xml) => xml)).state;
    const later = receive(ended, vpno50("issue", (xml) => withKinds(["33", "35"])(at1200(xml))));
    expect(later.decisions[0]).toMatchObject({ decision: "unchanged", reason: "noChange" });
    expect([later.state.freshness.length, toWeatherCurrentView(later.state).freshnessSuspectCount]).toEqual([ended.freshness.length, 0]);
  });

  // P3-VK-T02（契約境界: 00 は単独・同じ Code は重ねない・判定は府県予報区等の Item ごと）
  it("rejects 00 beside another kind in either order and a repeated code, judging each prefecture item on its own", () => {
    const state = emptyState();
    for (const [file, codes] of [["switch", ["00", "33"]], ["switch", ["33", "00"]], ["issue", ["33", "33"]]] as const) {
      const step = receive(state, vpno50(file, withKinds(codes)));
      expect(step.decisions[0]).toMatchObject({ decision: "rejected", reason: "requiredStructureInvalid" });
      expect(step.state.tombstones).toBe(state.tombstones);
    }
    const mixed = receive(state, vpno50("switch", withOtherItem(["33", "35"])));
    expect(mixed.decisions[0].decision).toBe("changed");
    expect(mixed.state.tombstones.flatMap((item) => item.affectedScope).map((token) => (JSON.parse(token) as string[]).at(-1))).toEqual(["180000"]);
    expect(receive(state, vpno50("issue", withOtherItem(["33"]))).decisions[0]).toMatchObject({ decision: "unchanged", reason: "noChange" });
  });
});

// P4-UW-READBACK-001（構造的欠陥台帳 143）: 墓標・freshness・unavailable も、保存の読み戻しで確かめた欄から組み立てる。
describe("P4-UWRB 墓標・freshness・unavailable の読み戻しの組み立て", () => {
  it("P4-UWRB-T01 acceptance / AC01 (1)〜(3): P2-A5-T04 の 4 本の報で組んだ墓標・freshness・unavailable の 11 か所に型の外の欄を足して読み戻し、encode し直した byte が元の正規形と同じ", () => {
    const vpww57 = "15_16_02_251222_VPWW57";
    const first = receive(emptyState(), decodeFixture(vpww57, "VPWW57")).state;
    const newer = receive(first, decodeFixture(vpww57, "VPWW57", (xml) => replaceBodyStatus(atTime(xml, "2020-06-22T23:01:00+09:00"), "未知"), "newer-invalid"), 1).state;
    const unknown = receive(newer, decodeFixture(vpww57, "VPWW57", (xml) => atTime(xml, "2030-02-30T23:01:00+09:00"), "invalid-time")).state;
    const state = receive(unknown, decodeFixture(vpww57, "VPWW57", (xml) => cancellation(xml, "2020-06-22T23:03:00+09:00"), "no-history")).state;
    expect([state.tombstones.length, state.freshness.map((item) => [item.revisionOrder, item.currentSource != null, item.suspectedSource != null]),
      state.unavailable.map((item) => [item.reason, item.source != null, item.lastKnown != null])])
      .toEqual([1, [["unknown", true, true]], [["historyUnavailable", true, true]]]);
    const before = JSON.stringify(weatherCurrentUnitCodec.encode(state));
    const wire = JSON.parse(before);
    const [tombstone] = wire.tombstones, [freshness] = wire.freshness, [unavailable] = wire.unavailable;
    for (const item of [tombstone, tombstone.source, freshness, freshness.target, freshness.candidateSource, freshness.currentSource, freshness.suspectedSource,
      unavailable, unavailable.source, unavailable.lastKnown, unavailable.lastKnown.source]) item.note = "x";
    const decoded = weatherCurrentUnitCodec.decode(wire);
    expect(decoded.kind === "restored" && JSON.stringify(weatherCurrentUnitCodec.encode(decoded.state))).toBe(before);
  });
});
