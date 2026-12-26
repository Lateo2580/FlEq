import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import type { DecodedMaterial, Operation } from "../../contracts/p1-parser-boundary.types";
import type { NotificationDeliveryState } from "../../contracts/p2-notification-delivery.types";
import type { EewInput, EewNoticeMark, EewUnitState, EewUnitStep } from "../../contracts/p2-eew-unit.types";
import corpus from "../../tools/corpus/sequences.json";
import manifest from "../../tools/corpus/manifest.json";
import { CheckpointCoordinator, INPUT_BOUNDARY_MAX_BYTES, LOSS_TALLY_MAX_BYTES, UNREADABLE_CARDS_MAX_BYTES } from "../../src/checkpoint/checkpoint";
import type { CheckpointFileSystem, WritableCheckpoint } from "../../src/checkpoint/checkpoint";
import type { DiagnosticFileSystem } from "../../src/checkpoint/persistent-diagnostic-sink";
import { decodeMaterial } from "../../src/decode-material/decode-material";
import { ingestXmlData } from "../../src/ingress/ingress";
import { deliveryGrowth } from "../../src/notification-delivery/delivery-growth";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { initialUnits, intentUpdateOwner, receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { eewUnitCodec, reduceEewUnit, toEewView } from "../../src/units/eew/eew-unit";
import { freshState } from "../../src/units/notice-mark";
import { fixtureDriver, recordingNotificationAdapter } from "../checkpoint-shutdown/runtime-fixture";
import { callsWith } from "../unit-table/linked-calls";
import { envelope, harnessedRoot, park, startHarness, submit } from "../execution-split/owner-harness";
import { inputIdOf } from "../snapshot-sse/projection-fixture";
import type { Harness } from "../execution-split/owner-harness";

const BASE_TIME = 1_713_363_299_001;

function emptyState(): EewUnitState {
  return initialUnits["U-E"];
}

function decodeFixture(file: string, headType: "VXSE43" | "VXSE44" | "VXSE45",
  transform: (xml: string) => string = (xml) => xml, inputId = file): DecodedMaterial {
  const body = Buffer.from(transform(readFileSync(`test/fixtures/${file}.xml`, "utf8")));
  const entered = ingestXmlData({ inputId: inputIdOf(inputId), inputSequence: 1, receivedAt: BASE_TIME,
    origin: "replay", kind: "replay", body, headType });
  if (entered.kind !== "accepted") throw new Error(entered.diagnostic.reason);
  const decoded = decodeMaterial(entered.item);
  if (decoded.kind !== "decoded") throw new Error(decoded.diagnostic.reason);
  return decoded.material;
}

// P3-VM-AC03: 本文を変えて作る後の報は、後の送信として Control/DateTime を進める（新旧は Control/DateTime で決まり、
// 同じ時刻・同じ Serial で中身の違う報は未確認になる）。Control/DateTime は XML の最初の DateTime。
function sentLater(xml: string, seconds = 1): string {
  return xml.replace(/<DateTime>([^<]*)<\/DateTime>/, (_, at: string) =>
    `<DateTime>${new Date(Date.parse(at) + seconds * 1000).toISOString()}</DateTime>`);
}

function clock(wallTimeMs: number, monotonicMs = 0) {
  return { wallTimeMs, monotonicMs };
}

function receive(state: EewUnitState, material: DecodedMaterial, nowMs = BASE_TIME) {
  return reduceEewUnit(state, { kind: "receive", material, clock: clock(nowMs) });
}

function withOperation(xml: string, operation: Operation): string {
  return xml.replace("<Status>通常</Status>", `<Status>${{ normal: "通常", training: "訓練", test: "試験" }[operation]}</Status>`);
}

function pendingIntent(subject = "normal/VXSE43/20240417231454", createdAt = BASE_TIME): EewUnitState["intents"][number] {
  const [operation, family] = subject.split("/");
  if (operation !== "normal" && operation !== "training" && operation !== "test") throw new Error("invalid operation");
  const channel = operation === "normal" ? "sound" : "desktop";
  return {
    id: `U-E:${subject}:${createdAt}:${channel}`, unit: "U-E", subject, operation,
    source: { inputId: "intent-source", origin: "replay", operation, family, subject,
      reportDateTimeRaw: "2024-04-17T23:14:59+09:00", controlDateTimeRaw: "2024-04-17T14:14:59Z", serialRaw: "1", infoTypeRaw: "発表" },
    transition: "activated", channel, payload: { domain: "earthquake-eew", level: "warning", title: "緊急地震速報（予報）", body: "予報" },
    createdAt, expiresAt: createdAt + 15_000, nextAttemptAt: createdAt,
    attempts: 0, configRevision: "test", disposition: "pending", ...freshState("U-E", operation),
  };
}

class MemoryCheckpointFileSystem implements CheckpointFileSystem {
  readonly files = new Map<string, Uint8Array>();
  failWrite = false;
  // Holds a write open: an input's save starts at once (P3-UWR-AC03), so a test that looks at the save in progress
  // gates it before the input (AC10(7)).
  writeGate: Promise<void> | null = null;
  unlinkSync(path: string): void { this.files.delete(path); }
  readFile(path: string): Uint8Array | null { return this.files.get(path) ?? null; }
  async mkdir(): Promise<void> {}
  async open(path: string): Promise<WritableCheckpoint> {
    let bytes = new Uint8Array();
    return {
      write: async (value) => {
        await park(this.writeGate);
        if (this.failWrite) throw new Error("injected write failure");
        bytes = value.slice();
      },
      sync: async () => {},
      close: async () => { this.files.set(path, bytes); },
    };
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
  async appendFile(path: string, data: string): Promise<void> {
    this.filesByPath.set(path, (this.filesByPath.get(path) ?? "") + data);
  }
  async readLastByte(path: string): Promise<number | null> { return Buffer.from(this.filesByPath.get(path) ?? "").at(-1) ?? null; }
  async writeFile(path: string, data: string): Promise<void> { this.filesByPath.set(path, data); }
  async rename(from: string, to: string): Promise<void> {
    this.filesByPath.set(to, this.filesByPath.get(from) ?? ""); this.filesByPath.delete(from);
  }
  async readFile(path: string): Promise<string> { return this.filesByPath.get(path) ?? ""; }
  async files(): Promise<readonly { name: string; size: number; mtimeMs: number }[]> { return []; }
  async unlink(path: string): Promise<void> { this.filesByPath.delete(path); }
}

function config() {
  return { appName: "fleq-p2", stateDirectory: "eew-state", legacyAppName: "fleq",
    legacyStateDirectory: "legacy-state", diagnosticDirectory: "eew-diagnostics" } as const;
}

describe("P2 EEW unit", () => {
  it("P2-A4-T11 contractBoundary / AC11: accepted notices replace pending by event and keep operation separate", () => {
    const first = decodeFixture("37_01_01_240613_VXSE43", "VXSE43");
    const second = decodeFixture("37_01_02_240613_VXSE43", "VXSE43");
    const cancelled = decodeFixture("37_01_03_240613_VXSE43", "VXSE43");
    const initial = receive(emptyState(), first);
    expect(initial.intents).toHaveLength(2);
    expect(initial.intents.map((item) => item.channel)).toEqual(["desktop", "sound"]);
    expect(initial.intents[0].payload).toMatchObject({ domain: "earthquake-eew", level: "critical",
      title: "緊急地震速報（警報）" });
    expect(initial.intents[0].payload.body).toContain("M5.8");
    const continued = receive(initial.state, second);
    expect(continued.intents).toHaveLength(2);
    expect(continued.intents[0].payload.body).toMatch(/^続報: /);
    expect(continued.state.intents).toEqual(continued.intents);
    const ending = receive(continued.state, cancelled);
    expect(ending.intents).toHaveLength(0);
    expect(ending.state.intents).toEqual([]);
    const training = receive(ending.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43",
      (xml) => withOperation(xml, "training")));
    expect(training.intents).toHaveLength(1);
    expect(training.intents[0]).toMatchObject({ operation: "training", channel: "desktop",
      payload: { title: "【訓練】緊急地震速報（警報）" } });
    expect(training.intents[0].payload.body).toContain("訓練の電文です。");
    expect(training.state.intents.filter((item) => item.operation === "normal")).toEqual([]);
    const cross = receive(initial.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE45"));
    expect(cross.intents).toEqual([]);
    expect(cross.state.notices[0].vxse45Accepted).toBe(true);
    expect(receive(cross.state, second).intents).toEqual([]);
    const crossCancel = receive(cross.state, cancelled);
    expect(crossCancel.intents).toEqual([]);
    expect(crossCancel.state.intents).toEqual([]);
    const forecast = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE45", (xml) =>
      xml.replace(/<Code>31<\/Code>/g, "<Code>30</Code>").replace(/<Code>1[0-9]<\/Code>/g, "<Code>00</Code>")));
    expect(forecast.intents[0].payload.level).toBe("warning");
    expect(forecast.state.current[0]).toMatchObject({ eventId: "20240417231454", warningClass: "forecast" });
    const upgraded = receive(forecast.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE45", (xml) =>
      sentLater(xml.replace(/<Code>31<\/Code>/g, "<Code>30</Code>").replace(/<Code>1[0-9]<\/Code>/g, "<Code>13</Code>"))));
    expect(upgraded.intents).toHaveLength(2);
    expect(upgraded.intents[0].payload).toMatchObject({ level: "critical", title: "緊急地震速報（警報）" });
    expect(upgraded.state.current[0].warningClass).toBe("warning");
    expect(upgraded.state.current[0].prediction).toEqual(forecast.state.current[0].prediction);
    expect(upgraded.outcomes[0]).toMatchObject({ change: "semantic", subjects: [{ facts: {
      eventId: "20240417231454", warningClass: "warning" } }] });
    expect(upgraded.displayChanges[0]).toMatchObject({ before: { current: { warningClass: "forecast" } },
      after: { current: { warningClass: "warning" } } });
    expect(upgraded.state.contentRevision).toBe(forecast.state.contentRevision + 1);
  });

  it("P2-A4-T11 regression / payloadRules: preserves forecast bounds and unknown magnitude in the notice body", () => {
    for (const [to, label] of [["6+", "5弱〜6強"], ["over", "5弱程度以上"], [null, "5弱"]] as const) {
      const material = decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml
        .replace(/<From>[^<]*<\/From>/g, "<From>5-</From>")
        .replace(/<To>[^<]*<\/To>/g, to == null ? "" : `<To>${to}</To>`)
        .replace(/<jmx_eb:Magnitude[^>]*>[^<]*<\/jmx_eb:Magnitude>/,
          "<jmx_eb:Magnitude>NaN</jmx_eb:Magnitude>"));
      const step = receive(emptyState(), material);
      expect(step.intents).toHaveLength(2);
      expect(step.intents[0].payload.body).toBe(`最大予測震度${label} / 四国 九州 中国で強い揺れ / 豊後水道 M不明`);
      expect(step.intents[1].payload).toEqual(step.intents[0].payload);
    }
    const qualitative = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml
      .replace(/<ForecastInt>[\s\S]*?<\/ForecastInt>/g, '<ForecastInt condition="5弱以上未入電"/>')));
    expect(qualitative.intents[0].payload.body).toBe("最大予測震度5弱以上未入電 / 四国 九州 中国で強い揺れ / 豊後水道 M5.8");
    expect(qualitative.intents[1].payload).toEqual(qualitative.intents[0].payload);
    const conflict = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml
      .replace(/<ForecastInt>[\s\S]*?<\/ForecastInt>/g, '<ForecastInt condition="不明" description="5弱以上未入電"/>')));
    expect(conflict.intents[0].payload.body).toBe("最大予測震度不明 / 四国 九州 中国で強い揺れ / 豊後水道 M5.8");
    expect(conflict.intents[1].payload).toEqual(conflict.intents[0].payload);
    const unknown = receive(qualitative.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) => xml
      .replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")
      .replace(/<ForecastInt>[\s\S]*?<\/ForecastInt>/g, "<ForecastInt><From>不明</From><To>不明</To></ForecastInt>")));
    expect(unknown.state.current[0].prediction.areas.some((area) => area.intensity.condition === "既に主要動到達と推測")).toBe(true);
    expect(unknown.intents[0].payload.body).toBe("訂正: 最大予測震度不明 / 四国 九州 中国で強い揺れ / 豊後水道 M6.6");
    expect(unknown.intents[1].payload).toEqual(unknown.intents[0].payload);
  });

  it("P2-A4-T11 contractBoundary / AC11: correction and final report replace the prior channel pair", () => {
    const first = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    const correction = receive(first.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43",
      (xml) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")));
    expect(correction.intents).toHaveLength(2);
    expect(correction.intents[0].payload).toMatchObject({ title: "[訂正] 緊急地震速報（警報）" });
    expect(correction.intents[0].payload.body).toContain("訂正: ");
    expect(correction.state.intents).toEqual(correction.intents);
    const final = receive(correction.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43",
      (xml) => sentLater(xml.replace("</Body>", "<NextAdvisory>最終報</NextAdvisory></Body>"))));
    expect(final.intents).toHaveLength(2);
    expect(final.intents[0].transition).toBe("released");
    expect(final.state.intents).toEqual(final.intents);
  });

  it("P2-A4-T11 contractBoundary / R35: cancellation follows attempted or unknown delivery evidence", () => {
    const first = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    const cancelled = decodeFixture("37_01_03_240613_VXSE43", "VXSE43");
    const silent = receive(first.state, cancelled);
    expect(silent.intents).toEqual([]);
    expect(silent.state.intents).toEqual([]);
    // P3-NL-AC02 (3): 試行の開始（lastAttempt started の採用）で unknown。
    const selected = reduceEewUnit(first.state, { kind: "intentUpdate", clock: clock(BASE_TIME),
      intentUpdate: { ...first.intents[0], attempts: 1, nextAttemptAt: BASE_TIME, disposition: "pending", lastAttempt: "started", lossReason: null } });
    expect(selected.state.notices[0].deliveryEvidence).toBe("unknown");
    expect(receive(selected.state, cancelled).intents).toHaveLength(2);
    const delivered = reduceEewUnit(selected.state, { kind: "intentUpdate", clock: clock(BASE_TIME),
      intentUpdate: selected.state.intents.map((item) => ({ ...item, attempts: 1,
        nextAttemptAt: BASE_TIME, disposition: "delivered" as const, lossReason: null })) });
    // P3-NL-AC04 (6)・AC08: 印は保存して復元で作り直さない。started の pending だけが復元で unknown になり、試行の無い pending は unattempted のまま。
    for (const [saved, evidence, notifies] of [[first.state, "unattempted", false], [selected.state, "unknown", true],
      [delivered.state, "unknown", true]] as const) {
      const restored = reduceEewUnit(emptyState(), { kind: "restore", persisted: eewUnitCodec.encode(saved), clock: clock(BASE_TIME) });
      expect(restored.state.notices[0]).toMatchObject({ deliveryEvidence: evidence, firstReportNotified: true });
      const continued = receive(restored.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43"));
      expect(continued.state.notices[0].deliveryEvidence).toBe(evidence);
      expect(receive(continued.state, cancelled).intents).toHaveLength(notifies ? 2 : 0);
    }
    // P3-NL-AC04 (3)(5): 取消を採った印は復元の後も手元の版になり、同じ取消の再送は stale。
    const restoredSilent = reduceEewUnit(emptyState(), { kind: "restore", persisted: eewUnitCodec.encode(silent.state), clock: clock(BASE_TIME) });
    expect(receive(restoredSilent.state, cancelled).decisions[0]).toMatchObject({ decision: "unchanged", reason: "stale" });

    // (a) P3-NL-AC04 (6): 終端の intent を外しても印が証拠を持ち越す。印も無い空の checkpoint は配送しなかった証明にならない。
    const cleared = reduceEewUnit(delivered.state, { kind: "deadline", clock: clock(BASE_TIME + 15_001) });
    expect(eewUnitCodec.encode(cleared.state)).toMatchObject({ intents: [], notices: [{ deliveryEvidence: "unknown" }] });
    const savedEmpty = { schemaVersion: "p2-eew-unit-v5" as const, intents: [], notices: [], unreadableNotices: [] };
    const restarted = reduceEewUnit(emptyState(), { kind: "restore", persisted: savedEmpty, clock: clock(BASE_TIME + 16_000) });
    expect(restarted.state.evidenceUnknownUntil).toBe(BASE_TIME + 616_000);
    const afterRestart = receive(restarted.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43"), BASE_TIME + 16_001);
    expect(afterRestart.state.notices[0].deliveryEvidence).toBe("unknown");
    expect(receive(afterRestart.state, cancelled, BASE_TIME + 16_002).intents).toHaveLength(2);
    // K6（P3-LIFE-AC10）: 報時刻を時計へ寄せる（23:15:10 のままだと horizon 外の新規 subject で stale になる）。取消（23:17:00）より前に置く。
    const atBoundary = receive(restarted.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) => xml
      .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, "<ReportDateTime>2024-04-17T23:16:00+09:00</ReportDateTime>")), BASE_TIME + 616_000);
    expect(atBoundary.state.notices[0].deliveryEvidence).toBe("unattempted");
    expect(receive(atBoundary.state, cancelled, BASE_TIME + 616_001).intents).toEqual([]);

    // (b) Evict the last owner of a delivered training event at the real 512-subject boundary.
    const training = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => withOperation(xml, "training")));
    const sent = reduceEewUnit(training.state, { kind: "intentUpdate", clock: clock(BASE_TIME),
      intentUpdate: { ...training.intents[0], attempts: 1, nextAttemptAt: BASE_TIME, disposition: "delivered", lossReason: null } });
    const owner = sent.state.current[0];
    const gate = sent.state.gates[0];
    const fillerSubjects = Array.from({ length: 511 }, (_, index) => `training/VXSE43/${String(index).padStart(14, "0")}`);
    const crowded: EewUnitState = { ...sent.state,
      current: [owner, ...fillerSubjects.map((subject) => ({ ...owner, subject,
        source: { ...owner.source, subject, reportDateTimeRaw: "2024-04-18T00:00:00Z" } }))],
      gates: [gate, ...fillerSubjects.map((subject) => ({ ...gate, subject,
        source: { ...gate.source, subject, reportDateTimeRaw: "2024-04-18T00:00:00Z" } }))],
    };
    const evicted = receive(crowded, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"), BASE_TIME + 1_000);
    expect(evicted.state.gates.some((item) => item.subject === owner.subject)).toBe(false);
    // P3-NL-AC04 (6): 印は gate の退去に縛られず証拠を持ち越すので、evidenceUnknownUntil を延ばさない。
    expect(evicted.state.notices.find((item) => item.operation === "training")?.deliveryEvidence).toBe("unknown");
    expect(evicted.state.evidenceUnknownUntil ?? 0).toBe(0);
    const expired = reduceEewUnit(evicted.state, { kind: "deadline", clock: clock(BASE_TIME + 16_001) });
    expect(expired.state.intents.filter((item) => item.operation === "training")).toEqual([]);
    const afterEviction = receive(expired.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43",
      (xml) => withOperation(xml, "training")), BASE_TIME + 16_002);
    expect(afterEviction.state.notices.find((item) => item.operation === "training")?.deliveryEvidence).toBe("unknown");
    const trainingCancel = receive(afterEviction.state, decodeFixture("37_01_03_240613_VXSE43", "VXSE43",
      (xml) => withOperation(xml, "training")), BASE_TIME + 16_003);
    expect(trainingCancel.intents).toHaveLength(1);
    expect(trainingCancel.intents[0].payload.level).toBe("cancel");
  });

  it("P2-A4-T11 contractBoundary / R36: notified maximum rank never falls back", () => {
    const first = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    const second = receive(first.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43"));
    expect(second.intents).toHaveLength(2);
    expect(second.intents[0].payload).toMatchObject({ level: "critical", title: "緊急地震速報（警報）" });
    expect(second.intents[0].payload.body).toMatch(/^続報: /);
    const trainingFirst = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43",
      (xml) => withOperation(xml, "training")));
    const trainingIncrease = receive(trainingFirst.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43",
      (xml) => withOperation(xml, "training")));
    expect(trainingIncrease.intents).toHaveLength(1);
    expect(trainingIncrease.intents[0].channel).toBe("desktop");
    expect(trainingIncrease.intents[0].payload.body).toMatch(/^続報: 訓練の電文です。/);
    const lower = receive(second.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace("<Serial>1</Serial>", "<Serial>3</Serial>")));
    expect(lower.intents).toEqual([]);
    const rebound = receive(lower.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace("<Serial>2</Serial>", "<Serial>4</Serial>")));
    expect(rebound.intents).toEqual([]);
    // P4-EEX-T01 (2): 鳴らさなかった VXSE43 の 6弱 を「知らせた」と数えない。区域は 3 通とも同じ（区域の増えで鳴らない）。
    const switched = (family: "VXSE43" | "VXSE45", maximum: string, seconds: number, serial: number) => decodeFixture("37_01_01_240613_VXSE43", family, (xml) =>
      sentLater(xml, seconds).replace("<Serial>1</Serial>", `<Serial>${serial}</Serial>`)
        .replace("<ForecastInt><From>5-</From><To>5-</To></ForecastInt>", `<ForecastInt><From>${maximum}</From><To>${maximum}</To></ForecastInt>`));
    const warned45 = receive(emptyState(), switched("VXSE45", "5-", 1, 1), BASE_TIME + 1_000);
    const silent43 = receive(warned45.state, switched("VXSE43", "6-", 6, 1), BASE_TIME + 6_000);
    const raised45 = receive(silent43.state, switched("VXSE45", "6-", 9, 2), BASE_TIME + 9_000);
    expect([warned45, silent43, raised45].map((step) => step.intents.map((item) => [item.channel, item.payload.level])))
      .toEqual([[["desktop", "critical"], ["sound", "critical"]], [], [["desktop", "critical"], ["sound", "critical"]]]);
    expect(raised45.intents[0].payload.body).toMatch(/^続報: /);
  });

  it("P2-A4-T11 contractBoundary / R36: new warning area notifies once", () => {
    const first = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    const added = receive(first.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace("<Serial>1</Serial>", "<Serial>2</Serial>").replaceAll("<Code>622</Code>", "<Code>999</Code>")));
    expect(added.intents).toHaveLength(2);
    expect(added.intents[0].payload.body).toMatch(/^続報: /);
    const originalArea = receive(added.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace("<Serial>1</Serial>", "<Serial>3</Serial>")));
    expect(originalArea.intents).toEqual([]);
    const repeated = receive(originalArea.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace("<Serial>1</Serial>", "<Serial>4</Serial>").replaceAll("<Code>622</Code>", "<Code>999</Code>")));
    expect(repeated.intents).toEqual([]);
    const spaced = receive(repeated.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace("<Serial>1</Serial>", "<Serial>5</Serial>").replaceAll("<Code>622</Code>", "<Code> 999 </Code>")));
    expect(spaced.intents).toEqual([]);
    const unsupported = receive(spaced.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace("<Serial>1</Serial>", "<Serial>6</Serial>").replaceAll("<Code>622</Code>", "<Code>1000</Code>")));
    expect(unsupported.decisions[0].decision).toBe("changed");
    expect(unsupported.intents).toEqual([]);
    // P4-EEX-T01 (1): 揺れの実測から出す警報の番号 19 の区域も、新しく警報に入れば 1 回だけ鳴る。
    const measured = (serial: number) => decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml.replace("<Serial>1</Serial>", `<Serial>${serial}</Serial>`)
      .replaceAll("<Code>622</Code>", "<Code>998</Code>").replace("<Code>11</Code>", "<Code>19</Code>"));
    const measuredFirst = receive(unsupported.state, measured(7));
    expect(measuredFirst.intents.map((item) => [item.channel, item.payload.level])).toEqual([["desktop", "critical"], ["sound", "critical"]]);
    expect(measuredFirst.intents[0].payload.body).toMatch(/^続報: /);
    expect(receive(measuredFirst.state, measured(8)).intents).toEqual([]);
  });

  it("P2-A4-T11 contractBoundary / R36: warning area history is bounded by the 1000 normalized codes", () => {
    const material = decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml.replace(/<Forecast>[\s\S]*?<\/Forecast>/,
      '<Forecast><ForecastInt><From>5-</From><To>5-</To></ForecastInt><Pref><Code>01</Code>'
      + Array.from({ length: 1001 }, (_, index) => `<Area><Code>${String(index).padStart(3, "0")}</Code>`
        + '<Category><Kind><Code>10</Code></Kind></Category><ForecastInt><From>5-</From><To>5-</To></ForecastInt></Area>').join("")
      + '</Pref></Forecast>'));
    const step = receive(emptyState(), material);
    expect(step.intents).toHaveLength(2);
    expect(step.state.current[0].prediction.areas).toHaveLength(1001);
    expect(step.state.notices[0].notifiedWarningAreas).toBe(((1n << 1000n) - 1n).toString(16));
  });

  it("P2-A4-T11 regression / I-09: assumed hypocenter hides magnitude in body and view", () => {
    const assumed = decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace("<Earthquake>", "<Earthquake><Condition>仮定震源要素</Condition>"));
    const byCondition = receive(emptyState(), assumed);
    expect(byCondition.intents[0].payload.body).toBe("最大予測震度5弱 / 四国 九州 中国で強い揺れ / 震源は調査中");
    expect(toEewView(byCondition.state).current[0].isAssumedHypocenter).toBe(true);
    for (const [coordinate, magnitude, reason] of [["+.5+132.4-10000/", "1.0", "9"],
      ["+33.2+132.4-10000/", "1.0", "09"], ["+33.2+132.4-10000/", "1.04", "9"]]) {
      const fallback = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml
        .replace("+33.2+132.4-30000/", coordinate)
        .replace(">5.8</jmx_eb:Magnitude>", `>${magnitude}</jmx_eb:Magnitude>`)
        .replace("<MaxIntChangeReason>0</MaxIntChangeReason>", `<MaxIntChangeReason>${reason}</MaxIntChangeReason>`)));
      expect(fallback.intents[0].payload.body).toBe("最大予測震度5弱 / 四国 九州 中国で強い揺れ / 震源は調査中");
      expect(toEewView(fallback.state).current[0].isAssumedHypocenter).toBe(true);
    }
  });

  it("P2-A4-T11 regression / R37: same-version correction compares original hypocenter and visible magnitude", () => {
    const correction = (transform: (xml: string) => string) => decodeFixture("37_01_01_240613_VXSE43", "VXSE43",
      (xml) => transform(xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")));
    const first = receive(emptyState(), correction((xml) => xml));
    const name = receive(first.state, correction((xml) => sentLater(xml.replace("<Name>豊後水道</Name>", "<Name>別府湾</Name>"))));
    expect(name.intents).toHaveLength(2);
    expect(name.intents[0].payload.body).toContain("別府湾");
    const magnitude = receive(name.state, correction((xml) => sentLater(xml
      .replace("<Name>豊後水道</Name>", "<Name>別府湾</Name>")
      .replace(">5.8</jmx_eb:Magnitude>", ">6.0</jmx_eb:Magnitude>"), 2)));
    expect(magnitude.intents[0].payload.body).toContain("M6.0");
    const assumed = decodeFixture("37_01_01_240613_VXSE43", "VXSE43",
      (xml) => xml.replace("<Earthquake>", "<Earthquake><Condition>仮定震源要素</Condition>"));
    const assumedFirst = receive(emptyState(), assumed);
    const hiddenMagnitude = receive(assumedFirst.state, correction((xml) => xml
      .replace("<Earthquake>", "<Earthquake><Condition>仮定震源要素</Condition>")
      .replace(">5.8</jmx_eb:Magnitude>", ">6.0</jmx_eb:Magnitude>")));
    expect(hiddenMagnitude.decisions[0]).toMatchObject({ decision: "unchanged", reason: "duplicate" });
    const correctedName = correction((xml) => sentLater(xml
      .replace("<Earthquake>", "<Earthquake><Condition>仮定震源要素</Condition>")
      .replace("<Name>豊後水道</Name>", "<Name>別府湾</Name>")));
    const named = receive(assumedFirst.state, correctedName);
    expect(named.intents).toHaveLength(2);
    expect(named.intents[0].payload.body).toBe("訂正: 最大予測震度5弱 / 四国 九州 中国で強い揺れ / 震源は調査中");
    expect(receive(named.state, correctedName).decisions[0]).toMatchObject({ decision: "unchanged", reason: "duplicate" });
    const final = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml
      .replace("<Earthquake>", "<Earthquake><Condition>仮定震源要素</Condition>")
      .replace("</Body>", "<NextAdvisory>最終報</NextAdvisory></Body>")));
    const finalCorrection = receive(final.state, correction((xml) => xml
      .replace("<Earthquake>", "<Earthquake><Condition>仮定震源要素</Condition>")
      .replace("</Body>", "<NextAdvisory>最終報</NextAdvisory></Body>")
      .replace(">5.8</jmx_eb:Magnitude>", ">6.0</jmx_eb:Magnitude>")));
    expect(final.state.current.filter((item) => !item.terminal)).toEqual([]);
    expect(finalCorrection.decisions[0]).toMatchObject({ decision: "unchanged", reason: "duplicate" });
  });

  it("P2-A4-T11 contractBoundary / R-04: unapplied recovery cannot suppress a later live cancellation", () => {
    const first = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    const cancelled = decodeFixture("37_01_03_240613_VXSE43", "VXSE43");
    const recovered = receive(first.state, { ...cancelled, origin: "recovery" });
    expect(recovered.decisions[0]).toMatchObject({ decision: "unchanged", reason: "noChange" });
    expect(recovered.state).toBe(first.state);
    expect(recovered.outcomes).toEqual([]);
    expect(recovered.intents).toEqual([]);
    expect(recovered.state.intents).toEqual(first.state.intents);
    expect(recovered.state.notices[0].firstReportNotified).toBe(true);
    const live = receive(recovered.state, { ...cancelled, origin: "live" });
    expect(live.decisions[0].decision).toBe("changed");
    expect(live.state.current.filter((item) => !item.terminal)).toEqual([]);
    expect(live.state.intents).toEqual([]);
    const empty = emptyState();
    const historicalFirst = receive(empty, { ...decodeFixture("37_01_01_240613_VXSE43", "VXSE43"), origin: "recovery" });
    expect(historicalFirst.intents).toEqual([]);
    expect(historicalFirst.state).toBe(empty);
  });

  it("P2-A4-T11 contractBoundary / AC11: failed atomic admission does not latch a first report", () => {
    const occupied = { ...emptyState(), intents: Array.from({ length: 128 }, (_, index) =>
      pendingIntent(`normal/VXSE43/${String(index).padStart(14, "0")}`)) };
    const first = decodeFixture("37_01_01_240613_VXSE43", "VXSE43");
    const refused = receive(occupied, first);
    expect(refused.intents).toEqual([]);
    expect(refused.state.intents).toEqual(occupied.intents);
    expect(refused.state.notices[0]).toMatchObject({ firstReportNotified: false,
      warningNotified: false });
    const second = decodeFixture("37_01_02_240613_VXSE43", "VXSE43");
    const admitted = receive(refused.state, second, BASE_TIME + 15_001);
    expect(admitted.intents).toHaveLength(2);
    expect(admitted.state.notices[0]).toMatchObject({ firstReportNotified: true,
      warningNotified: true });
    const lower = { ...emptyState(), intents: [
      ...occupied.intents.slice(0, 126),
      pendingIntent("training/VXSE43/00000000000126"), pendingIntent("test/VXSE43/00000000000127"),
    ] };
    const preempted = receive(lower, first);
    expect(preempted.intents).toHaveLength(2);
    expect(preempted.diagnostics).toContainEqual({ level: "INFO", component: "eew",
      reason: "notificationCapacityEvicted", unit: "U-E", count: 2 });
    expect(preempted.state.intents).toHaveLength(128);
    expect(preempted.state.intents.filter((intent) => intent.operation !== "normal")).toEqual([]);
    const pair = receive(emptyState(), first).intents;
    const held = pendingIntent("normal/VXSE43/00000000000999");
    const body = `${held.payload.body}\n"境界"`;
    const padded = { ...held, payload: { ...held.payload, body } };
    // 境界は実 byte＋配送の更新の予約＝131,072（P3-IUR-AC05）。
    const reserved = (items: readonly (typeof held)[]) => items.reduce((sum, item) => sum + deliveryGrowth(item), 0);
    const padding = 131_072 - Buffer.byteLength(JSON.stringify([padded, ...pair])) - reserved([padded, ...pair]);
    for (const extra of [0, 1]) {
      const pending = { ...padded, payload: { ...padded.payload, body: body + "x".repeat(padding + extra) } };
      expect(Buffer.byteLength(JSON.stringify([pending, ...pair])) + reserved([pending, ...pair])).toBe(131_072 + extra);
      const step = receive({ ...emptyState(), intents: [pending] }, first);
      expect(step.intents).toEqual(extra === 0 ? pair : []);
      expect(step.state.intents).toEqual(extra === 0 ? [pending, ...pair] : [pending]);
      expect(step.state.notices[0].firstReportNotified).toBe(extra === 0);
    }
  });
  it("P2-A4-T01 contractBoundary / AC01: frozen validation order and legal reduced structures are atomic", () => {
    const first = decodeFixture("37_01_01_240613_VXSE43", "VXSE43");
    const cancelled43 = decodeFixture("37_01_03_240613_VXSE43", "VXSE43");
    const cancelled44 = decodeFixture("37_01_03_240613_VXSE43", "VXSE44");
    const regionless45 = decodeFixture("77_01_30_260101_VXSE45_FINAL", "VXSE45", (xml) =>
      xml.replace(/<Pref>[\s\S]*?<\/Pref>/g, "").replace("<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory>", ""));

    const state = { ...receive(emptyState(), first).state, intents: [pendingIntent()] };
    expect(receive(state, cancelled43).decisions[0]).toMatchObject({ decision: "changed" });
    expect(receive(emptyState(), cancelled44).decisions[0]).toMatchObject({ decision: "rejected" });
    const regionless = receive(emptyState(), regionless45);
    expect(regionless.state.current[0]?.prediction).toMatchObject({ areas: [] });

    const cases: readonly (readonly [DecodedMaterial, string])[] = [
      [{ ...first, xml: { ...first.xml,
        children: first.xml.children.filter((node) => node.kind !== "element" || node.name !== "Head") } }, "headMissing"],
      [decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
        xml.replace(/<EventID>[^<]*<\/EventID>/, "<EventID></EventID>").replace(/<Serial>[^<]*<\/Serial>/, "<Serial></Serial>")), "identityMissing"],
      [decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
        xml.replace(/<EventID>[^<]*<\/EventID>/, "<EventID>bad</EventID>").replace(/<Serial>[^<]*<\/Serial>/, "<Serial>0</Serial>")), "identityInvalid"],
      [decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
        xml.replace(/<EventID>[^<]*<\/EventID>/, "<EventID>bad</EventID>").replace(/<Serial>[^<]*<\/Serial>/, "<Serial/>")), "identityMissing"],
      [decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
        xml.replace(/<Serial>[^<]*<\/Serial>/, "<Serial>0</Serial>").replace(/<Intensity>[\s\S]*?<\/Intensity>/, "")), "identityInvalid"],
      [decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) =>
        xml.replace(/<Forecast>[\s\S]*<\/Forecast>/, "")), "requiredStructureMissing"], // P4-ENI-AC04 (1): Intensity の中の Forecast 欠け（Intensity ごとの欠けは P4-ENI-T01 で受ける）
      [decodeFixture("77_01_30_260101_VXSE45_FINAL", "VXSE45", (xml) =>
        xml.replace("<Code>999</Code>", "<Code>bad</Code>").replace("<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory>", "")), "requiredStructureInvalid"],
    ];
    for (const [material, reason] of cases) {
      const before = state;
      const rejected = receive(state, material);
      expect(rejected.decisions[0]).toMatchObject({ decision: "rejected", reason });
      expect(rejected.state).toBe(before);
      expect(rejected.intents).toEqual([]);
      expect(rejected.outcomes).toEqual([]);
    }

    // Empty scalar is legal; a child element in the scalar slot is not.
    for (const family of ["VXSE43", "VXSE45"] as const) {
      for (const field of ["From", "To"] as const)
        for (const replacement of ["", `<${field}/>`, `<${field}></${field}>`, `<${field}>不明</${field}>`, `<${field}>3以下</${field}>`]) {
        const material = decodeFixture("37_01_01_240613_VXSE43", family, (xml) =>
          xml.replace(new RegExp(`<${field}>[^<]*</${field}>`, "g"), replacement));
        const step = receive(emptyState(), material);
        expect(step.decisions[0].decision).toBe("changed");
        if (replacement === `<${field}/>`)
          expect(step.state.current[0].prediction.maximum[field === "From" ? "from" : "to"]).toEqual({ kind: "empty", raw: "" });
      }
      for (const transform of [
        (xml: string) => xml.replace(/<From>[^<]*<\/From>/, "<From><bad/></From>"),
        (xml: string) => xml.replace(/(<Intensity>[\s\S]*?<\/Intensity>)/, "$1$1"),
        (xml: string) => xml.replace(/(<Forecast>[\s\S]*?<\/Forecast>)/, "$1$1"),
        (xml: string) => xml.replace(/(<ForecastInt>[\s\S]*?<\/ForecastInt>)/, "$1$1"),
        (xml: string) => xml.replace(/<ForecastInt>[\s\S]*?<\/ForecastInt>/, "<ForecastInt>bad</ForecastInt>"),
        (xml: string) => xml.replace(/<ForecastInt>[\s\S]*?<\/ForecastInt>/, "<ForecastInt><bad/></ForecastInt>"),
      ]) {
        const step = receive(state, decodeFixture("37_01_01_240613_VXSE43", family, transform));
        expect(step.decisions[0]).toMatchObject({ decision: "rejected", reason: "requiredStructureInvalid" });
        expect(step.state).toBe(state);
      }
      // Every Pref.Code x Area.Code case, including missing/empty/non-scalar/duplicate.
      const codes = ["valid", "missing", "empty", "bad", "nested", "duplicate"] as const;
      const codeXml = (code: string, mode: typeof codes[number]): string => mode === "valid" ? `<Code>${code}</Code>`
        : mode === "missing" ? "" : mode === "empty" ? "<Code/>" : mode === "bad" ? "<Code>bad</Code>"
          : mode === "nested" ? "<Code><bad/></Code>" : `<Code>${code}</Code><Code>${code}</Code>`;
      for (const pref of codes) for (const area of codes) {
        const material = decodeFixture("77_01_30_260101_VXSE45_FINAL", family, (xml) => xml
          .replace(/<NextAdvisory>[\s\S]*?<\/NextAdvisory>/, "")
          .replace("<Code>9999</Code>", codeXml("9999", pref)).replace("<Code>999</Code>", codeXml("999", area)));
        const step = receive(state, material);
        if (pref === "valid" && area === "valid") expect(step.decisions[0].decision).toBe("changed");
        else {
          expect(step.decisions[0]).toMatchObject({ decision: "rejected", reason: "requiredStructureInvalid" });
          expect(step.state).toBe(state);
        }
      }
      // Node absence differs from an existing malformed optional Pref/Area (VXSE45).
      const structures = [
        ["valid", "valid"], ["valid", "missing"], ["valid", "empty"], ["valid", "bad"],
        ["missing", "valid"], ["empty", "valid"], ["bad", "valid"],
      ] as const;
      for (const [pref, area] of structures) {
          const material = decodeFixture("77_01_30_260101_VXSE45_FINAL", family, (xml) => {
            let changed = xml.replace(/<NextAdvisory>[\s\S]*?<\/NextAdvisory>/, "");
            // Only operate on Intensity: the earthquake's hypocenter also contains Area.
            return changed.replace(/<Intensity>[\s\S]*?<\/Intensity>/, (intensity) => {
              if (pref !== "valid") return intensity.replace(/<Pref>[\s\S]*?<\/Pref>/,
                pref === "missing" ? "" : pref === "empty" ? "<Pref/>" : "<Pref>bad</Pref>");
              if (area !== "valid") return intensity.replace(/<Area>[\s\S]*?<\/Area>/,
                area === "missing" ? "" : area === "empty" ? "<Area/>" : "<Area>bad</Area>");
              return intensity;
            });
          });
          const step = receive(state, material);
          const legal = pref === "valid" && area === "valid" || family === "VXSE45" && pref === "missing";
          if (legal) expect(step.decisions[0].decision).toBe("changed");
          else {
            const missing = family !== "VXSE45" || pref === "valid" && area !== "missing";
            expect(step.decisions[0]).toMatchObject({ decision: "rejected",
              reason: missing ? "requiredStructureMissing" : "requiredStructureInvalid" });
            expect(step.state).toBe(state);
          }
      }
    }
  });

  it("P2-A4-T02 acceptance / AC02: serial, terminal, cancellation, unknown follow-up and 511/512/513", () => {
    const first = decodeFixture("37_01_01_240613_VXSE43", "VXSE43");
    const second = decodeFixture("37_01_02_240613_VXSE43", "VXSE43");
    const cancelled = decodeFixture("37_01_03_240613_VXSE43", "VXSE43");
    const final45 = decodeFixture("77_01_30_260101_VXSE45_FINAL", "VXSE45");
    let state = receive(emptyState(), first).state;
    expect(state.current[0]?.prediction.maximum).toMatchObject({
      from: { kind: "text", raw: "5-" }, to: { kind: "text", raw: "5-" },
    });
    expect(state.current[0]?.prediction.areas.find((area) => area.code === "592")?.intensity)
      .toMatchObject({ from: { raw: "3" }, to: { raw: "4" } });
    expect(state.current[0]?.prediction.areas.find((area) => area.code === "622")?.intensity.condition)
      .toBe("既に主要動到達と推測");
    const unknown = decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace(/<(From|To)>[^<]*<\/(From|To)>/g, "<$1>不明</$1>"));
    const unknownStep = receive(state, unknown);
    expect(unknownStep.state.current[0].source.serialRaw).toBe("2");
    expect(unknownStep.state.current[0].prediction.maximum.from).toMatchObject({ raw: "不明" });
    expect(unknownStep.state.gates[0].serial).toBe(2);
    expect(unknownStep.outcomes[0].subjects[0].facts.prediction).toMatchObject({ maximum: {
      from: { kind: "unknown", raw: "不明" }, to: { kind: "unknown", raw: "不明" },
    } });
    expect(unknownStep.state.current).toHaveLength(1);
    const special = decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace("<ForecastInt><From>6-</From><To>6-</To></ForecastInt>",
        "<ForecastInt><From>3以下</From></ForecastInt>"));
    expect(receive(state, special).state.current[0]?.prediction.maximum).toMatchObject({
      from: { kind: "range", bound: "upper", value: 3, raw: "3以下" }, to: { kind: "missing" },
    });
    const qualified = decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml.replace("<ForecastInt>",
      '<ForecastInt condition="予測幅" description="最大予測震度幅">'));
    expect(receive(emptyState(), qualified).state.current[0].prediction.maximum)
      .toMatchObject({ condition: "予測幅", description: "最大予測震度幅" });
    state = receive(state, second).state;
    expect(receive(state, first).decisions[0]).toMatchObject({ decision: "unchanged", reason: "stale" });
    expect(receive(state, second).decisions[0]).toMatchObject({ decision: "unchanged", reason: "duplicate" });
    const third = decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) => xml.replace("<Serial>2</Serial>", "<Serial>3</Serial>"));
    const gap = receive(receive(emptyState(), first).state, third);
    expect(gap.decisions[0]).toMatchObject({ decision: "changed", change: "semantic" });
    expect(gap.state.current[0].serial).toBe(3);
    state = receive(state, cancelled).state;
    expect(state.current.filter((item) => !item.terminal)).toEqual([]);
    const correction = decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) =>
      xml.replace("2024-04-17T23:15:10+09:00", "2024-04-17T23:18:00+09:00").replace("2024-04-17T14:15:10Z", "2024-04-17T14:18:00Z"));
    expect(receive(state, correction).state.current.some((item) => item.operation === "normal")).toBe(true);

    const terminal = receive(state, final45);
    expect(terminal.state.current.some((item) => item.family === "VXSE45" && !item.terminal)).toBe(false);
    expect(terminal.state.gates.find((item) => item.family === "VXSE45")?.terminal).toBe(true);

  });

  it("P2-A4-T02-legal-values acceptance / AC02: missing and empty preserve report evidence without changing raw kinds", () => {
    const absent = ["missing", "empty", "unknown"] as const;
    const patterns: readonly (readonly string[])[] = [
      ...absent.flatMap((from) => absent.map((to) => [from, to])), absent,
    ];
    let cases = 0;
    for (const operation of ["normal", "training", "test"] as const)
      for (const coverage of ["VXSE43", "VXSE45", "regionless"] as const)
        for (const pattern of patterns) {
          const family = coverage === "regionless" ? "VXSE45" : coverage;
          const material = (serial: number, values: readonly string[], known?: string, inputId = `${serial}-${values}-${known}`) =>
            decodeFixture("37_01_01_240613_VXSE43", family, (xml) => {
              let index = 0;
              let value = withOperation(xml, operation).replace("<Serial>1</Serial>", `<Serial>${serial}</Serial>`);
              if (coverage === "regionless") value = value.replace(/<Pref>[\s\S]*?<\/Pref>/g, "");
              return value.replace(/(<ForecastInt\b[^>]*>)([\s\S]*?)(<\/ForecastInt>)/g, (_, open: string, body: string, close: string) =>
                open + body.replace(/<(From|To)>[^<]*<\/(From|To)>/g, (_, tag: string) => {
                const kind = tag === "From" && known != null ? known : values[index++ % values.length];
                return kind === "missing" ? "" : kind === "empty" ? `<${tag}/>`
                  : `<${tag}>${kind === "unknown" ? "不明" : kind}</${tag}>`;
                }) + close);
            }, inputId);
          const latest = (serial: number, values: readonly string[], known?: string) => receive(emptyState(), material(serial, values, known)).state.current[0];
          const first = receive(emptyState(), material(1, ["5-"])).state;
          let state = first;
          for (const [serial, values] of [[2, pattern], [3, [...pattern].reverse()], [4, ["unknown"]]] as const) {
            const raw = latest(serial, values);
            const step = receive(state, material(serial, values));
            expect(step.state.current[0]).toEqual(raw);
            expect(step.outcomes[0].subjects[0]).toMatchObject({ source: raw.source, facts: { prediction: raw.prediction } });
            const bounds = [raw.prediction.maximum, ...raw.prediction.areas.map((area) => area.intensity)];
            const kinds = bounds.flatMap((value) => [value.from.kind, value.to.kind]);
            expect(kinds).toEqual(kinds.map((_, index) => values[index % values.length]));
            const repeated = receive(step.state, material(serial, values, undefined, "different-input-id"));
            expect(repeated.state).toBe(step.state);
            expect(repeated.decisions[0]).toMatchObject({ reason: "duplicate" });
            state = step.state;
          }
          for (const known of ["3", "5-", "3以下"]) {
            const recovered = receive(state, material(5, pattern, known));
            expect(recovered.state.current[0]).toEqual(latest(5, pattern, known));
            expect(receive(recovered.state, material(5, pattern, known, "known-retry")).state).toBe(recovered.state);
          }
          cases++;
        }
    expect(cases).toBe(90);
  });

  it("P2-A4-T06-R14 contractBoundary / AC03,06: atomic normal-protecting admission and deterministic eviction", () => {
    const material = (id: number, operation: Operation, time = "2024-04-17T23:14:59+09:00", family: "VXSE43" | "VXSE45" = "VXSE43") =>
      decodeFixture("37_01_01_240613_VXSE43", family, (xml) => withOperation(xml, operation)
        .replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${String(id).padStart(14, "0")}</EventID>`)
        .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${time}</ReportDateTime>`), `${operation}-${id}-${time}`);
    // K6（P3-LIFE-AC10）: 報時刻が horizon（10 分）より古い報は時計を報時刻へ寄せて受ける（入力だけの変更）。
    const receiveAtReport = (state: EewUnitState, input: DecodedMaterial) =>
      receive(state, input, Math.min(BASE_TIME, Date.parse(input.reportDateTimeRaw)));
    const operations = ["normal", "training", "test"] as const;
    const mixed = Array.from({ length: 512 }, (_, index) => material(index + 1, operations[index % 3]));
    let matrix = 0;
    for (const reverse of [false, true])
      for (const size of [510, 511, 512]) {
        const inputs = mixed.slice(0, size);
        const base = (reverse ? inputs.reverse() : inputs).reduce((state, input) => receive(state, input).state, emptyState());
        for (const operation of operations) {
          const protectedCurrent = base.current.filter((item) => item.operation === "normal");
          const old = base.current.find((item) => item.subject === "test/VXSE43/00000000000003")!;
          const pending = pendingIntent(old.subject);
          const state = { ...base, intents: [pending, pendingIntent(protectedCurrent[0].subject)] };
          const step = receive(state, material(9000, operation));
          expect(step.decisions[0]).toMatchObject({ decision: "changed" });
          expect(step.state.current).toHaveLength(Math.min(size + 1, 512));
          expect(step.state.gates).toHaveLength(Math.min(size + 1, 512));
          expect(step.displayChanges).toHaveLength(size < 512 ? 1 : 2);
          expect(step.displayChanges.filter((item) => item.before == null)).toHaveLength(1);
          if (size === 512) expect(step.displayChanges.find((item) => item.after == null)?.before?.unit === "U-E"
            && step.displayChanges.find((item) => item.after == null)?.before?.current).toBe(old);
          for (const item of protectedCurrent) expect(step.state.current.find((next) => next.subject === item.subject)).toBe(item);
          expect(step.diagnostics).toEqual(size < 512 ? [] : [{ level: "INFO", component: "eew", reason: "eewCapacityEvicted", unit: "U-E", count: 1 }]);
          expect(step.intents).toHaveLength(operation === "normal" ? 2 : 1);
          expect(step.outcomes.flatMap((outcome) => outcome.subjects).map((subject) => subject.transition)).toEqual(["activated"]);
          expect(step.state.current.some((item) => item.subject === old.subject)).toBe(size < 512);
          if (size === 512) {
            expect(step.state.intents.map((intent) => intent.subject))
              .toEqual([protectedCurrent[0].subject, ...step.intents.map((intent) => intent.subject)]);
            const readmitted = receive(step.state, mixed[2]);
            expect(readmitted.decisions[0]).toMatchObject({ decision: "changed" });
            expect(readmitted.outcomes[0].subjects[0].transition).toBe("activated");
            expect(readmitted.state.current.find((item) => item.subject === old.subject)).toEqual(old);
            expect(readmitted.state.intents.some((intent) => intent.id === pending.id)).toBe(false);
            expect(receive(readmitted.state, mixed[2]).state).toBe(readmitted.state);
          }
          matrix++;
        }
      }
    expect(matrix).toBe(18);

    const normalInputs = Array.from({ length: 512 }, (_, index) => material(index + 1, "normal"));
    const full = normalInputs.reduce((state, input) => receive(state, input).state, emptyState());
    const heldInput = decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml
      .replace(/<EventID>[^<]*<\/EventID>/, "<EventID>00000000000001</EventID>")
      .replace("<Serial>1</Serial>", "<Serial>2</Serial>")
      .replace(/<(From|To)>[^<]*<\/(From|To)>/g, "<$1>不明</$1>"));
    const normalState = { ...receive(full, heldInput).state, intents: [pendingIntent(full.current[0].subject)] };
    for (const operation of operations) {
      const attempted = material(9000, operation);
      const refused = receive(normalState, attempted);
      const decision: Extract<EewUnitStep["decisions"][number], { decision: "capacityExceeded" }> = {
        decision: "capacityExceeded", subject: `${operation}/VXSE43/00000000009000`, operation,
      };
      // P3-CC-AC02・AC07: 拒否は unit/operation の負の証拠と capacityRejected の 1 行を返す（state は不変のまま）。
      expect(refused).toEqual({ state: normalState, nextDeadline: { wallTimeMs: BASE_TIME + 15_000, monotonicMs: null },
        decisions: [decision], intents: [], outcomes: [],
        diagnostics: [{ level: "WARN", component: "eew", reason: "capacityRejected", unit: "U-E", inputId: attempted.inputId }],
        displayChanges: [], confirmationEvidence: [{ source: "capacityExceeded", scopes: [{ unit: "U-E", operation, kind: "unit" }] }] });
      expect(refused.state).toBe(normalState);
    }
    expect(receive(full, normalInputs[0]).state).toBe(full); // Existing subject consumes no additional slot.
    const followup = decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml
      .replace(/<EventID>[^<]*<\/EventID>/, "<EventID>00000000000001</EventID>")
      .replace("<Serial>1</Serial>", "<Serial>2</Serial>"));
    const replacement = receive(full, followup);
    expect(replacement.decisions[0].decision).toBe("changed");
    expect(replacement.state.gates).toHaveLength(512);
    expect(replacement.diagnostics).toEqual([]);

    // Deliberately unordered, gate-only/current-only entries, and timezone strings whose lexical order is wrong.
    const fixtures = [
      material(9101, "training", "2024-04-17T23:00:00+09:00"),
      material(9102, "training", "2024-04-17T23:05:00+09:00"),
      material(9103, "training", "2024-04-17T14:10:00Z"),
      material(9104, "test", "2024-04-17T14:10:00Z"),
      material(9105, "test", "2024-04-17T14:10:00Z"),
    ];
    let ordered = fixtures.reduce<EewUnitState>((state, input) => receiveAtReport(state, input).state,
      { ...full, current: full.current.slice(0, 507), gates: full.gates.slice(0, 507) });
    const unknown = decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => withOperation(xml, "training")
      .replace(/<EventID>[^<]*<\/EventID>/, "<EventID>00000000009101</EventID>")
      .replace("<Serial>1</Serial>", "<Serial>2</Serial>")
      .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, "<ReportDateTime>2024-04-17T23:20:00+09:00</ReportDateTime>")
      .replace(/<(From|To)>[^<]*<\/(From|To)>/g, "<$1>不明</$1>"), "latest-z");
    ordered = receive(ordered, unknown).state;
    const current9101 = receiveAtReport(emptyState(), fixtures[0]).state.current[0];
    ordered = { ...ordered,
      current: ordered.current.filter((item) => !item.subject.endsWith("09104")),
      gates: ordered.gates.filter((item) => !item.subject.endsWith("09102")),
    };
    // Keep retained source ancient; independently make current source older than gate to prove gate precedence.
    ordered = { ...ordered, current: ordered.current.map((item) => item.subject === current9101.subject
      ? { ...item, source: current9101.source } : item) };
    const otherFamily = receiveAtReport(emptyState(), material(9200, "test", "2024-04-17T00:00:00Z", "VXSE45")).state;
    ordered = { ...ordered, current: [...ordered.current, ...otherFamily.current], gates: [...ordered.gates, ...otherFamily.gates] };
    const expected = [9102, 9104, 9105, 9103, 9101];
    for (const reverse of [false, true]) {
      let state = reverse ? { ...ordered, current: [...ordered.current].reverse(), gates: [...ordered.gates].reverse() } : ordered;
      for (const [index, id] of expected.entries()) {
        const before = new Set([...state.current, ...state.gates].map((item) => item.subject));
        const step = receive(state, material(9300 + index, "normal"));
        const after = new Set([...step.state.current, ...step.state.gates].map((item) => item.subject));
        expect([...before].filter((subject) => !after.has(subject))).toEqual([
          `${id === 9104 || id === 9105 ? "test" : "training"}/VXSE43/${String(id).padStart(14, "0")}`,
        ]);
        expect(step.diagnostics).toEqual([{ level: "INFO", component: "eew", reason: "eewCapacityEvicted", unit: "U-E", count: 1 }]);
        expect(step.state.current.find((item) => item.family === "VXSE45")).toBe(otherFamily.current[0]);
        state = step.state;
      }
    }
    const invalid = decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml.replace("<Serial>1</Serial>", "<Serial/>"));
    expect(receive(ordered, invalid).state).toBe(ordered);
    expect(receive(ordered, invalid).diagnostics.every((item) => item.reason !== "eewCapacityEvicted")).toBe(true);
    // Inject an over-limit union: enough candidates must be established before any removal can commit.
    const extra = fixtures.slice(0, 2).reduce((state, input) => receiveAtReport(state, input).state, emptyState());
    const overfull = { ...normalState, current: [...normalState.current, ...extra.current], gates: [...normalState.gates, ...extra.gates] };
    const refused = receive(overfull, material(9400, "normal"));
    expect(refused.state).toBe(overfull);
    expect(refused.decisions[0].decision).toBe("capacityExceeded");
    expect(refused.diagnostics.map((item) => item.reason)).toEqual(["capacityRejected"]);
    const repairable = { ...overfull, current: overfull.current.slice(1), gates: overfull.gates.slice(1) };
    const repaired = receive(repairable, material(9400, "normal"));
    expect(repaired.state.gates).toHaveLength(512);
    expect(repaired.diagnostics).toEqual([{ level: "INFO", component: "eew", reason: "eewCapacityEvicted", unit: "U-E", count: 2 }]);

    // P3-NL-AC04 (6): 同じ operation・EventID の 2 family の gate を退去しても、印は残る（gate の退去に縛られない）。
    let lifetime = receiveAtReport({ ...full, current: full.current.slice(1), gates: full.gates.slice(1) },
      material(9500, "training", "2024-04-17T00:00:00Z")).state;
    lifetime = receiveAtReport(lifetime, material(9500, "training", "2024-04-17T00:00:00Z", "VXSE45")).state;
    const latch = lifetime.notices.find((item) => item.operation === "training" && item.eventId === "00000000009500");
    expect(latch).toMatchObject({ vxse45Accepted: true });
    lifetime = receive(lifetime, material(9501, "normal")).state;
    expect(lifetime.gates.some((item) => item.operation === "training" && item.subject === "training/VXSE43/00000000009500")).toBe(false);
    expect(lifetime.gates.some((item) => item.operation === "training" && item.subject === "training/VXSE45/00000000009500")).toBe(true);
    expect(lifetime.notices.find((item) => item.operation === "training" && item.eventId === "00000000009500")).toEqual(latch);
    for (let index = 1; index <= 511; index++)
      lifetime = receiveAtReport(lifetime, material(index, "normal", "2024-04-17T14:00:00Z", "VXSE45")).state;
    const lastOwner = receiveAtReport(lifetime, material(9501, "normal", "2024-04-17T14:00:00Z", "VXSE45"));
    expect(lastOwner.diagnostics).toContainEqual({ level: "INFO", component: "eew", reason: "eewCapacityEvicted", unit: "U-E", count: 1 });
    expect(lastOwner.state.gates.some((item) => item.operation === "training" && item.subject.endsWith("/00000000009500"))).toBe(false);
    expect(lastOwner.state.notices.find((item) => item.operation === "training" && item.eventId === "00000000009500")).toEqual(latch);
  });

  it("P2-A4-T03 contractBoundary / AC04: codec roundtrip excludes current/gate and rejects exact next-byte overflow", () => {
    const active = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43")).state;
    const state = { ...active, intents: [pendingIntent()] };
    const value = eewUnitCodec.encode(state);
    const decoded = eewUnitCodec.decode(value);
    expect(decoded).toMatchObject({ kind: "restored", state: { current: [], gates: [], intents: [{ id: state.intents[0].id }] } });

    // P3-NL-AC04 (7)(8): 印は 2,048 件まで。最長の印 2,048 件と予約込みで上限の pending を持つ世代に、H39 の欄と envelope・inputBoundary の
    // 上限を足しても GENERATION_BYTES（2,162,688、P3-EW43-D-STORE=B）の内に入る。
    const raw = "2".repeat(40);
    const family = (name: "VXSE43" | "VXSE45") => ({ family: name, reportDateTimeRaw: raw, controlDateTimeRaw: raw,
      serialRaw: String(Number.MAX_SAFE_INTEGER), cancelled: false, kinds: ["report", "cancel"] as const });
    const longest = (index: number) => ({ eventId: String(10_000_000_000_000 + index), operation: "training" as const,
      firstReportNotified: false, warningNotified: false, vxse45Accepted: false, deliveryEvidence: "unattempted" as const, closed: false,
      notifiedMaximumRank: -1, notifiedWarningAreas: "f".repeat(250), retainUntil: -Number.MAX_SAFE_INTEGER,
      families: [family("VXSE43"), family("VXSE45")] });
    const markBytes = Buffer.byteLength(JSON.stringify(longest(0))) + 1;
    expect(markBytes).toBe(969);
    const largest = pendingIntent();
    const fullIntents = [{ ...largest, payload: { ...largest.payload, body: largest.payload.body
      + "x".repeat(131_072 - Buffer.byteLength(JSON.stringify([largest])) - deliveryGrowth(largest)) } }];
    const fullState = { ...emptyState(), intents: fullIntents, notices: Array.from({ length: 2_048 }, (_, index) => longest(index)), unreadableNotices: (["normal", "training", "test"] as const).map((operation) => ({ operation, level: "critical" as const, until: -0.0000012345678901234567 })) }; // P3-UM-AC12 (4): 読めない報の印 3 つも器の内
    const fullPayload = eewUnitCodec.encode(fullState);
    const fullEnvelope = { schemaVersion: "p2-eew-unit-v5", unit: "U-E", generation: Number.MAX_SAFE_INTEGER,
      capturedAt: -0.0000012345678901234567, payload: fullPayload, sha256: "0".repeat(64) };
    const formula = 2_048 * markBytes + 131_072 + LOSS_TALLY_MAX_BYTES + INPUT_BOUNDARY_MAX_BYTES
      + Buffer.byteLength(JSON.stringify({ ...fullEnvelope, payload: { ...fullPayload, intents: [], notices: [] } }));
    expect(Buffer.byteLength(JSON.stringify(fullEnvelope)) + INPUT_BOUNDARY_MAX_BYTES + LOSS_TALLY_MAX_BYTES).toBeLessThanOrEqual(formula);
    // P3-UM-RES-09: 器は 2,162,688 にカード 8 枚の分（UNREADABLE_CARDS_MAX_BYTES）を足した値（カードを envelope に書くのは発注 3）。
    expect(formula + UNREADABLE_CARDS_MAX_BYTES).toBeLessThanOrEqual(eewUnitCodec.maxEnvelopeBytes!);
    expect(eewUnitCodec.decode(JSON.parse(JSON.stringify(fullPayload))).kind).toBe("restored");
    expect(eewUnitCodec.decode({ ...fullPayload, notices: [...fullPayload.notices, longest(2_048)] }).kind).toBe("invalid");
    // P4-NMK-AC06 (3): 未通知の印は緊急地震速報の対象の外。
    expect([{}, { untold: true }].map((extra) => eewUnitCodec.decode(JSON.parse(JSON.stringify({ ...fullPayload, notices: [{ ...longest(0), ...extra }] }))).kind)).toEqual(["restored", "invalid"]);
    for (const count of [127, 128, 129]) {
      const many = { ...emptyState(), intents: Array.from({ length: count }, (_, index) =>
        pendingIntent(`normal/VXSE43/${String(index).padStart(14, "0")}`)) };
      if (count === 129) expect(() => eewUnitCodec.encode(many)).toThrow(/persisted boundary/);
      else expect(eewUnitCodec.decode(eewUnitCodec.encode(many))).toMatchObject({ kind: "restored", state: { intents: many.intents } });
    }
    const small = pendingIntent();
    // 実 byte は 131,072 ちょうどで、予約を足すと超える pending は decode が受けない（P3-IUR-AC01）。
    const realLimit = [{ ...small, payload: { ...small.payload, body: small.payload.body + "x".repeat(131_072 - Buffer.byteLength(JSON.stringify([small]))) } }];
    expect(Buffer.byteLength(JSON.stringify(realLimit))).toBe(131_072);
    expect(eewUnitCodec.decode({ ...eewUnitCodec.encode(emptyState()), intents: realLimit }).kind).toBe("invalid");
    // 境界は実 byte＋配送の更新の予約＝131,072（P3-IUR-AC05）。
    const padding = 131_072 - Buffer.byteLength(JSON.stringify([small])) - deliveryGrowth(small);
    for (const extra of [0, 1]) {
      const intents = [{ ...small, payload: { ...small.payload, body: small.payload.body + "x".repeat(padding + extra) } }];
      expect(Buffer.byteLength(JSON.stringify(intents)) + deliveryGrowth(intents[0])).toBe(131_072 + extra);
      if (extra === 0) expect(() => eewUnitCodec.encode({ ...emptyState(), intents })).not.toThrow();
      else expect(() => eewUnitCodec.encode({ ...emptyState(), intents })).toThrow(/persisted boundary/);
    }
  });

  // 実不具合の再発防止（台帳 73）: 受理の上限ちょうどの pending が配送の更新で伸びても、encode が拒否せず復元できる。
  it("P3-IUR-T03 regression / P3-IUR-AC01,AC03: pending admitted at its budget survives delivery updates, encode and decode through the owner", () => {
    const first = decodeFixture("37_01_01_240613_VXSE43", "VXSE43");
    const pair = receive(emptyState(), first).intents;
    const held = pendingIntent("normal/VXSE43/00000000000999");
    const body = `${held.payload.body}\n"境界"`;
    const reserved = (items: readonly (typeof held)[]) => items.reduce((sum, item) => sum + deliveryGrowth(item), 0);
    const padding = 131_072 - Buffer.byteLength(JSON.stringify([{ ...held, payload: { ...held.payload, body } }, ...pair])) - reserved([held, ...pair]);
    const padded = { ...held, payload: { ...held.payload, body: body + "x".repeat(padding) } };
    expect(Buffer.byteLength(JSON.stringify([padded, ...pair])) + reserved([padded, ...pair])).toBe(131_072);
    const admitted = receive({ ...emptyState(), intents: [padded] }, first).state;
    expect(admitted.intents).toEqual([padded, ...pair]);
    const roundTrip = (state: EewUnitState) => eewUnitCodec.decode(JSON.parse(JSON.stringify(eewUnitCodec.encode(state))));
    const restored = roundTrip(admitted);
    if (restored.kind !== "restored") throw new Error("the admitted state does not decode");
    const now = clock(BASE_TIME);
    const empty = restoreOwner({ runId: "run", place: "urgent", clock: now, restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
      "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const owner = { ...empty, units: { ...empty.units, "U-E": restored.state } };
    const update = (from: Parameters<typeof intentUpdateOwner>[0], split: boolean) => intentUpdateOwner(from, "U-E", from.units["U-E"]!.intents.map((item, index) => ({ ...item, attempts: Number.MAX_SAFE_INTEGER,
      nextAttemptAt: -0.0000018927186924017318, disposition: split && index % 3 === 1 ? "superseded" as const : "pending" as const, lossReason: null })), now, linkedUnitTable);
    // 全 pending が最長へ伸びる更新（予約の不変条件、AC03）→ 3 件に 1 件が終端になる更新、のそれぞれの後で保存と復元ができる。
    const widened = update(owner, false);
    expect(widened.adopted).toBe(true);
    expect(roundTrip(widened.state.units["U-E"]!).kind).toBe("restored");
    const grown = update(widened.state, true);
    expect(grown.adopted).toBe(true);
    expect(roundTrip(grown.state.units["U-E"]!).kind).toBe("restored");
  });

  it("P2-A4-T04 acceptance / AC05-06: all outcome variants, explicit operation view and absolute TTL", () => {
    const accepted = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    const operations = ["normal", "training", "test"] as const;
    let mixed = emptyState();
    for (const operation of operations) mixed = receive(mixed,
      decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => withOperation(xml, operation))).state;
    expect(toEewView(mixed).current.map((item) => item.operation)).toEqual(operations);
    expect(accepted.intents.map((item) => item.channel)).toEqual(["desktop", "sound"]);

    const intentValue = pendingIntent("normal/VXSE43/20240417231454", 1_000);
    const intentState = { ...emptyState(), intents: [intentValue] };
    expect(reduceEewUnit(intentState, { kind: "deadline", clock: clock(15_999) }).state.intents).toHaveLength(1);
    expect(reduceEewUnit(intentState, { kind: "deadline", clock: clock(16_000) }).state.intents).toHaveLength(0);
    expect(reduceEewUnit(intentState, { kind: "deadline", clock: clock(16_001) }).state.intents).toHaveLength(0);

    const restored = reduceEewUnit(emptyState(), { kind: "restore", persisted: eewUnitCodec.encode(intentState), clock: clock(15_999) });
    const deadline = reduceEewUnit(intentState, { kind: "deadline", clock: clock(16_000) });
    const shutdown = reduceEewUnit(emptyState(), { kind: "shutdown", clock: clock(16_000) });
    expect([accepted.outcomes[0].kind, restored.outcomes[0].kind, deadline.outcomes[0].kind, shutdown.outcomes[0].kind])
      .toEqual(["accepted", "recoveryApplied", "deadlineApplied", "batchCompleted"]);
  });

  it("P2-A4-T05 corpusHistory / AC07-09: O07/A3 save failure, old ack, restore follow-up and normal shutdown", async () => {
    const first = decodeFixture("37_01_01_240613_VXSE43", "VXSE43");
    const second = decodeFixture("37_01_02_240613_VXSE43", "VXSE43");
    const cancelled = decodeFixture("37_01_03_240613_VXSE43", "VXSE43");
    let now = BASE_TIME + 1;
    const runtimeCalls = { ...fixtureDriver().stubs,
      selectNotificationAttempt: (delivery: NotificationDeliveryState) => ({
        state: delivery, attempts: [], abortRequests: [], diagnostics: [],
      }),
      reduceEewUnit: (state: EewUnitState, input: EewInput) => {
      const step = reduceEewUnit(state, input);
      return input.kind === "receive" && state.persistence.currentGeneration === 0
        && input.material.inputId === first.inputId ? { ...step, state: unit } : step;
    }, toEewView };
    // TEST-PATH (2): each runtime is the publisher with its in-process owners on a memory file system; the reports
    // enter as parser inputs. The slot a restart would read comes from an owner-side coordinator over the same files.
    const slot = (files: MemoryCheckpointFileSystem) => new CheckpointCoordinator(resolve(config().stateDirectory),
      { "U-E": eewUnitCodec }, files, () => ({ wallTimeMs: now, monotonicMs: now }), () => {}).restoreUnit("U-E");
    const wired = (files: MemoryCheckpointFileSystem) => harnessedRoot(config(), { "U-E": eewUnitCodec }, {
      notificationAdapter: recordingNotificationAdapter(), checkpointFileSystem: files,
      diagnosticFileSystem: new MemoryDiagnosticFileSystem(), runtimeCalls: callsWith(runtimeCalls),
      clock: () => ({ wallTimeMs: now, monotonicMs: now }) });
    let inputSequence = 0;
    const report = (h: Harness, file: string) => submit(h, envelope("eew-test", "VXSE43", file,
      readFileSync(`test/fixtures/${file}.xml`), { wallTimeMs: now, monotonicMs: now }, ++inputSequence));
    const seed = async (h: Harness) => {
      await startHarness(h, "eew-test", { wallTimeMs: now, monotonicMs: now });
      await report(h, first.inputId);
      return h;
    };
    const urgent = (h: Harness) => h.owners.get("urgent")!["state"]!;
    // The seed's input saves at once (P3-UWR-AC03) and its write waits at the gate until the returned function is called.
    const gated = (files: MemoryCheckpointFileSystem) => {
      let open = () => {};
      files.writeGate = new Promise<void>((resolve) => { open = resolve; });
      return () => open();
    };
    // The grant reaches the owner, which captures and starts writing; the reply waits for settle().
    const grantOnly = (h: Harness) => {
      h.pause();
      void h.root.driveCheckpoint();
      h.flush();
    };
    const adapter = new MemoryCheckpointFileSystem();
    const opened = gated(adapter);
    const initial = emptyState();
    expect(slot(adapter).kind).not.toBe("restored");
    const accepted = receive(initial, first);
    const received = accepted.state;
    const unit = { ...received, intents: [pendingIntent()],
      persistence: { kind: "pending" as const, currentGeneration: 1, savedGeneration: null,
        savedCapturedAt: null, savedAckAt: null, dirtySince: BASE_TIME } };
    const root = await seed(wired(adapter));
    grantOnly(root);
    expect(urgent(root).checkpointAttempts["U-E"]).toMatchObject({ generation: 1, postCaptureDirtySince: null });
    now++;
    opened();
    await root.settle();
    const checkpoint = slot(adapter);
    expect(checkpoint.kind).toBe("restored");
    if (checkpoint.kind !== "restored") throw new Error("checkpoint not restored");
    expect(eewUnitCodec.decode(checkpoint.envelope.payload)).toMatchObject({ kind: "restored", state: {
      current: [], gates: [], intents: [{ expiresAt: BASE_TIME + 15_000 }],
    } });
    const payload = eewUnitCodec.decode(checkpoint.envelope.payload);
    if (payload.kind !== "restored") throw new Error(payload.reason);
    const restored = reduceEewUnit(emptyState(), { kind: "restore", persisted: eewUnitCodec.encode(payload.state),
      clock: clock(BASE_TIME + 2) });
    expect(restored.intents[0].expiresAt).toBe(BASE_TIME + 15_000);
    expect(receive(restored.state, second, BASE_TIME + 3).state.current[0].serial).toBe(2);

    // 期待の中身は資料から読み、照らす 4 件は番号で固定する（資料の一覧が短くなっても 4 件を必ず照らす。P4-TUK-AC02 (2)）。
    const refs = [15, 16, 17, 18].map((position) => `expected:O07:${position}`);
    const decision = accepted.decisions[0];
    const actual = [
      { decision: null, effective: null, subjects: [], intents: initial.intents.length !== 0 },
      { decision: { kind: decision.decision, reason: "reason" in decision ? decision.reason : null,
        change: "change" in decision ? decision.change : null }, effective: { kind: received.current.length > 0 ? "active" : "inactive" },
      subjects: received.current.map((current) => ({ subject: current.subject, revision: {
        reportDateTimeRaw: current.source.reportDateTimeRaw, serialRaw: current.source.serialRaw, infoTypeRaw: current.source.infoTypeRaw,
      } })), intents: null },
      { decision: null, effective: null, subjects: [], intents: null },
      { decision: null, effective: null, subjects: [], intents: null },
    ];
    for (const [index, ref] of refs.entries()) {
      const oracle = corpus.expectations.find((item) => item.expectedId === ref)!;
      expect(actual[index]).toEqual({ decision: oracle.decision == null ? null : {
        kind: oracle.decision.kind, reason: "reason" in oracle.decision ? oracle.decision.reason : null,
        change: "change" in oracle.decision ? oracle.decision.change : null },
      effective: oracle.effective, subjects: oracle.subjects, intents: oracle.intents });
    }
    expect(root.unit("U-E").persistence).toMatchObject({ kind: "saved", savedGeneration: 1 });
    expect(root.root.state.mirror["U-E"].persistence).toMatchObject({ kind: "saved", savedGeneration: 1 });
    const savedPayload = checkpoint.envelope.payload;
    if (savedPayload == null || typeof savedPayload !== "object") throw new Error("invalid checkpoint payload");
    expect(Object.keys(savedPayload)).toEqual(["schemaVersion", "intents", "notices", "unreadableNotices"]);
    expect(restored.state.current).toEqual([]);
    expect(restored.state.gates).toEqual([]);

    // The cancellation reaches the owner while its capture is being written; the ack then keeps generation 2 dirty.
    const oldAckFiles = new MemoryCheckpointFileSystem();
    const oldAckOpened = gated(oldAckFiles);
    const oldAck = await seed(wired(oldAckFiles));
    grantOnly(oldAck);
    const cancellationAt = ++now;
    // Enqueued and handed over in the same turn, so the owner applies it before its write completes.
    oldAck.root.mailbox.enqueue(envelope("eew-test", "VXSE43", cancelled.inputId,
      readFileSync(`test/fixtures/${cancelled.inputId}.xml`), { wallTimeMs: now, monotonicMs: now }, ++inputSequence));
    oldAck.root.pump();
    oldAck.flush();
    expect(urgent(oldAck).checkpointAttempts["U-E"]).toMatchObject({ generation: 1, postCaptureDirtySince: cancellationAt });
    expect(oldAck.unit("U-E").current.map((item) => [item.family, item.terminal])).toEqual([["VXSE43", true]]);
    now++;
    // The generation-2 save the ack starts at once (P3-UWR-AC03) is kept from the owner here.
    oldAck.holdRequests((_place, request) => request.kind === "checkpointGrant");
    oldAckOpened();
    await oldAck.settle();
    expect(oldAck.unit("U-E").current.map((item) => [item.family, item.terminal])).toEqual([["VXSE43", true]]);
    expect(oldAck.unit("U-E").persistence).toMatchObject({ currentGeneration: 2, savedGeneration: 1, kind: "pending" });
    expect(oldAck.unit("U-E").persistence?.dirtySince).toBe(cancellationAt);

    const failedAdapter = new MemoryCheckpointFileSystem();
    failedAdapter.failWrite = true; // the seed's input saves at once (P3-UWR-AC03)
    const failed = await seed(wired(failedAdapter));
    now++;
    await failed.root.driveCheckpoint();
    await failed.settle();
    expect(failed.unit("U-E").persistence?.kind).toBe("failed");
    now++;
    await report(failed, cancelled.inputId);
    const afterFailureCancel = failed.unit("U-E");
    expect(afterFailureCancel.current.map((item) => [item.family, item.terminal])).toEqual([["VXSE43", true]]);
    expect(afterFailureCancel.persistence).toMatchObject({ kind: "failed", currentGeneration: 2, savedGeneration: null });
    expect(afterFailureCancel.intents.some((item) => item.id === unit.intents[0].id)).toBe(false);

    const shutdownFiles = new MemoryCheckpointFileSystem();
    const stopping = await seed(wired(shutdownFiles));
    const summary = await stopping.root.shutdownRuntime(1,
      { wallTimeMs: ++now, monotonicMs: now });
    expect(summary.code).toBe(0);
    expect(summary.persistence["U-E"]).toMatchObject({ kind: "saved", currentGeneration: 1, savedGeneration: 1 });
    expect(stopping.root.state.shutdown.stage).toBe("completed");
    expect(slot(shutdownFiles).kind).toBe("restored");
  });

  it("P2-A4-T06 regression / AC02-03,06: P1 operation isolation and different-inputId duplicates before TTL", () => {
    const operations = ["normal", "training", "test"] as const;
    let state = emptyState();
    for (const operation of operations) {
      const step = receive(state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => withOperation(xml, operation)));
      expect(step.decisions[0]).toMatchObject({ decision: "changed", change: "semantic", operation });
      expect(step.state.current.at(-1)?.source.operation).toBe(operation);
      state = step.state;
    }
    // Q-NOTICE is unresolved: inject durable pending records, never pretend generation is covered.
    state = { ...state, intents: state.current.map((current) => pendingIntent(current.subject)) };
    for (const operation of operations) {
      const duplicate = receive(state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43",
        (xml) => withOperation(xml, operation), `redelivery-${operation}`), BASE_TIME + 14_999);
      expect(duplicate.decisions[0]).toMatchObject({ decision: "unchanged", reason: "duplicate", operation });
      expect(duplicate.state).toBe(state);
      expect(duplicate.state.intents).toBe(state.intents);
      expect(duplicate.intents).toEqual([]);
    }
    const cancelled = receive(state, decodeFixture("37_01_03_240613_VXSE43", "VXSE43"), BASE_TIME + 14_999);
    expect(cancelled.state.current.map((current) => current.operation !== "normal" ? current : [current.family, current.terminal])).toEqual([...state.current.filter((current) => current.operation !== "normal"), ["VXSE43", true]]);
    expect(cancelled.state.gates.filter((gate) => gate.operation !== "normal"))
      .toEqual(state.gates.filter((gate) => gate.operation !== "normal"));
    expect(cancelled.state.intents.filter((intent) => intent.operation !== "normal"))
      .toEqual(state.intents.filter((intent) => intent.operation !== "normal"));
    expect(cancelled.intents).toHaveLength(0);
    expect(cancelled.state.intents.some((intent) => intent.id === state.intents[0].id)).toBe(false);
    for (const operation of ["training", "test"] as const) {
      const duplicate = receive(cancelled.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43",
        (xml) => withOperation(xml, operation), `after-cancel-${operation}`));
      expect(duplicate.state).toBe(cancelled.state);
      expect(duplicate.decisions[0]).toMatchObject({ reason: "duplicate" });
    }
    const cancelAgain = receive(cancelled.state, decodeFixture("37_01_03_240613_VXSE43", "VXSE43", (xml) => xml, "cancel-again"));
    expect(cancelAgain.state).toBe(cancelled.state);
    expect(cancelAgain.decisions[0]).toMatchObject({ reason: "duplicate" });
  });

  // P3-NL-AC05 (1): 終端は印に置き換わり保存しないので、終端の disposition の intent を持つ保存は invalid（旧い deliveryRecords との衝突の代わり）。
  it("P2-A4-T07 regression / AC04,06,08: restore rejects terminal intents and extended TTL", () => {
    for (const operation of ["normal", "training", "test"] as const) {
      const intent = pendingIntent(`${operation}/VXSE43/20240417231454`);
      const value = eewUnitCodec.encode({ ...emptyState(), intents: [intent] });
      for (const disposition of ["delivered", "superseded", "expired"] as const)
        for (const age of [14_999, 15_000, 15_001]) {
          const conflicting = { ...value, intents: [{ ...intent, disposition }] };
          expect(eewUnitCodec.decode(conflicting).kind).toBe("invalid");
          const restored = reduceEewUnit(emptyState(), { kind: "restore", persisted: conflicting, clock: clock(BASE_TIME + age) });
          expect(restored.intents).toEqual([]);
          expect(restored.decisions[0].decision).toBe("rejected");
        }
      for (const ttl of [14_999, 15_000, 15_001]) {
        const altered = { ...value, intents: [{ ...intent, expiresAt: intent.createdAt + ttl }] };
        expect(eewUnitCodec.decode(altered).kind).toBe(ttl > 15_000 ? "invalid" : "restored");
        const restored = reduceEewUnit(emptyState(), { kind: "restore", persisted: altered, clock: clock(BASE_TIME + 14_999) });
        expect(restored.intents).toHaveLength(ttl === 15_000 ? 1 : 0);
        if (ttl === 15_000) expect(restored.intents[0].expiresAt).toBe(intent.expiresAt);
      }
      expect(eewUnitCodec.decode({ ...value, intents: [intent, intent] }).kind).toBe("invalid");
      if (operation !== "normal") expect(eewUnitCodec.decode({ ...value, intents: [{ ...intent, channel: "sound" }] }).kind).toBe("invalid");
    }
  });

  it("P2-A4-T09 corpusHistory / AC09: E13 EEW manifest population has no persistent semantic unavailable", () => {
    const counts = { fixtures: 0, normalCorpus: 0, rejected: 0, invalidSynthetic: 0,
      semanticUnavailable: 0, deliverySummary: "N/A: A8 not connected" };
    for (const fixture of manifest.fixtures) {
      const family = fixture.transport.headType;
      if (family !== "VXSE43" && family !== "VXSE45") continue;
      const material = decodeFixture(fixture.path.replace(/^test\/fixtures\//, "").replace(/\.xml$/, ""), family);
      expect(material.operation).toBe("normal");
      const step = receive(emptyState(), material);
      counts.fixtures++;
      if (fixture.fixtureId === "test__fixtures__synthetic_phase4a_VXSE45_regionless"
        || fixture.fixtureId === "test__fixtures__synthetic_phase4a_VXSE45_special") {
        expect(material.eventIdRaw.startsWith("synthetic-phase4a-eew")).toBe(true);
        expect(step.decisions[0]).toMatchObject({ decision: "rejected", reason: "identityInvalid" });
        counts.invalidSynthetic++;
        continue;
      }
      counts.normalCorpus++;
      counts.rejected += step.decisions.filter((decision) => decision.decision === "rejected").length;
      expect(step.state.gates, `${fixture.path}: ${JSON.stringify(step.decisions)}`).toHaveLength(1);
      const afterDeadline = reduceEewUnit(step.state, { kind: "deadline", clock: clock(BASE_TIME + 15_001) });
      const view = toEewView(afterDeadline.state);
      counts.semanticUnavailable += view.subjects.filter((subject) => subject.transition === "unavailable").length;
      expect(view.activeCount).toBe(step.state.gates[0].terminal ? 0 : 1);
      expect(eewUnitCodec.decode(eewUnitCodec.encode(afterDeadline.state)).kind).toBe("restored");
    }
    expect(counts).toEqual({ fixtures: 16, normalCorpus: 14, rejected:0, invalidSynthetic: 2,
      semanticUnavailable: 0, deliverySummary: "N/A: A8 not connected" });
  });

  it("P2-A4-T11 regression / AC02: same-version corrections compare received raw", () => {
    for (const operation of ["normal", "training", "test"] as const)
      for (const family of ["VXSE43", "VXSE45"] as const) {
        const correction = (xml: string): string => withOperation(xml, operation)
          .replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>");
        const first = decodeFixture("37_01_01_240613_VXSE43", family, correction, "correction-original");
        const initial = receive(emptyState(), first).state;
        expect(initial.current[0].source).toBe(initial.gates[0].source);
        const baseline = { ...initial, intents: [pendingIntent(initial.current[0].subject)] };
        const identical = receive(baseline, decodeFixture("37_01_01_240613_VXSE43", family, correction, "same-raw-new-id"));
        expect(identical.state).toBe(baseline);
        expect(identical.decisions[0]).toMatchObject({ decision: "unchanged", reason: "duplicate" });

        for (const [from, to] of [["6-", "6-"], ["不明", "7"]] as const) {
          const change = (xml: string): string => correction(xml).replace(
            "<ForecastInt><From>5-</From><To>5-</To></ForecastInt>",
            `<ForecastInt><From>${from}</From><To>${to}</To></ForecastInt>`);
          const material = decodeFixture("37_01_01_240613_VXSE43", family, (xml) => sentLater(change(xml)), `corrected-${from}-${to}`);
          expect([material.serialRaw, material.reportDateTimeRaw, material.infoTypeRaw])
            .toEqual([first.serialRaw, first.reportDateTimeRaw, "訂正"]);
          const step = receive(baseline, material);
          expect(step.decisions[0]).toMatchObject({ decision: "changed", change: "semantic", reason: null });
          expect(step.outcomes).toHaveLength(1);
          expect(step.outcomes[0]).toMatchObject({ kind: "accepted", change: "semantic", subjects: [{
            source: { inputId: material.inputId }, facts: { prediction: { maximum: { from: { raw: from }, to: { raw: to } } } },
          }] });
          expect(step.state.gates[0].source.inputId).toBe(material.inputId);
          expect(step.state.current[0].prediction.maximum).toMatchObject({ from: { raw: from }, to: { raw: to } });
          const repeated = receive(step.state, decodeFixture("37_01_01_240613_VXSE43", family, (xml) => sentLater(change(xml)), "correction-redelivery"));
          expect(repeated.state).toBe(step.state);
          expect(repeated.outcomes).toEqual([]);
          if (from === "不明") {
            const changedRaw = receive(step.state, decodeFixture("37_01_01_240613_VXSE43", family,
              (xml) => sentLater(change(xml).replace("<To>7</To>", "<To>6+</To>"), 2), "different-unknown-raw"));
            expect(changedRaw.decisions[0]).toMatchObject({ decision: "changed", change: "semantic" });
            expect(changedRaw.state.current[0].prediction.maximum).toMatchObject({ from: { raw: "不明" }, to: { raw: "6+" } });
            expect(changedRaw.outcomes).toHaveLength(1);
            const knownAgain = receive(step.state, decodeFixture("37_01_01_240613_VXSE43", family, (xml) => sentLater(correction(xml), 2), "known-again"));
            expect(knownAgain.decisions[0]).toMatchObject({ decision: "changed", change: "semantic" });
            expect(knownAgain.state.current[0].source.inputId).toBe("known-again");
            expect(knownAgain.outcomes).toHaveLength(1);
          }
        }
      }
  });

  it("P2-A4-T10 regression / AC02,04: partial unknown follow-ups use remaining report evidence", () => {
    const initial = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43")).state;
    const unknown = (part: string): string => part.replace(/<(From|To)>[^<]*<\/(From|To)>/g, "<$1>不明</$1>");
    const cases = [
      ["maximum", (xml: string) => xml.replace(/<ForecastInt>[\s\S]*?<\/ForecastInt>/, unknown)],
      ["area", (xml: string) => xml.replace(/<Pref>[\s\S]*?<\/Pref>/, unknown)],
    ] as const;
    for (const [scope, change] of cases) {
      const material = decodeFixture("37_01_02_240613_VXSE43", "VXSE43", change, `unknown-${scope}`);
      const step = receive(initial, material);
      expect(step.state.current[0]).toMatchObject({ source: { serialRaw: "2" } });
      expect(step.state.current[0].prediction.maximum.from.kind).toBe(scope === "maximum" ? "unknown" : "text");
      expect(step.state.current[0].prediction.areas[0].intensity.from.kind).toBe(scope === "area" ? "unknown" : "text");
      expect(step.outcomes[0].subjects[0]).toMatchObject({ source: { serialRaw: "2" } });
      expect(receive(step.state, material).decisions[0]).toMatchObject({ decision: "unchanged", reason: "duplicate" });
    }
  });

  it("P2-A4-T12 acceptance / AC02,04 R13: unknown and partial follow-ups show the latest report", () => {
    for (const operation of ["normal", "training", "test"] as const)
      for (const regionless of [false, true]) {
        const family = regionless ? "VXSE45" : "VXSE43";
        const material = (serial: number, mode: "known" | "unknown" | "partial", to = "7") =>
          decodeFixture("37_01_01_240613_VXSE43", family, (xml) => {
            // Serial ごとに 1 秒後の送信、同じ Serial の訂正（to が 7 でない）はさらに 0.5 秒後（P3-VM-AC03）。
            let value = withOperation(sentLater(xml, serial + (to === "7" ? 0 : 0.5)), operation).replace("<Serial>1</Serial>", `<Serial>${serial}</Serial>`);
            if (regionless) value = value.replace(/<Pref>[\s\S]*?<\/Pref>/g, "");
            if (mode !== "known") value = value.replace(/<(From|To)>[^<]*<\/(From|To)>/g, "<$1>不明</$1>");
            if (mode === "partial") value = regionless ? value.replace("<To>不明</To>", `<To>${to}</To>`)
              : value.replace(/<Pref>[\s\S]*?<\/Pref>/, (pref) => pref.replace("<To>不明</To>", `<To>${to}</To>`));
            return value;
          }, `${operation}-${serial}-${mode}-${to}`);
        let state = receive(emptyState(), material(1, "known")).state;
        for (const serial of [2, 3]) {
          const step = receive(state, material(serial, "unknown"));
          expect(step.state.current[0].source.serialRaw).toBe(String(serial));
          expect(step.state.current[0].prediction.maximum.from).toMatchObject({ kind: "unknown" });
          expect(step.outcomes[0].subjects[0].facts.prediction).toEqual(step.state.current[0].prediction);
          // P4-EEX-T07: 「不明」の続報は鳴らず、前の予測と区域があるかの欄は画面へ送る値にも無い。
          expect(step.intents).toEqual([]);
          expect(JSON.stringify(toEewView(step.state))).not.toMatch(/retainedPrediction|areaCoverage/);
          state = step.state;
        }
        const partial = receive(state, material(4, "partial"));
        const corrected = receive(partial.state, material(4, "partial", "6+"));
        expect(corrected.decisions[0]).toMatchObject({ decision: "changed", change: "semantic" });
        expect(corrected.outcomes[0].subjects[0].facts.prediction).toEqual(corrected.state.current[0].prediction);
        expect(receive(corrected.state, material(4, "partial", "6+")).state).toBe(corrected.state);
        const held = receive(corrected.state, material(5, "unknown"));
        expect(toEewView(held.state).current[0]).toEqual(held.state.current[0]);
        expect(receive(held.state, material(4, "partial")).state).toBe(held.state);
        const restored = reduceEewUnit(held.state, { kind: "restore", persisted: eewUnitCodec.encode(held.state), clock: clock(BASE_TIME) });
        expect(restored.state.current).toEqual([]);
        const afterRestore = receive(restored.state, material(6, "unknown"));
        const terminalBase = operation === "normal" ? afterRestore.state : held.state;
        const terminalSerial = operation === "normal" ? 6 : 5;
        const ended = receive(terminalBase, decodeFixture("37_01_03_240613_VXSE43", family, (xml) =>
          withOperation(xml, operation).replace("<Serial>2</Serial>", `<Serial>${terminalSerial}</Serial>`)));
        expect(ended.state.current.filter((item) => !item.terminal)).toEqual([]);
      }
  });

  it("P2-A4-T13 contractBoundary / R13 AC06: deadlines on every branch and result-free intent updates", () => {
    const first = decodeFixture("37_01_01_240613_VXSE43", "VXSE43");
    const second = decodeFixture("37_01_02_240613_VXSE43", "VXSE43");
    const pending = pendingIntent();
    const state = { ...receive(emptyState(), first).state, intents: [pending] };
    const expected = { wallTimeMs: pending.expiresAt, monotonicMs: null };
    // K6（P3-LIFE-AC01・AC10）: current と gate が残る state の nextDeadline は null でなく current の期限（報の起点＋10 分）。
    const currentDeadline = { wallTimeMs: Date.parse(first.reportDateTimeRaw) + 600_000, monotonicMs: null };
    expect(receive(state, first).nextDeadline).toEqual(expected);
    expect(receive(state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml.replace("<Serial>1</Serial>", "<Serial/>"))).nextDeadline).toEqual(expected);
    const newer = { ...receive(state, second).state, intents: [pending] };
    expect(receive(newer, first).nextDeadline).toEqual(expected);
    expect(receive(state, second).nextDeadline).toEqual(expected);
    expect(reduceEewUnit(state, { kind: "restore", persisted: eewUnitCodec.encode(state), clock: clock(BASE_TIME) }).nextDeadline).toEqual(expected);
    expect(reduceEewUnit(state, { kind: "restore", persisted: { ...eewUnitCodec.encode(state), intents: [pending, pending] }, clock: clock(BASE_TIME) }).nextDeadline).toEqual(expected);

    const selection = { ...pending, attempts: 1, nextAttemptAt: BASE_TIME + 500, disposition: "pending" as const, lossReason: null };
    const selected = reduceEewUnit(state, { kind: "intentUpdate", intentUpdate: selection, clock: clock(BASE_TIME, 123) });
    expect(selected.state.persistence).toMatchObject({ kind: "pending", currentGeneration: 2, dirtySince: 0 });
    expect(selected.state.intents[0]).toEqual({ ...pending, attempts: 1, nextAttemptAt: BASE_TIME + 500 });
    expect(selected.decisions[0]).toMatchObject({ change: "deliveryOnly" });
    expect(selected.nextDeadline).toEqual(expected);
    for (const update of [selection, { ...selection, id: "unknown" }, { ...selection, attempts: 0 }]) {
      const same = reduceEewUnit(selected.state, { kind: "intentUpdate", intentUpdate: update, clock: clock(BASE_TIME, 999) });
      expect(same).toEqual({ state: selected.state, nextDeadline: expected, decisions: [], intents: [], outcomes: [],
        diagnostics: [], displayChanges: [], confirmationEvidence: [] });
      expect(same.state).toBe(selected.state);
    }
    const delivered = reduceEewUnit(selected.state, { kind: "intentUpdate", intentUpdate: { ...selection, disposition: "delivered" }, clock: clock(BASE_TIME + 1, 124) });
    // P3-NL-AC05 (1): 終端は intents から外れて記録を残さないので、期限の回収を待たない。
    expect(delivered.state.intents).toEqual([]);
    expect(delivered.state.persistence.currentGeneration).toBe(3);
    expect(delivered.nextDeadline).toEqual(currentDeadline);
    for (const age of [14_999, 15_000, 15_001]) {
      for (const monotonic of [0, Number.MAX_SAFE_INTEGER]) {
        const tick = reduceEewUnit(state, { kind: "deadline", clock: clock(BASE_TIME + age, monotonic) });
        expect(tick.nextDeadline).toEqual(age < 15_000 ? expected : currentDeadline);
        expect(tick.state.intents).toHaveLength(age < 15_000 ? 1 : 0);
        if (age >= 15_000) expect(tick.diagnostics).toContainEqual({ level: "INFO", component: "eew",
          reason: "notificationExpired", unit: "U-E", count: 1 });
        if (age < 15_000) {
          expect(tick.state).toBe(state);
          expect([tick.decisions, tick.intents, tick.outcomes, tick.diagnostics]).toEqual([[], [], [], []]);
        }
      }
      for (const terminal of [false, true]) {
        const end = decodeFixture(terminal ? "37_01_01_240613_VXSE43" : "37_01_03_240613_VXSE43", "VXSE43", (xml) => terminal
          ? sentLater(xml.replace("</Body>", "<NextAdvisory>最終報</NextAdvisory></Body>")) : xml);
        // P3-NL-AC05 (1): 置き換えた pending は記録を残さないので、その期限は次の期限に入らない。
        expect(receive(state, end, BASE_TIME + age).nextDeadline).toEqual(terminal
          ? { wallTimeMs: BASE_TIME + age + 15_000, monotonicMs: null } : { wallTimeMs: BASE_TIME + age + 600_000, monotonicMs: null });
      }
      const result = reduceEewUnit(state, { kind: "intentUpdate", intentUpdate: selection, clock: clock(BASE_TIME + age) });
      expect(result.nextDeadline).toEqual(age < 15_000 ? expected : currentDeadline);
      expect(reduceEewUnit(state, { kind: "shutdown", clock: clock(BASE_TIME + age) }).nextDeadline)
        .toEqual(age < 15_000 ? expected : currentDeadline);
    }
    const later = pendingIntent("normal/VXSE43/20240417231455", BASE_TIME + 1_000);
    expect(reduceEewUnit({ ...state, intents: [later, pending] }, { kind: "deadline", clock: clock(pending.expiresAt) }).nextDeadline)
      .toEqual({ wallTimeMs: later.expiresAt, monotonicMs: null });
    expect(receive(emptyState(), first).nextDeadline).toEqual(expected);
  });

  // P3-NL-T03（P3-NL-AC04 の行。取消の文面 AC10・最終報 AC12 は発注 2）と P3-NL-T04 (e)・(f) の U-E の行（AC06 (2)・AC08）。
  it("P3-NL-T03 acceptance / AC04: the U-E mark compares versions after a restore, keeps its lifetime and answers late cancels", () => {
    const DAY = 86_400_000, R0 = Date.parse("2024-04-17T23:14:59+09:00");
    const jst = (ms: number) => new Date(ms + 32_400_000).toISOString().replace(".000Z", "+09:00");
    const retime = (ms: number) => (xml: string) => xml.replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${jst(ms)}</ReportDateTime>`)
      .replace(/<DateTime>[^<]*<\/DateTime>/, `<DateTime>${new Date(ms).toISOString()}</DateTime>`);
    const restore = (state: EewUnitState, nowMs: number) => reduceEewUnit(emptyState(), { kind: "restore", persisted: eewUnitCodec.encode(state),
      clock: clock(nowMs) });
    const first = decodeFixture("37_01_01_240613_VXSE43", "VXSE43"), second = decodeFixture("37_01_02_240613_VXSE43", "VXSE43");
    const cancelled = decodeFixture("37_01_03_240613_VXSE43", "VXSE43");
    // (1) 通知した報（契約の 77_01_03_240613_VXSE45）を保存→復元の後に受け直しても鳴らない（gate は無いが family の記録の版と種類で照合）。
    const vxse45 = decodeFixture("77_01_03_240613_VXSE45", "VXSE45");
    const issued45 = receive(emptyState(), vxse45);
    expect(issued45.intents).toHaveLength(2);
    expect(receive(restore(issued45.state, BASE_TIME + 1_000).state, vxse45, BASE_TIME + 2_000).intents).toEqual([]);
    // 同じ EventID・Control/DateTime・Serial の VXSE43 の後の VXSE45 は family の記録が別なので照合で潰れず、latch の規則（区域の増加）で鳴る。
    const notified = receive(emptyState(), first);
    expect(notified.intents).toHaveLength(2);
    const widened = receive(notified.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE45", (xml) => xml.replaceAll("<Code>622</Code>", "<Code>999</Code>"),
      "t03-cross"));
    expect(widened.intents.map((item) => item.payload.body.startsWith("続報: "))).toEqual([true, true]);
    // (2) より新しい版を採った後は、復元の後の古い版（同じ family）は stale。
    const newer = receive(notified.state, second);
    expect(receive(restore(newer.state, BASE_TIME + 1_000).state, first, BASE_TIME + 2_000).decisions[0])
      .toMatchObject({ decision: "unchanged", reason: "stale" });
    // (2b) 実不具合（P3-EEW-RESTART-CORRECTION-001）: 通知しなかった続報（77_01_03）と同じ版の訂正は、復元の後も gate のあるときと同じく stale で
    // 鳴らず current も作らない（復元の後は state も同じ参照）。時刻の読めない訂正は記録が取消でも採らない。Control/DateTime が後の訂正は今どおり鳴る。
    const followed = receive(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state, vxse45), restored = restore(followed.state, BASE_TIME + 1_000).state;
    const corrected = (later: number) => decodeFixture("77_01_03_240613_VXSE45", "VXSE45", (xml) => sentLater(xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>"), later), `t03-correction-${later}`);
    expect([followed.intents.length, ...[followed.state, restored].map((state) => { const step = receive(state, corrected(0), BASE_TIME + 2_000);
      return [step.decisions[0].decision, step.intents.length, step.state.current.length, step.state === state]; })]).toEqual([0, ["unchanged", 0, 1, false], ["unchanged", 0, 0, true]]);
    expect(receive(restored, corrected(1), BASE_TIME + 2_000).intents.map((item) => item.payload.title)).toEqual(["[訂正] 緊急地震速報（予報）", "[訂正] 緊急地震速報（予報）"]);
    const unreadable = decodeFixture("77_01_03_240613_VXSE45", "VXSE45", (xml) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>").replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime>x</DateTime>"), "t03-correction-unreadable");
    const cancelledRestored = restore(receive(followed.state, decodeFixture("77_01_33_240613_VXSE45", "VXSE45")).state, BASE_TIME + 1_000).state;
    expect([restored, cancelledRestored].map((state) => receive(state, unreadable, BASE_TIME + 2_000)).map(({ decisions, intents, diagnostics }) => [decisions[0].decision, intents.length,
      diagnostics.map((item) => item.reason)])).toEqual([["unchanged", 0, ["requiredStructureMissing"]], ["unchanged", 0, ["requiredStructureMissing"]]]);
    // (3) 再起動の後、発表から 10 分以上遅れた取消は印の記録で既知として採り、印の証拠（unknown）で通知する。
    const delivered = reduceEewUnit(notified.state, { kind: "intentUpdate", clock: clock(BASE_TIME), intentUpdate: notified.intents.map((item) => ({ ...item,
      attempts: 1, nextAttemptAt: BASE_TIME, disposition: "delivered" as const, lossReason: null })) }).state;
    const late = receive(restore(delivered, BASE_TIME + 1_000).state, cancelled, Date.parse("2024-04-17T23:17:00+09:00") + 600_000);
    expect([late.decisions[0].decision, late.intents.map((item) => item.payload.level)]).toEqual(["changed", ["cancel", "cancel"]]);
    // (4) 交差の順: 24 時間の直前に通知した VXSE45 最終報の印の期限は、遅れて届いた古い VXSE43 の取消で短くならず、復元の後に最終報を受け直しても鳴らない。
    const final45 = decodeFixture("37_01_01_240613_VXSE43", "VXSE45", (xml) => retime(R0 + DAY - 60_000)(xml)
      .replace("</Body>", "<NextAdvisory>最終報</NextAdvisory></Body>"), "t03-final");
    const finalStep = receive(notified.state, final45, R0 + DAY - 59_999);
    expect(finalStep.intents.map((item) => item.transition)).toEqual(["released", "released"]);
    const crossed = receive(finalStep.state, decodeFixture("37_01_03_240613_VXSE43", "VXSE43", retime(R0 + 60_000), "t03-late-cancel"), R0 + DAY + 120_000);
    expect(crossed.state.notices[0].retainUntil).toBe(R0 + 2 * DAY - 60_000);
    expect(receive(restore(crossed.state, R0 + DAY + 180_000).state, final45, R0 + DAY + 181_000).intents).toEqual([]);
    // (5) 2,048 件の印があるときの新しい EventID の採用は、gate・current・pending の無い印のうち retainUntil の最小を捨て noticeMarkEvicted を出す。
    const mark = (index: number): EewNoticeMark => ({ eventId: String(10_000_000_000_000 + index), operation: "normal", firstReportNotified: true,
      warningNotified: false, vxse45Accepted: false, deliveryEvidence: "unknown", closed: false, notifiedMaximumRank: -1, notifiedWarningAreas: "0",
      retainUntil: BASE_TIME + DAY + index, families: [{ family: "VXSE43", reportDateTimeRaw: "2024-04-17T23:00:00+09:00",
        controlDateTimeRaw: "2024-04-17T14:00:00Z", serialRaw: "1", cancelled: false, kinds: ["report"] }] });
    const evicting = receive({ ...emptyState(), notices: Array.from({ length: 2_048 }, (_, index) => mark(index)) }, first);
    expect([evicting.state.notices.length, evicting.state.notices.some((item) => item.eventId === mark(0).eventId)]).toEqual([2_048, false]);
    expect(evicting.diagnostics).toContainEqual({ level: "INFO", component: "eew", reason: "noticeMarkEvicted", unit: "U-E", count: 1 });
    // (6) gate も印も無い EventID への発表から 10 分より後の取消は、gate・current を作らずに取消を通知し、受け直しても、期限の回収と
    // 保存→復元の後に受け直しても鳴らない（印の retainUntil は採った時の wall＋24 時間）。
    const lateAt = Date.parse("2024-04-17T23:17:00+09:00") + 600_000;
    const orphanCancel = decodeFixture("77_01_33_240613_VXSE45", "VXSE45");
    const orphan = receive(emptyState(), orphanCancel, lateAt);
    expect([orphan.decisions[0], orphan.state.gates, orphan.state.current, orphan.intents.map((item) => item.payload.level)])
      .toMatchObject([{ decision: "unchanged", reason: "stale" }, [], [], ["cancel", "cancel"]]);
    expect(orphan.state.notices[0].retainUntil).toBe(lateAt + DAY);
    expect(receive(orphan.state, orphanCancel, lateAt + 1).intents).toEqual([]);
    const reclaimed = reduceEewUnit(orphan.state, { kind: "deadline", clock: clock(lateAt + 15_000) }).state;
    expect(reclaimed.intents).toEqual([]);
    expect(receive(reclaimed, orphanCancel, lateAt + 16_000).intents).toEqual([]);
    expect(receive(restore(reclaimed, lateAt + 17_000).state, orphanCancel, lateAt + 18_000).intents).toEqual([]);
    // P3-NL-T04 (e): 鳴らし直しで期限を延ばした sound の pending は 30,000 ms まで codec が通す。desktop の replayed は通さない。
    const replayed = { ...pendingIntent(), lastAttempt: "failed" as const, replayed: true };
    for (const [length, kind] of [[30_000, "restored"], [30_001, "invalid"]] as const)
      expect(eewUnitCodec.decode({ ...eewUnitCodec.encode(emptyState()), intents: [{ ...replayed, expiresAt: replayed.createdAt + length }] }).kind).toBe(kind);
    expect(eewUnitCodec.decode({ ...eewUnitCodec.encode(emptyState()), intents: [{ ...pendingIntent("training/VXSE43/20240417231454"), replayed: true }] }).kind)
      .toBe("invalid");
    // P3-NL-T04 (f)・AC08: lastAttempt started の pending は復元で外れて鳴らず、印の証拠は unknown、notificationOutcomeUnknown を出す。
    const started = reduceEewUnit(notified.state, { kind: "intentUpdate", clock: clock(BASE_TIME), intentUpdate: { ...notified.intents[1], attempts: 1,
      nextAttemptAt: BASE_TIME, disposition: "pending", lastAttempt: "started", lossReason: null } }).state;
    const back = restore(started, BASE_TIME + 1_000);
    expect([back.state.intents.map((item) => item.channel), back.state.notices[0].deliveryEvidence]).toEqual([["desktop"], "unknown"]);
    expect(back.diagnostics).toContainEqual(expect.objectContaining({ reason: "notificationOutcomeUnknown", unit: "U-E", count: 1 }));
  });

  // P3-NL-T03 の取消の文面（AC10、Q-NL-CANCEL-TEXT の U-E の 3 行）と最終報（AC12、P3-NL-D-FINAL-OVERLAP=A）の行。
  it("P3-NL-T03 acceptance / AC10・AC12: a cancel names its type, hypocenter and time, and only a plain final report is normal", () => {
    const shape = (step: EewUnitStep) => step.intents.map((item) => [item.payload.level, item.payload.title, item.payload.body]);
    const both = (...row: string[]) => [row, row];
    const issued = receive(emptyState(), decodeFixture("77_01_03_240613_VXSE45", "VXSE45"));
    const cancel = decodeFixture("77_01_33_240613_VXSE45", "VXSE45"), at = Date.parse("2024-04-17T23:17:00+09:00");
    // 通知した（証拠 unknown の）報の取消。gate のある取消は震源名と発表時刻（取り消した gate の報）、再起動の後の印だけの取消は family の
    // 記録の時刻だけ、どちらも無ければ種類だけ。
    const delivered = reduceEewUnit(issued.state, { kind: "intentUpdate", clock: clock(BASE_TIME), intentUpdate: issued.intents.map((item) => ({ ...item,
      attempts: 1, nextAttemptAt: BASE_TIME, disposition: "delivered" as const, lossReason: null })) }).state;
    expect(shape(receive(delivered, cancel, at))).toEqual(both("cancel", "[取消] 緊急地震速報（地震動予報）（豊後水道 23:14 発表）",
      "豊後水道 23:14 発表の緊急地震速報（地震動予報）を取り消しました"));
    const restored = reduceEewUnit(emptyState(), { kind: "restore", persisted: eewUnitCodec.encode(delivered), clock: clock(BASE_TIME + 1_000) }).state;
    expect(shape(receive(restored, cancel, at))).toEqual(both("cancel", "[取消] 緊急地震速報（地震動予報）（23:14 発表）",
      "23:14 発表の緊急地震速報（地震動予報）を取り消しました"));
    expect(shape(receive(emptyState(), cancel, at))).toEqual(both("cancel", "[取消] 緊急地震速報（地震動予報）", "緊急地震速報（地震動予報）を取り消しました"));
    // 最終報: 続報の流れの最後は普通の音で本文の頭に「最終報: 」。第 1 報が最終報なら今の音（予報なので warning）のまま「最終報: 」を書く。
    const finalAt = Date.parse("2026-01-01T12:00:30+09:00"), final = decodeFixture("77_01_30_260101_VXSE45_FINAL", "VXSE45");
    const body = "最終報: テスト震源 / M5.0 / 最大予測震度4";
    expect(shape(receive(emptyState(), final, finalAt))).toEqual(both("warning", "緊急地震速報（予報）", body));
    const before = decodeFixture("77_01_30_260101_VXSE45_FINAL", "VXSE45", (xml) => xml.replace(/<NextAdvisory>[^<]*<\/NextAdvisory>/, "")
      .replace("<Serial>30</Serial>", "<Serial>29</Serial>").replace("03:00:30Z", "03:00:29Z").replace("12:00:30+09:00</ReportDateTime>",
        "12:00:29+09:00</ReportDateTime>"), "t03-before-final");
    const followed = receive(receive(emptyState(), before, finalAt).state, final, finalAt);
    expect(shape(followed)).toEqual(both("normal", "緊急地震速報（予報）", body));
  });
});

describe("P3-LIFETIME-AND-EEW-GATE-001 U-E lifetime, horizon and same-version correction", () => {
  const FINAL = "77_01_30_260101_VXSE45_FINAL";
  const at = (iso: string) => Date.parse(iso);
  // EEW の Control/DateTime は報時刻と同じ秒（corpus の 12 通と気象庁のサンプル）なので、報時刻と一緒に替える（P3-VM-AC03）。
  const withReport = (eventId: string, reportDateTime: string) => (xml: string) => xml
    .replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${eventId}</EventID>`)
    .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${reportDateTime}</ReportDateTime>`)
    .replace(/<DateTime>[^<]*<\/DateTime>/, `<DateTime>${reportDateTime}</DateTime>`);
  const deadline = (state: EewUnitState, wallTimeMs: number) => reduceEewUnit(state, { kind: "deadline", clock: clock(wallTimeMs) });

  it("P3-LIFE-T01 regression / AC01,AC02 (F01): 512 final reports reclaim their gates at retainUntil instead of blocking the family forever", () => {
    const start = at("2026-01-01T10:00:00+09:00");
    let filled = receive(emptyState(), decodeFixture(FINAL, "VXSE45", withReport("20260101000000", new Date(start).toISOString()), "f01-0"), start);
    for (let i = 1; i < 512; i++) filled = receive(filled.state, decodeFixture(FINAL, "VXSE45",
      withReport(String(20260101000000 + i), new Date(start + i * 30_000).toISOString()), `f01-${i}`), start + i * 30_000);
    const lastTtl = at("2026-01-01T14:15:45+09:00");
    expect([filled.state.gates.length, filled.state.current.length, filled.state.intents.map((item) => item.channel)])
      .toEqual([512, 512, ["desktop", "sound"]]);
    expect(filled.nextDeadline?.wallTimeMs).toBe(at("2026-01-01T10:02:00+09:00"));
    const quiet = deadline(filled.state, lastTtl);
    const firstRetain = at("2026-01-02T10:00:00+09:00");
    expect([quiet.state.intents.length, quiet.nextDeadline?.wallTimeMs]).toEqual([0, at("2026-01-01T14:16:00+09:00")]);
    const state = quiet.state;
    const fresh = (wallTimeMs: number) => decodeFixture(FINAL, "VXSE45",
      withReport("20260102000000", new Date(wallTimeMs).toISOString()), `f01-new-${wallTimeMs}`);
    // horizon の判定は容量より先なので、報時刻を時計へ寄せて容量に届かせる。
    // P3-EVICT-AC07: 全 gate が報時刻＋10 分を過ぎ current も intent も無いので、拒まず最古の gate を退去して受ける。
    const evicting = receive(state, fresh(firstRetain - 1), firstRetain - 1);
    expect([evicting.decisions[0].decision, evicting.state.gates.length, evicting.diagnostics,
      evicting.state.gates.some((item) => item.subject === "normal/VXSE45/20260101000000")]).toEqual(["changed", 512,
      [{ level: "INFO", component: "eew", reason: "eewCapacityEvicted", unit: "U-E", count: 1 }], false]);
    const reclaimed = deadline(state, firstRetain);
    expect(reclaimed.state.gates).toHaveLength(511);
    expect([reclaimed.decisions, reclaimed.outcomes]).toEqual([[], []]);
    const admitted = receive(reclaimed.state, fresh(firstRetain), firstRetain);
    expect(admitted.decisions[0]).toMatchObject({ decision: "changed", change: "semantic" });
    const later = deadline(admitted.state, start + 90 * 86_400_000);
    expect([later.state.gates.length, later.state.current.length, later.nextDeadline]).toEqual([0, 0, null]);
  });

  it("P3-LIFE-T02 contractBoundary / AC01,AC03,AC08: expiry, horizon, late cancellation, no extension, future skew and gate reclaim", () => {
    const first = decodeFixture("37_01_01_240613_VXSE43", "VXSE43");
    const report = Date.parse(first.reportDateTimeRaw);
    // (1) current は起点＋600,000 ちょうどで失効する。取消ではないので intent・保存世代を作らない。
    const adopted = deadline(receive(emptyState(), first, report).state, report + 15_000).state;
    const kept = deadline(adopted, report + 599_999);
    expect([kept.state, kept.decisions, kept.outcomes]).toEqual([adopted, [], []]);
    const expired = deadline(adopted, report + 600_000);
    expect(expired.state.current).toEqual([]);
    expect(expired.state.gates[0]).toMatchObject({ currentUntil: null, retainUntil: report + 86_400_000 });
    expect(expired.displayChanges).toMatchObject([{ unit: "U-E", after: null, before: { current: adopted.current[0] } }]);
    expect(expired.decisions).toEqual([{ subject: adopted.current[0].subject, operation: "normal", decision: "changed",
      reason: null, change: "semantic", currentEstablished: null }]);
    expect(expired.outcomes).toMatchObject([{ kind: "deadlineApplied", subjects: [{ transition: "expired" }] }]);
    expect([expired.intents, expired.state.intents, expired.state.persistence]).toEqual([[], [], adopted.persistence]);
    expect(expired.nextDeadline).toEqual({ wallTimeMs: report + 86_400_000, monotonicMs: null });

    // (2) 新規 subject の horizon: 599,999 ms は採用、600,000 ms は stale と診断 1 件。
    for (const [age, decision] of [[599_999, "changed"], [600_000, "unchanged"]] as const) {
      const step = receive(emptyState(), first, report + age);
      expect(step.decisions[0].decision).toBe(decision);
      expect(step.diagnostics).toEqual(decision === "changed" ? []
        : [{ level: "WARN", component: "eew", reason: "eewHorizonStale", inputId: first.inputId, unit: "U-E" }]);
      if (decision === "unchanged") expect([step.decisions[0], step.intents, step.outcomes]).toEqual([
        { subject: "normal/VXSE43/20240417231454", operation: "normal", decision: "unchanged", reason: "stale" }, [], []]);
    }

    // (3) 既知 subject: horizon 外の取消は採用（旧 pending の superseded・取消通知・診断なし）、horizon 外の続報は stale（診断なし）。
    const live = receive(emptyState(), first, report + 595_000);
    const attempted = reduceEewUnit(live.state, { kind: "intentUpdate", clock: clock(report + 595_000),
      intentUpdate: { ...live.intents[0], attempts: 1, nextAttemptAt: report + 595_000, disposition: "pending", lastAttempt: "started", lossReason: null } }).state;
    const lateCancel = decodeFixture("37_01_03_240613_VXSE43", "VXSE43", (xml) => xml.replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/,
      `<ReportDateTime>${new Date(report + 1_000).toISOString()}</ReportDateTime>`), "late-cancel");
    const cancelled = receive(attempted, lateCancel, report + 601_000);
    expect(cancelled.decisions[0]).toMatchObject({ decision: "changed" });
    expect([cancelled.state.current, cancelled.diagnostics]).toEqual([[], []]);
    expect(cancelled.intents.map((item) => item.payload.level)).toEqual(["cancel", "cancel"]);
    expect(cancelled.state.intents.filter((item) => live.intents.some((old) => old.id === item.id))).toEqual([]);
    const lateFollowup = receive(live.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43"), Date.parse("2024-04-17T23:15:10+09:00") + 600_000);
    expect([lateFollowup.state, lateFollowup.decisions[0], lateFollowup.diagnostics]).toEqual([live.state,
      { subject: "normal/VXSE43/20240417231454", operation: "normal", decision: "unchanged", reason: "stale" }, []]);

    // (4) duplicate は期限を延ばさない。1 時間未来の報は受信時刻起点の期限になる。
    expect(receive(adopted, first, report + 300_000).state).toBe(adopted);
    const future = receive(emptyState(), first, report - 3_600_000);
    expect(future.state.gates[0]).toMatchObject({ currentUntil: report - 3_000_000, retainUntil: report - 3_600_000 + 86_400_000 });

    // (5) gate の期限回収は decision・outcome を出さない。印も retainUntil（版の起点＋24 時間）で外れ、evidenceUnknownUntil は延ばさない（P3-NL-AC04 (6)）。
    const sent = receive(emptyState(), first, report);
    const delivered = reduceEewUnit(sent.state, { kind: "intentUpdate", clock: clock(report), intentUpdate: sent.intents.map((item) => ({ ...item, attempts: 1, nextAttemptAt: report, disposition: "delivered" as const, lossReason: null })) });
    const withoutCurrent = deadline(delivered.state, report + 600_000).state;
    const gone = deadline(withoutCurrent, report + 86_400_000);
    expect([gone.state.gates, gone.state.notices, gone.decisions, gone.outcomes]).toEqual([[], [], [], []]);
    expect(gone.state.evidenceUnknownUntil).toBe(0);
    // 復元した印は作り直さず持ち越し（preexisting は無い）、同じ期限で外れる。復元の evidenceUnknownUntil（10 分）は今のまま。
    const restored = reduceEewUnit(emptyState(), { kind: "restore", persisted: eewUnitCodec.encode(delivered.state), clock: clock(report + 1_000) });
    const reowned = receive(restored.state, first, report + 2_000);
    expect(reowned.intents).toEqual([]);
    expect(reowned.state.notices[0]).toMatchObject({ firstReportNotified: true, deliveryEvidence: "unknown" });
    const reset = deadline(reowned.state, report + 86_400_000);
    expect([reset.state.gates, reset.state.notices]).toEqual([[], []]);
    expect(reset.state.evidenceUnknownUntil).toBe(report + 601_000);
  });

  it("P3-LIFE-T03 regression / AC04 (F17): a same-version correction after the final report replaces the pending notice without reviving current", () => {
    const report = Date.parse("2026-01-01T12:00:30+09:00");
    // 1 つ目の ForecastInt は最大予測震度、2 つ目は区域の値。
    // 中身を変えた訂正は later 秒だけ後の送信（同じ時刻・同じ Serial の再送は duplicate、P3-VM-AC03）。
    const correction = (intensity: string, warning = false, area = intensity, later = 0) => decodeFixture(FINAL, "VXSE45", (xml) => {
      let position = 0;
      const corrected = sentLater(xml, later).replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")
        .replace(/<From>4<\/From><To>4<\/To>/g, () => {
          const value = position++ === 0 ? intensity : area;
          return `<From>${value}</From><To>${value}</To>`;
        });
      return warning ? corrected.replace("<Headline><Text>テスト地域で地震</Text></Headline>",
        "<Headline><Text>テスト地域で地震</Text><Information type=\"緊急地震速報（府県予報区）\"><Item><Kind><Name>緊急地震速報（警報）</Name>"
        + "<Code>31</Code></Kind><Areas codeType=\"緊急地震速報／府県予報区\"><Area><Name>テスト県</Name><Code>9999</Code></Area></Areas></Item></Information></Headline>")
        : corrected;
    }, `f17-${intensity}-${warning}-${area}-${later}`);
    const three = receive(emptyState(), correction("3"), report);
    const seven = receive(three.state, correction("7", false, "7", 1), report);
    expect(seven.decisions[0]).toMatchObject({ decision: "changed", change: "semantic" });
    expect([seven.state.current.map((item) => item.terminal), seven.state.gates.length]).toEqual([[true], 1]);
    expect(seven.state.intents.map((item) => [item.channel, item.payload.body])).toEqual([
      ["desktop", "最終報: 訂正: テスト震源 / M5.0 / 最大予測震度7"], ["sound", "最終報: 訂正: テスト震源 / M5.0 / 最大予測震度7"]]);
    expect(seven.state.intents.some((item) => three.intents.some((old) => old.id === item.id))).toBe(false);
    expect(receive(seven.state, correction("7", false, "7", 1), report).decisions[0]).toMatchObject({ decision: "unchanged", reason: "duplicate" });
    expect(receive(seven.state, correction("7", true, "7", 2), report).decisions[0]).toMatchObject({ decision: "changed", change: "semantic" });
    // 最大予測震度と warningClass を変えず区域の値だけを訂正した版も差として採用し、旧 pending を差し替える（P3-LIFE-D-F17KEY=A）。
    const regional = receive(seven.state, correction("7", false, "6+", 2), report);
    expect(regional.decisions[0]).toMatchObject({ decision: "changed", change: "semantic" });
    expect(regional.state.current.map((item) => item.terminal)).toEqual([true]);
    expect(regional.state.intents.map((item) => item.payload.body)).toEqual(["最終報: 訂正: テスト震源 / M5.0 / 最大予測震度7", "最終報: 訂正: テスト震源 / M5.0 / 最大予測震度7"]);
    expect(regional.state.intents.some((item) => seven.intents.some((old) => old.id === item.id))).toBe(false);
    expect(receive(regional.state, correction("7", false, "6+", 2), report).decisions[0]).toMatchObject({ decision: "unchanged", reason: "duplicate" });
  });

  // P3-EVICT-T01・T02 の充填: 通常の最終報 512 件（1 秒間隔、各報時刻－skew の時計で受理）。最初の報の intent は delivered にし、
  // 残りの intent は期限で掃く。
  const S = at("2026-01-01T10:00:00+09:00");
  const eviction = (eventId: string, reportMs: number, kind: "final" | "live" | "next" | "cancel" | "training" = "final") =>
    decodeFixture(FINAL, "VXSE45", (xml) => {
      const timed = withReport(eventId, new Date(reportMs).toISOString())(xml);
      const live = timed.replace(/<NextAdvisory>[^<]*<\/NextAdvisory>/, "");
      return kind === "live" ? live : kind === "next" ? live.replace("<Serial>30</Serial>", "<Serial>31</Serial>")
        : kind === "cancel" ? timed.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>")
        : kind === "training" ? withOperation(timed, "training") : timed;
    }, `evict-${kind}-${eventId}-${reportMs}`);
  const fillFinal = (skewMs: number) => {
    let state = emptyState();
    for (let i = 0; i < 512; i++) {
      const step = receive(state, eviction(String(20260101000000 + i), S + i * 1_000), S + i * 1_000 - skewMs);
      state = i !== 0 ? step.state : reduceEewUnit(step.state, { kind: "intentUpdate", clock: clock(S - skewMs),
        intentUpdate: step.intents.map((item) => ({ ...item, attempts: 1, nextAttemptAt: S - skewMs, disposition: "delivered" as const, lossReason: null })) }).state;
    }
    return deadline(state, S + 511_000 - skewMs + 15_000).state;
  };
  const removed = (before: EewUnitState, after: EewUnitState) => {
    const kept = new Set(after.gates.map((item) => item.subject));
    return before.gates.map((item) => item.subject).filter((subject) => !kept.has(subject));
  };
  const capacityEvicted = { level: "INFO", component: "eew", reason: "eewCapacityEvicted", unit: "U-E", count: 1 };
  const stale = (eventId: string) => ({ subject: `normal/VXSE45/${eventId}`, operation: "normal", decision: "unchanged", reason: "stale" });

  it("P3-EVICT-T01 contractBoundary / AC01,AC03,AC04: a full normal family evicts its oldest aged gate from report + 600,000 ms only", () => {
    const filled = fillFinal(0);
    expect([filled.gates.length, filled.current.length, filled.intents.length]).toEqual([512, 105, 0]);
    const w0 = S + 600_000;
    const refused = receive(filled, eviction("20260102000000", w0 - 1, "live"), w0 - 1);
    expect(refused.decisions[0].decision).toBe("capacityExceeded");
    expect(refused.state).toBe(filled);
    const admitted = receive(filled, eviction("20260102000000", w0, "live"), w0);
    expect(admitted.decisions[0]).toMatchObject({ decision: "changed", change: "semantic" });
    expect([removed(filled, admitted.state), admitted.state.gates.length, admitted.diagnostics])
      .toEqual([["normal/VXSE45/20260101000000"], 512, [capacityEvicted]]);
    expect(admitted.displayChanges).toMatchObject([{ subject: "normal/VXSE45/20260102000000", before: null }]);
    expect(eewUnitCodec.decode(JSON.parse(JSON.stringify(eewUnitCodec.encode(admitted.state))))).toMatchObject({ kind: "restored" });

    // training/test を先に退去し、training の受理は normal を退去しない。
    const mixed = receive({ ...filled, gates: filled.gates.filter((item) => item.subject !== "normal/VXSE45/20260101000005") },
      eviction("20260101000005", S + 5_000, "training"), w0).state;
    expect(removed(mixed, receive(mixed, eviction("20260102000000", w0, "live"), w0).state)).toEqual(["training/VXSE45/20260101000005"]);
    const training = receive(filled, eviction("20260102000001", w0, "training"), w0);
    expect(training.decisions[0].decision).toBe("capacityExceeded");
    expect(training.state).toBe(filled);
    // 最古の gate と同じ subject の intent があれば、次に古い退去できる gate を退去する。
    const owned = { ...filled, intents: [pendingIntent("normal/VXSE45/20260101000000", w0)] };
    expect(removed(owned, receive(owned, eviction("20260102000000", w0 + 1_000, "live"), w0 + 1_000).state))
      .toEqual(["normal/VXSE45/20260101000001"]);

    // 報時刻が 15 分未来: 受信＋700,000 ms（起点 base＋10 分は過ぎた）では退去せず、報時刻＋10 分で退去し、その後の再送は stale。
    const ahead = fillFinal(900_000);
    const early = S - 900_000 + 700_000;
    expect(receive(ahead, eviction("20260102000000", early, "live"), early).decisions[0].decision).toBe("capacityExceeded");
    const late = receive(ahead, eviction("20260102000000", w0, "live"), w0);
    expect(removed(ahead, late.state)).toEqual(["normal/VXSE45/20260101000000"]);
    const resent = receive(late.state, eviction("20260101000000", S), w0);
    expect([resent.decisions[0], resent.diagnostics.map((item) => item.reason)]).toEqual([stale("20260101000000"), ["eewHorizonStale"]]);
  });

  it("P3-EVICT-T02 contractBoundary / AC02: reports of an evicted EventID neither revive it nor repeat its notice, except the fixed residual risks", () => {
    const filled = fillFinal(0);
    const w0 = S + 600_000;
    const w1 = S + 601_000;
    const evicted = receive(filled, eviction("20260102000000", w0, "live"), w0).state;
    // B7 → P3-NL-AC04 (6): 印は gate の退去で消えず証拠を持ち越すので、evidenceUnknownUntil を延ばさない。
    expect(evicted.notices.find((item) => item.eventId === "20260101000000")?.deliveryEvidence).toBe("unknown");
    expect(evicted.evidenceUnknownUntil).toBe(0);
    // B1: 退去した最終報の再送は stale と診断 1 件（gate があれば duplicate）。
    const resend = eviction("20260101000000", S);
    expect(receive(filled, resend, w0).decisions[0]).toMatchObject({ decision: "unchanged", reason: "duplicate" });
    const again = receive(evicted, resend, w0);
    expect(again.state).toBe(evicted);
    expect([again.decisions[0], again.intents, again.diagnostics.map((item) => item.reason)])
      .toEqual([stale("20260101000000"), [], ["eewHorizonStale"]]);
    // B4・残存リスク(2): 報時刻から 10 分以上遅れた取消は捨てる（gate があれば取消の通知 2 件）。
    const lateCancel = eviction("20260101000000", S + 500, "cancel");
    expect(receive(filled, lateCancel, w1).intents.map((item) => item.payload.level)).toEqual(["cancel", "cancel"]);
    // P3-NL-AC04 (5): 退去で gate を失っても印の記録があれば既知として採用し、印の証拠（unknown）で取消を通知する。
    const known = receive(evicted, lateCancel, w1);
    expect([known.decisions[0].decision, known.intents.map((item) => item.payload.level)]).toEqual(["changed", ["cancel", "cancel"]]);
    // B5・残存リスク(4): horizon 内の取消は退去できる別の gate を退去して採用し通知する（gate が残り unattempted なら通知 0）。
    // 退去できる gate が無ければ capacityExceeded。
    const cancel1 = (wallTimeMs: number) => eviction("20260101000001", wallTimeMs, "cancel");
    expect(receive(evicted, cancel1(w1), w1).intents).toEqual([]);
    const twice = receive(evicted, eviction("20260102000001", w1, "live"), w1).state;
    expect(removed(evicted, twice)).toEqual(["normal/VXSE45/20260101000001"]);
    expect(receive(twice, cancel1(w1), w1).decisions[0].decision).toBe("capacityExceeded");
    const w2 = S + 602_000;
    const cancelled = receive(twice, cancel1(w2), w2);
    // P3-NL-AC04 (6): 退去で消えない印の証拠（unattempted、通知を試みていない）で決めるので、取消を通知しない。
    expect([removed(twice, cancelled.state), cancelled.diagnostics, cancelled.intents.map((item) => item.payload.level)])
      .toEqual([["normal/VXSE45/20260101000002"], [capacityEvicted], []]);
    // B6 → P3-NL-AC04 (6): 退去した版の報時刻から 10 分以上経って届いた新しい版は新規の current になるが、印の latch が残るので通知しない
    // （残存リスク(3) は消える）。最後の版の 2 秒後に出て 599 秒遅れて届いた続報も同じ。
    for (const reportMs of [w1, S + 2_000]) {
      const next = eviction("20260101000000", reportMs, "next");
      expect(receive(filled, next, w1).intents).toEqual([]);
      const revived = receive(evicted, next, w1);
      expect([revived.outcomes[0].subjects[0].transition, revived.intents.map((item) => item.transition)])
        .toEqual(["activated", []]);
    }
  });

  // P3-NL-T03 の行（P3-NL-AC04 (5) の (a)(b)）: gate も印も無い EventID への取消は、family の 512 が満ちた capacityExceeded でも、B12 で捨てる
  // ときも、gate・current を作らずに取消を通知し（印の証拠は unknown）、受け直しても鳴らない。
  it("P3-NL-T03 contractBoundary / AC04 (5): a mark-less cancel refused by capacity or by B12 still notifies once", () => {
    const filled = fillFinal(0);
    const w0 = S + 600_000;
    const full = receive(filled, eviction("20260102000009", w0 - 1, "cancel"), w0 - 1);
    expect([full.decisions[0].decision, full.state.gates, full.intents.map((item) => item.payload.level)])
      .toEqual(["capacityExceeded", filled.gates, ["cancel", "cancel"]]);
    expect(full.state.notices.find((item) => item.eventId === "20260102000009")?.deliveryEvidence).toBe("unknown");
    expect(receive(full.state, eviction("20260102000009", w0 - 1, "cancel"), w0).intents).toEqual([]);
    const evicted = receive(filled, eviction("20260102000000", w0, "live"), w0).state;
    const b12 = receive(evicted, eviction("20260101999999", S, "cancel"), S + 1);
    expect([b12.decisions[0], b12.diagnostics.map((item) => item.reason), b12.intents.map((item) => item.payload.level)])
      .toEqual([stale("20260101999999"), ["eewHorizonStale"], ["cancel", "cancel"]]);
    expect(receive(b12.state, eviction("20260101999999", S, "cancel"), S + 2).intents).toEqual([]);
  });

  // 実不具合の再発防止（P3-EVICT-AC01(7)、レビューの P2-1）: A の退去 → 古い B の配送の完了 → 時計の後退 → A の再送で、
  // B を退去して A を新規として採り直さない。
  it("P3-EVICT-T03 regression / AC01,AC02 (B12): after the clock steps back, a resent evicted report stays stale instead of evicting an older gate", () => {
    const filled = fillFinal(0);
    const w1 = S + 601_000;
    // B（最古）は遅れた取消の pending があるので退去されず、次に古い A を退去する。
    const lateCancel = receive(filled, eviction("20260101000000", S + 500, "cancel"), w1);
    expect(lateCancel.intents).toHaveLength(2);
    const evictedA = receive(lateCancel.state, eviction("20260102000000", w1, "live"), w1).state;
    expect(removed(lateCancel.state, evictedA)).toEqual(["normal/VXSE45/20260101000001"]);
    const deliveredB = reduceEewUnit(evictedA, { kind: "intentUpdate", clock: clock(w1), intentUpdate: lateCancel.intents.map((item) => ({ ...item, attempts: 1, nextAttemptAt: w1, disposition: "delivered" as const, lossReason: null })) }).state;
    expect(deliveredB.intents.some((item) => item.subject === "normal/VXSE45/20260101000000")).toBe(false);
    // 取消で B の gate の報時刻は S＋500。時計を B が退去でき A が horizon 内の時刻へ戻す。
    const back = S + 600_500;
    const resent = receive(deliveredB, eviction("20260101000001", S + 1_000), back);
    expect(resent.state).toBe(deliveredB);
    expect([resent.decisions[0], resent.intents, resent.diagnostics.map((item) => item.reason)])
      .toEqual([stale("20260101000001"), [], ["eewHorizonStale"]]);
  });
});

// P3-EEW-FACTS-001: 採った報の受信の outcome だけが facts.report（EewReportFacts）を持つ。
describe("P3 EEW report facts", () => {
  const stepAt = (state: EewUnitState, file: string, headType: "VXSE43" | "VXSE45") => {
    const material = decodeFixture(file, headType);
    return receive(state, material, Date.parse(material.reportDateTimeRaw));
  };
  const subjectOf = (step: EewUnitStep) => {
    const outcome = step.outcomes[0];
    if (outcome == null || outcome.kind !== "accepted") throw new Error("no accepted outcome");
    return outcome.subjects[0];
  };
  type JsonValue = import("../../contracts/p2-shared-runtime.types").JsonValue;
  // facts は JsonValue なので、as で言い換えず型を絞って中身を読む。
  const isList = (value: JsonValue | undefined): value is readonly JsonValue[] => Array.isArray(value);
  const objectOf = (value: JsonValue | undefined) => {
    if (value == null || typeof value !== "object" || isList(value)) throw new Error("not an object");
    return value;
  };
  const areasOf = (value: JsonValue | undefined) => {
    const areas = objectOf(value).areas;
    if (!isList(areas)) throw new Error("no areas");
    return areas;
  };
  const empty = { headline: null, hypocenter: null, landOrSea: null, originTimeRaw: null, arrivalTimeRaw: null,
    coordinate: null, magnitude: null, accuracy: null, isAssumedHypocenter: false, maxIntChangeReasonRaw: null,
    maxLgInt: null, areas: [], nextAdvisory: null, cancelText: null, warningComment: null };

  // 受入条件 P3-EWF-AC01・AC02 / corpus 履歴（fixture→期待状態）。
  it("P3-EWF-T01 acceptance / AC01,AC02: reads the report facts of the adopted report from four fixtures", () => {
    const warned = stepAt(emptyState(), "37_01_01_240613_VXSE43", "VXSE43");
    const warnedSubject = subjectOf(warned);
    expect(warnedSubject.transition).toBe("activated");
    // 既存の facts の key（family・serial・terminal・eventId・warningClass、取消以外は prediction）が残る。
    expect(warnedSubject.facts).toMatchObject({ family: "VXSE43", serial: 1, terminal: false, eventId: "20240417231454",
      warningClass: "warning", prediction: expect.anything() });
    const areas = areasOf(warnedSubject.facts.report);
    expect(areas).toHaveLength(9);
    expect(areas.map((item) => objectOf(item).code))
      .toEqual(areasOf(warnedSubject.facts.prediction).map((item) => objectOf(item).code));
    expect({ ...objectOf(warnedSubject.facts.report), areas: areas.slice(0, 2) }).toEqual({
      headline: "豊後水道で地震　四国　九州　中国で強い揺れ", hypocenter: "豊後水道", landOrSea: "海域",
      originTimeRaw: "2024-04-17T23:14:48+09:00", arrivalTimeRaw: "2024-04-17T23:14:54+09:00",
      coordinate: { raw: "+33.2+132.4-30000/", description: "北緯３３．２度　東経１３２．４度　深さ　３０ｋｍ", condition: null },
      magnitude: { raw: "5.8", description: "Ｍ５．８", condition: null },
      accuracy: { epicenterRank: "4", depthRank: "4", magnitudeRank: "4", magnitudeCalculationCount: "5" },
      isAssumedHypocenter: false, maxIntChangeReasonRaw: "0", maxLgInt: { from: "1", to: "1" },
      areas: [
        { code: "622", name: "愛媛県南予", lgInt: { from: "0", to: "0" }, arrivalTimeRaw: null, kindCodeRaw: "11" },
        { code: "632", name: "高知県西部", lgInt: { from: "0", to: "0" }, arrivalTimeRaw: "2024-04-17T23:15:02+09:00", kindCodeRaw: "10" },
      ],
      nextAdvisory: null, cancelText: null, warningComment: "強い揺れに警戒してください。",
    });

    const cancelled = subjectOf(stepAt(warned.state, "37_01_03_240613_VXSE43", "VXSE43"));
    expect(cancelled.transition).toBe("cancelled");
    expect(cancelled.facts).toMatchObject({ family: "VXSE43", serial: 2, terminal: true, eventId: "20240417231454", warningClass: "warning" });
    expect(cancelled.facts).not.toHaveProperty("prediction");
    expect(cancelled.facts.report).toEqual({ ...empty, headline: "緊急地震速報（警報）を取り消します。",
      cancelText: "先ほどの、緊急地震速報（警報）を取り消します。" });

    const final = subjectOf(stepAt(emptyState(), "77_01_30_260101_VXSE45_FINAL", "VXSE45"));
    expect(final.transition).toBe("released");
    expect(final.facts).toMatchObject({ family: "VXSE45", serial: 30, terminal: true, eventId: "20260101120000",
      warningClass: "forecast", prediction: expect.anything() });
    expect(final.facts.report).toMatchObject({ coordinate: { condition: null },
      nextAdvisory: "この情報をもって、緊急地震速報：最終報とします。",
      accuracy: null, maxLgInt: null, maxIntChangeReasonRaw: null, landOrSea: null });

    const plum = subjectOf(stepAt(emptyState(), "77_02_01_260101_VXSE45_PLUM", "VXSE45"));
    expect(plum.transition).toBe("activated");
    expect(plum.facts).toMatchObject({ family: "VXSE45", serial: 3, terminal: false, eventId: "20260101090005",
      warningClass: "forecast", prediction: expect.anything() });
    expect(plum.facts.report).toMatchObject({ headline: "", coordinate: { condition: null }, isAssumedHypocenter: true,
      maxIntChangeReasonRaw: "9", landOrSea: "内陸", maxLgInt: { from: "0", to: "0" },
      accuracy: { epicenterRank: "1", depthRank: "1", magnitudeRank: "8", magnitudeCalculationCount: "0" } });
    expect(areasOf(plum.facts.report).every((item) => objectOf(item).lgInt == null)).toBe(true);
  });

  // 契約境界 P3-EWF-AC02 (3)・AC05: report は受信の outcome だけで、state・view・codec・intent・診断・表示に漏れない。
  it("P3-EWF-T02 contractBoundary / AC02 (3): report-only text stays out of every other surface of the step", () => {
    const step = stepAt(emptyState(), "37_01_01_240613_VXSE43", "VXSE43");
    expect(JSON.stringify(subjectOf(step).facts)).toContain("高知県西部");
    const others = JSON.stringify([step.state.gates, eewUnitCodec.encode(step.state), step.intents, step.diagnostics]), shown = JSON.stringify([step.state.current, toEewView(step.state), step.displayChanges]);
    for (const text of ["高知県西部", "2024-04-17T23:15:02+09:00", "+33.2+132.4-30000/"]) expect(others).not.toContain(text);
    expect(shown).toContain("+33.2+132.4-30000/"); // P4-DW-AC06 (2): B0 の例外で current と view に震央（Coordinate の生の字）が載る。gates・encode・intents・diagnostics には載らない（上の行）
  });
});

// P4-EEW-NO-INTENSITY-001（台帳 98）: 深さ 150km 超・観測点 1 点の EEW は Body/Intensity を持たない（解説資料 Ⅱ.21-7、
// sources/manual/地震火山関連_解説資料.txt:4175〜:4180）。手製の形は fixture から解説資料が出現しないとする要素だけを消して作る。
describe("P4 EEW without Intensity", () => {
  const noIntensity = (xml: string) => xml.replace(/<Intensity>[\s\S]*<\/Intensity>/, "");
  // VXSE43 は Body/Comments（WarningComment）も消す。Comments は警報を発表している Pref・Area があるときだけ出る（:4787〜:4793）。
  const noIntensity43 = (xml: string) => noIntensity(xml).replace(/<Comments>[\s\S]*<\/Comments>/, "");
  type JsonValue = import("../../contracts/p2-shared-runtime.types").JsonValue;
  const isList = (value: JsonValue | undefined): value is readonly JsonValue[] => Array.isArray(value);
  const missing = { kind: "missing" };
  const unknownPrediction = { maximum: { from: missing, to: missing, condition: null, description: null }, areas: [] };
  const reportOf = (step: ReturnType<typeof receive>) => {
    const outcome = step.outcomes[0];
    if (outcome == null || outcome.kind !== "accepted") throw new Error("no accepted outcome");
    const report = outcome.subjects[0].facts.report;
    if (report == null || typeof report !== "object" || isList(report)) throw new Error("no report");
    return report;
  };

  // 受入条件 P4-ENI-AC01: Intensity の無い報を受け、震源・M・深さを元の fixture と同じに読む。
  it("P4-ENI-T01 acceptance / AC01: accepts a VXSE45 and a VXSE43 without Intensity and keeps the hypocenter facts", () => {
    for (const [file, head, edit, warningClass] of [["77_01_01_240613_VXSE45", "VXSE45", noIntensity, "forecast"],
      ["37_01_01_240613_VXSE43", "VXSE43", noIntensity43, "warning"]] as const) {
      const original = receive(emptyState(), decodeFixture(file, head));
      const step = receive(emptyState(), decodeFixture(file, head, edit));
      expect(step.decisions[0]).toMatchObject({ decision: "changed" });
      expect(step.state.current[0]).toMatchObject({ warningClass, prediction: unknownPrediction, reportAreas: [],
        maxLgInt: null, detectOnly: false });
      const [before, after] = [original.state.current[0], step.state.current[0]];
      expect([after.hypocenterName, after.magnitude, after.depthRaw, after.coordinateRaw])
        .toEqual([before.hypocenterName, before.magnitude, before.depthRaw, before.coordinateRaw]);
      const [reportBefore, reportAfter] = [reportOf(original), reportOf(step)];
      for (const key of ["hypocenter", "coordinate", "magnitude", "originTimeRaw"] as const)
        expect(reportAfter[key]).toEqual(reportBefore[key]);
      expect([reportAfter.maxLgInt, reportAfter.maxIntChangeReasonRaw, reportAfter.areas]).toEqual([null, null, []]);
    }
  });

  // 受入条件 P4-ENI-AC03: 通知はほかの EEW と同じ判定で、本文の最大予測震度は既定の「不明」。
  it("P4-ENI-T02 acceptance / AC03: notifies like any EEW, once per report, and shows the latest prediction", () => {
    const forecast = decodeFixture("77_01_01_240613_VXSE45", "VXSE45", noIntensity);
    const first = receive(emptyState(), forecast);
    expect(first.intents.map((item) => [item.channel, item.payload.level])).toEqual([["desktop", "warning"], ["sound", "warning"]]);
    expect(first.intents[0].payload.body).toContain("最大予測震度不明");
    expect(receive(first.state, forecast).intents).toEqual([]);
    const warning = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43", noIntensity43));
    expect(warning.intents.map((item) => item.payload.level)).toEqual(["critical", "critical"]);
    const known = receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45"));
    const later = receive(known.state, decodeFixture("77_01_03_240613_VXSE45", "VXSE45", noIntensity));
    expect(later.intents).toEqual([]);
    expect(later.state.current[0].prediction).toEqual(unknownPrediction);
  });

  // 契約境界 P4-ENI-AC01・AC02: 断るのは Intensity があって Forecast か全体の ForecastInt が無い報と、Intensity の開き閉じの tag だけが欠けた報。
  it("P4-ENI-T03 contractBoundary / AC02: still refuses a broken Intensity and a Forecast left directly under Body", () => {
    const cases: readonly (readonly [(xml: string) => string, string])[] = [
      [(xml) => xml.replace("<Intensity>", "").replace("</Intensity>", ""), "requiredStructureInvalid"],
      [(xml) => xml.replace(/<ForecastInt>[\s\S]*?<\/ForecastInt>/, ""), "requiredStructureMissing"],
      // 統合担当の決め（D-BODY-FORECAST=A と同じ考え）: Body 直下の ForecastInt だけの報も、最大予測震度を黙って捨てず断る。
      [(xml) => xml.replace(/<\/?(?:Intensity|Forecast)>/g, ""), "requiredStructureInvalid"],
    ];
    for (const [edit, reason] of cases) {
      const state = emptyState();
      const rejected = receive(state, decodeFixture("77_01_01_240613_VXSE45", "VXSE45", edit));
      expect(rejected.decisions[0]).toMatchObject({ decision: "rejected", reason });
      expect(rejected.state).toBe(state);
    }
  });
});

// 受入条件 P4-RL-T01（表 §1.2 の U-E の行、P4-RL-AC02 (5)）: eew.ts の changed が付けた語。押し出しは evicted、期限は expired、取消は cancelled、最終報は ended。
it("P4-RL-T01 acceptance / P4-RL-AC02 (5): U-E removals are evicted, expired, cancelled and ended", () => {
  const removals = (step: EewUnitStep) => step.displayChanges.flatMap((change) => change.after == null ? [[change.subject, change.removal]] : []);
  const material = (id: number, operation: Operation) => decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => withOperation(xml, operation)
    .replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${String(id).padStart(14, "0")}</EventID>`), `${operation}-${id}-rl`);
  const operations = ["normal", "training", "test"] as const;
  const full = Array.from({ length: 512 }, (_, index) => material(index + 1, operations[index % 3])).reduce((state, input) => receive(state, input).state, emptyState());
  const first = receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43")).state, SUBJECT = first.current[0].subject;
  const final = decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) => xml.replace("</Body>", "<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory></Body>"));
  expect([
    removals(receive(full, material(9000, "normal"))),
    removals(reduceEewUnit(first, { kind: "deadline", clock: clock(Date.parse("2024-04-17T14:14:59Z") + 600_000) })),
    removals(reduceEewUnit(receive(first, decodeFixture("37_01_03_240613_VXSE43", "VXSE43")).state, { kind: "deadline", clock: clock(BASE_TIME + 600_000) })),
    removals(reduceEewUnit(receive(first, final).state, { kind: "deadline", clock: clock(BASE_TIME + 600_000) })),
  ]).toEqual([
    [["test/VXSE43/00000000000003", "evicted"]],
    [[SUBJECT, "expired"]],
    [[SUBJECT, "cancelled"]],
    [[SUBJECT, "ended"]],
  ]);
});

// ---- P4-EEW-DISPLAY-001（表 §3・§9）: 報時刻 seconds 秒（23:14:59 起点）の X の報。Control/DateTime は報時刻＋control 秒。 ----
const P4_T0 = Date.parse("2024-04-17T23:14:59+09:00"), P4_X = "20240417231454", P4_HEADLINE = "緊急地震速報（警報）を取り消します。";
let p4Inputs = 0;
function p4Report(family: "VXSE43" | "VXSE45", kind: "live" | "final" | "cancel", seconds: number,
  options: Readonly<{ eventId?: string; control?: number; operation?: Operation }> = {}): DecodedMaterial {
  const file = family === "VXSE45" ? "77_01_01_240613_VXSE45" : kind === "cancel" ? "37_01_03_240613_VXSE43" : "37_01_01_240613_VXSE43";
  const reportMs = P4_T0 + seconds * 1000, jst = new Date(reportMs + 9 * 3_600_000).toISOString().replace(".000Z", "+09:00");
  return decodeFixture(file, family, (xml) => {
    const out = withOperation(xml, options.operation ?? "normal")
      .replace(/<DateTime>[^<]*<\/DateTime>/, `<DateTime>${new Date(reportMs + (options.control ?? 0) * 1000).toISOString()}</DateTime>`)
      .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${jst}</ReportDateTime>`)
      .replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${options.eventId ?? P4_X}</EventID>`);
    return kind === "final" ? out.replace("</Body>", "<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory></Body>")
      : kind === "cancel" && family === "VXSE45" ? out.replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>") : out;
  }, `p4-${++p4Inputs}`);
}
const p4At = (seconds: number) => P4_T0 + seconds * 1000;
const p4Subject = (family: "VXSE43" | "VXSE45", eventId = P4_X) => `normal/${family}/${eventId}`;
const p4Receive = (state: EewUnitState, material: DecodedMaterial, seconds: number, basis?: "verified" | "awaiting" | "unverified") =>
  reduceEewUnit(state, { kind: "receive", material, clock: clock(p4At(seconds)), basis });
const p4Tick = (state: EewUnitState, seconds: number) => reduceEewUnit(state, { kind: "deadline", clock: clock(p4At(seconds)) });
// 通知の証拠を作る（表 §9.3 の (1)）: その step の intent を配送済みにする。
const p4Delivered = (step: EewUnitStep, seconds: number) => reduceEewUnit(step.state, { kind: "intentUpdate", clock: clock(p4At(seconds)),
  intentUpdate: step.intents.map((item) => ({ ...item, attempts: 1, nextAttemptAt: p4At(seconds), disposition: "delivered" as const, lossReason: null })) }).state;
const p4Diffs = (step: EewUnitStep) => step.displayChanges.map((change) => [change.subject, change.after == null ? change.removal : "shown"]);
const p4Gate = (state: EewUnitState, family: "VXSE43" | "VXSE45") => state.gates.find((gate) => gate.subject === p4Subject(family))?.currentUntil;
const p4Live = (state: EewUnitState) => state.current.filter((item) => !item.terminal).length;
const p4Sounds = (...steps: EewUnitStep[]) => steps.reduce((sum, step) => sum + step.intents.filter((item) => item.channel === "sound").length, 0);

describe("P4-EEW-T01 acceptance / P4-EEW-AC01: terminal currents (表 §3・§9.1・§9.2 の U-E の行)", () => {
  it("S1・S4b: a final report keeps a terminal current for 2 minutes, a late final creates none and ends the other family", () => {
    const final = p4Receive(emptyState(), p4Report("VXSE43", "final", 0), 1);
    expect([final.state.current[0]?.terminal, final.state.current[0]?.cancel, p4Gate(final.state, "VXSE43")]).toEqual([true, undefined, p4At(0) + 120_000]);
    const n45 = p4Receive(emptyState(), p4Report("VXSE45", "live", 0), 1);
    const late = p4Receive(n45.state, p4Report("VXSE43", "final", 10), 200);
    expect([late.state.current, p4Diffs(late)]).toEqual([[], [[p4Subject("VXSE45"), "ended"]]]);
  });

  it("S2・S3・(b)(c): a cancel copies the winner into a cancel current, even when only the other family had a current, and ends that family", () => {
    const n43 = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1);
    const cancel = p4Receive(n43.state, p4Report("VXSE43", "cancel", 30), 31);
    expect(cancel.state.current).toHaveLength(1);
    expect(cancel.state.current[0]).toMatchObject({ terminal: true, source: { infoTypeRaw: "取消" }, hypocenterName: n43.state.current[0].hypocenterName,
      cancel: { reportDateTimeRaw: "2024-04-17T23:14:59+09:00", text: P4_HEADLINE }, prediction: { areas: [] }, reportAreas: [], magnitude: null });
    expect(p4Gate(cancel.state, "VXSE43")).toBe(p4At(30) + 600_000);
    const n45 = p4Receive(emptyState(), p4Report("VXSE45", "live", 0), 1);
    const other = p4Receive(n45.state, p4Report("VXSE43", "cancel", 30), 31);
    // 作る差分を消す差分より前に出す（表 §9.1 (m) の 7）。
    expect(p4Diffs(other)).toEqual([[p4Subject("VXSE43"), "shown"], [p4Subject("VXSE45"), "cancelled"]]);
    expect([other.state.current.map((item) => item.subject), p4Gate(other.state, "VXSE45")]).toEqual([[p4Subject("VXSE43")], null]);
    expect(p4Diffs(p4Receive(emptyState(), p4Report("VXSE43", "cancel", 30), 31))).toEqual([]);
  });

  it("(c)(d)・(m) の 7: a terminal report ends the other family after its own diff, a live report replaces the other family's terminal current", () => {
    const f43 = p4Receive(emptyState(), p4Report("VXSE43", "final", 0), 1);
    expect(p4Diffs(p4Receive(f43.state, p4Report("VXSE45", "final", 10), 11))).toEqual([[p4Subject("VXSE45"), "shown"], [p4Subject("VXSE43"), "ended"]]);
    expect(p4Diffs(p4Receive(f43.state, p4Report("VXSE45", "cancel", 10), 11))).toEqual([[p4Subject("VXSE45"), "shown"], [p4Subject("VXSE43"), "cancelled"]]);
    const replaced = p4Receive(f43.state, p4Report("VXSE45", "live", 10), 11);
    expect([p4Diffs(replaced), p4Gate(replaced.state, "VXSE43"), p4Live(replaced.state)]).toEqual([[[p4Subject("VXSE45"), "shown"], [p4Subject("VXSE43"), "replaced"]], null, 1]);
  });

  it("(e) J6: the original report time comes from the winner before the cancel, also across a second cancel of the other family", () => {
    const n45 = p4Receive(emptyState(), p4Report("VXSE45", "live", -5), 1);
    const c43 = p4Receive(n45.state, p4Report("VXSE43", "cancel", 10), 11);
    const c45 = p4Receive(c43.state, p4Report("VXSE45", "cancel", 20), 21);
    expect(c45.state.current.map((item) => [item.subject, item.cancel?.reportDateTimeRaw])).toEqual([[p4Subject("VXSE45"), "2024-04-17T23:14:54+09:00"]]);
    const f45 = p4Receive(emptyState(), p4Report("VXSE45", "final", -3), 1);
    expect(p4Receive(f45.state, p4Report("VXSE43", "cancel", 10), 11).state.current[0].cancel?.reportDateTimeRaw).toBe("2024-04-17T23:14:56+09:00");
    // P4-EEX-T01 (3): 生きている 2 種類のうち、報の時刻の新しい側を写す。どちらの種類が古くても、どちらを先に受けても同じ。
    for (const [older, newer] of [["VXSE43", "VXSE45"], ["VXSE45", "VXSE43"]] as const)
      for (const received of [[[older, 0], [newer, 10]], [[newer, 10], [older, 0]]] as const) {
        const both = received.reduce((state, [family, seconds]) => p4Receive(state, p4Report(family, "live", seconds), 11).state, emptyState());
        expect(p4Live(both)).toBe(2);
        expect(p4Receive(both, p4Report("VXSE43", "cancel", 20), 21).state.current.map((item) => item.cancel?.reportDateTimeRaw)).toEqual(["2024-04-17T23:15:09+09:00"]);
      }
  });

  it("S10・(j): after a cancel a newer report is a fresh current, the same cancel and final are duplicates, expiry only removes", () => {
    const n43 = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1);
    const cancel = p4Receive(n43.state, p4Report("VXSE43", "cancel", 10), 11);
    const fourth = p4Receive(cancel.state, p4Report("VXSE43", "live", 20), 21);
    expect(fourth.state.current[0].terminal).toBe(false);
    expect(fourth.outcomes[0]).toMatchObject({ subjects: [{ transition: "activated" }] });
    expect(p4Receive(cancel.state, p4Report("VXSE43", "cancel", 10), 12).decisions[0]).toMatchObject({ reason: "duplicate" });
    const final = p4Receive(emptyState(), p4Report("VXSE43", "final", 0), 1);
    expect(p4Receive(final.state, p4Report("VXSE43", "final", 0), 2).decisions[0]).toMatchObject({ reason: "duplicate" });
    const expired = p4Tick(cancel.state, 10 + 600);
    expect([p4Diffs(expired), expired.decisions, expired.outcomes, expired.state.current]).toEqual([[[p4Subject("VXSE43"), "cancelled"]], [], [], []]);
    // intent の失効（deliveryOnly）と分けるため、配送済みの state で期限を当てる。
    const ended = p4Tick(p4Delivered(final, 1), 120);
    expect([p4Diffs(ended), ended.decisions, ended.outcomes]).toEqual([[[p4Subject("VXSE43"), "ended"]], [], []]);
    // view は終端の current を数えない（旧の画面と要約、AC01 (8)）。
    expect([toEewView(cancel.state).current, toEewView(cancel.state).activeCount, toEewView(final.state).activeCount]).toEqual([[], 0, 0]);
  });

  it("OLDER-AFTER-TERMINAL=B・LATE-CANCEL=A・CANCEL-AFTER-EXPIRY=A", () => {
    const f43 = p4Receive(emptyState(), p4Report("VXSE43", "final", 5), 6);
    expect(p4Receive(f43.state, p4Report("VXSE45", "live", 0), 7).state.current.map((item) => [item.subject, item.terminal])).toEqual([[p4Subject("VXSE43"), true]]);
    const late43 = p4Receive(emptyState(), p4Report("VXSE43", "final", 180), 180);
    expect(p4Receive(late43.state, p4Report("VXSE45", "final", 0), 185).state.current.map((item) => [item.subject, item.terminal])).toEqual([[p4Subject("VXSE43"), true]]);
    const n43 = p4Receive(emptyState(), p4Report("VXSE43", "live", 1000), 1000);
    const lateCancel = p4Receive(n43.state, p4Report("VXSE43", "cancel", 399, { control: 700 }), 1001);
    expect([lateCancel.state.current, p4Diffs(lateCancel)]).toEqual([[], [[p4Subject("VXSE43"), "cancelled"]]]);
    const afterExpiry = p4Receive(p4Tick(f43.state, 5 + 120).state, p4Report("VXSE43", "cancel", 130), 131);
    expect(afterExpiry.state.current).toEqual([]);
  });

  it("CROSS-FAMILY-SOUND=B: the cancel sound counts of 表 §9.3 scenes 3・5・6・8・9 follow column B", () => {
    const both = () => {
      const n43 = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1);
      const n45 = p4Receive(p4Delivered(n43, 1), p4Report("VXSE45", "live", 2), 3);
      return p4Delivered(n45, 3);
    };
    const c43 = p4Receive(both(), p4Report("VXSE43", "cancel", 10), 11);
    expect(p4Sounds(c43, p4Receive(c43.state, p4Report("VXSE45", "cancel", 20), 21))).toBe(2);
    expect(p4Sounds(c43)).toBe(1);
    const only45 = p4Receive(emptyState(), p4Report("VXSE45", "live", 0), 1);
    expect(p4Sounds(p4Receive(p4Delivered(only45, 1), p4Report("VXSE43", "cancel", 10), 11))).toBe(1);
    expect(p4Sounds(c43, p4Receive(c43.state, p4Report("VXSE43", "cancel", 40), 41))).toBe(2);
    const only43 = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1);
    const first = p4Receive(p4Delivered(only43, 1), p4Report("VXSE43", "cancel", 10), 11);
    const again = p4Receive(first.state, p4Report("VXSE43", "cancel", 40), 41);
    expect(p4Sounds(first, again)).toBe(2);
    expect([again.state.current[0].cancel?.reportDateTimeRaw, p4Gate(again.state, "VXSE43")]).toEqual(["2024-04-17T23:14:59+09:00", p4At(40) + 600_000]);
  });

  it("full notifications (ヘルツ r4 の P2): a cancel of X with 128 other intents makes the cancel card but no new intent", () => {
    const x = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1);
    const quiet = { ...p4Delivered(x, 1), intents: Array.from({ length: 128 }, (_, index) => pendingIntent(`normal/VXSE43/${String(index).padStart(14, "0")}`, p4At(5))) };
    const cancel = p4Receive(quiet, p4Report("VXSE43", "cancel", 10), 11);
    const before = new Set(quiet.intents.map((item) => item.id));
    expect([cancel.intents, cancel.state.intents.every((item) => before.has(item.id)), cancel.state.current.map((item) => item.cancel != null)]).toEqual([[], true, [true]]);
    expect(cancel.state.intents).toHaveLength(128); // P4-NSH-AC02 (2): 上の every は 0 件でも通る
  });

  it("(j) の末尾: a cancel refused by the horizon at full capacity rings once the other intents have expired, without a current", () => {
    // 他の intent は 701 秒で失効する（pendingIntent の TTL 15,000 ms）。拒否は 700 秒、失効は期限の回収で作る。
    const occupied = { ...emptyState(), intents: Array.from({ length: 128 }, (_, index) => pendingIntent(`normal/VXSE43/${String(index).padStart(14, "0")}`, p4At(686))) };
    const refused = p4Receive(occupied, p4Report("VXSE43", "cancel", 0), 700);
    expect([refused.state.current, refused.intents, refused.state.intents.length, refused.state.notices]).toEqual([[], [], 128, []]);
    const quiet = p4Tick(refused.state, 701);
    expect([quiet.state.intents, quiet.state.notices]).toEqual([[], []]);
    const retried = p4Receive(quiet.state, p4Report("VXSE43", "cancel", 0), 701);
    expect([retried.state.current, retried.intents.map((item) => item.channel).sort()]).toEqual([[], ["desktop", "sound"]]);
  });
});

describe("P4-EEW-T02 acceptance / P4-EEW-AC02: S11 unverified wall time", () => {
  it("awaiting and unverified take a report 20 minutes behind the local clock from the received time; verified stays stale", () => {
    for (const basis of ["awaiting", "unverified"] as const) {
      const live = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1200, basis);
      expect([live.intents.length > 0, p4Gate(live.state, "VXSE43")]).toEqual([true, p4At(1200) + 600_000]);
      expect(p4Gate(p4Receive(emptyState(), p4Report("VXSE43", "final", 0), 1200, basis).state, "VXSE43")).toBe(p4At(1200) + 120_000);
    }
    const verified = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1200, "verified");
    expect(verified.decisions[0]).toMatchObject({ reason: "stale" });
    expect(verified.diagnostics.map((item) => item.reason)).toContain("eewHorizonStale");
  });
});

describe("P4-EEW-T10 acceptance / P4-EEW-AC01 (10): receiving the same report again (dot J8, REFINAL=B)", () => {
  const restore = (state: EewUnitState, seconds: number) => reduceEewUnit(emptyState(), { kind: "restore", persisted: eewUnitCodec.encode(state), clock: clock(p4At(seconds)) }).state;
  it("rebuilds a live current silently after restore, keeps a restored final away, and reads the other family table (l)", () => {
    const n43 = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1);
    const again = p4Receive(restore(p4Delivered(n43, 1), 2), p4Report("VXSE43", "live", 0), 3);
    expect([again.state.current.length, again.intents]).toEqual([1, []]);
    const f43 = p4Receive(emptyState(), p4Report("VXSE43", "final", 0), 0);
    const restored = restore(p4Delivered(f43, 0), 10);
    const same = p4Receive(restored, p4Report("VXSE43", "final", 0), 30);
    expect([same.state.current, same.intents]).toEqual([[], []]);
    // 表 §9.1 (l): Y を受けた後に同じ F43。①〜③ は 45 が ended で current 0、④⑤ は F45 が残り差分 0。
    const rows: readonly (readonly [DecodedMaterial, readonly (readonly [string, string])[]])[] = [
      [p4Report("VXSE45", "live", -5), [[p4Subject("VXSE45"), "ended"]]], [p4Report("VXSE45", "live", 5), [[p4Subject("VXSE45"), "ended"]]],
      [p4Report("VXSE45", "final", -10), [[p4Subject("VXSE45"), "ended"]]], [p4Report("VXSE45", "final", 20), []], [p4Report("VXSE45", "final", 0), []]];
    rows.forEach(([y, expected], index) => {
      const withY = p4Receive(restored, y, 20);
      const repeated = p4Receive(withY.state, p4Report("VXSE43", "final", 0), 30);
      expect([index, p4Diffs(repeated), repeated.state.current.length, repeated.intents]).toEqual([index, expected, expected.length === 0 ? 1 : 0, []]);
    });
  });
});
const p4Reason = (step: EewUnitStep) => { const decision = step.decisions[0]; return decision != null && "reason" in decision ? decision.reason : null; };

describe("P4-EEW-T01 acceptance / P4-EEW-AC01 (10): ヘルツ r4 の 5 手（日をまたぐ受け直しと遅れた取消）", () => {
  it("the same N43 after its gate is stale and leaves N45, then an old new-control C43 cancels N45 and rings", () => {
    const n43 = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1);
    const expired = p4Tick(p4Delivered(n43, 1), 601);
    const n45 = p4Receive(expired.state, p4Report("VXSE45", "live", 86_340), 86_341);
    const gateGone = p4Tick(p4Delivered(n45, 86_341), 86_402);
    expect(gateGone.state.gates.some((gate) => gate.subject === p4Subject("VXSE43"))).toBe(false);
    const same = p4Receive(gateGone.state, p4Report("VXSE43", "live", 0), 86_403);
    expect([p4Reason(same), same.displayChanges, same.intents, same.state.current.map((item) => item.subject)])
      .toEqual(["stale", [], [], [p4Subject("VXSE45")]]);
    const cancel = p4Receive(same.state, p4Report("VXSE43", "cancel", 10, { control: 86_000 }), 86_460);
    expect([p4Diffs(cancel), cancel.state.current, cancel.intents.map((item) => item.channel).sort()])
      .toEqual([[[p4Subject("VXSE45"), "cancelled"]], [], ["desktop", "sound"]]);
  });
});

describe("P4-EEW-T10 acceptance / P4-EEW-AC01 (10): resends, unreadable Control/DateTime and the unnotified version", () => {
  const restore = (state: EewUnitState, seconds: number) => reduceEewUnit(emptyState(), { kind: "restore", persisted: eewUnitCodec.encode(state), clock: clock(p4At(seconds)) }).state;
  it("a resent cancel with a gate is a silent duplicate", () => {
    const n43 = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1);
    const cancel = p4Receive(p4Delivered(n43, 1), p4Report("VXSE43", "cancel", 10), 11);
    const resent = p4Receive(p4Delivered(cancel, 11), p4Report("VXSE43", "cancel", 10), 12);
    expect([p4Reason(resent), resent.intents]).toEqual(["duplicate", []]);
  });

  it("a resent cancel after restore, with the family mark and no gate, is older and silent (表 :279)", () => {
    const n43 = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1);
    const cancel = p4Receive(p4Delivered(n43, 1), p4Report("VXSE43", "cancel", 10), 11);
    const restored = restore(p4Delivered(cancel, 11), 12);
    expect(restored.gates).toEqual([]);
    const resent = p4Receive(restored, p4Report("VXSE43", "cancel", 10), 13);
    // eew.ts の older は decision の reason では stale と出る（duplicate 以外の採らない版）。
    expect([resent.decisions[0]?.decision, p4Reason(resent), resent.state.current.length, resent.intents]).toEqual(["unchanged", "stale", 0, []]);
  });

  it("a gated resend with an unreadable Control/DateTime is stale, copies the unconfirmed mark once, and stays silent", () => {
    const unreadable = (inputId: string) => decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml.replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime>不明</DateTime>"), inputId);
    const first = p4Receive(emptyState(), unreadable("p4-unreadable-1"), 1);
    const revision = first.state.current[0]?.source.inputId;
    const second = p4Receive(p4Delivered(first, 1), unreadable("p4-unreadable-2"), 2);
    expect([second.decisions[0]?.decision, p4Reason(second), second.state.current[0]?.source.inputId, second.displayChanges.length, second.intents])
      .toEqual(["unchanged", "stale", revision, 1, []]);
    const third = p4Receive(second.state, unreadable("p4-unreadable-3"), 3);
    expect([third.displayChanges, third.intents]).toEqual([[], []]);
  });

  it("an unnotified F45 refused by full notifications rings after restore once the other intents expire, without a current", () => {
    const others = Array.from({ length: 128 }, (_, index) => pendingIntent(`normal/VXSE43/${String(index).padStart(14, "0")}`, p4At(0)));
    const first = p4Receive({ ...emptyState(), intents: others }, p4Report("VXSE45", "final", 0), 1);
    expect(first.intents).toEqual([]);
    const restored = restore(first.state, 10);
    const same = p4Receive({ ...restored, intents: [] }, p4Report("VXSE45", "final", 0), 30);
    expect([same.state.current, same.intents.map((item) => item.channel).sort()]).toEqual([[], ["desktop", "sound"]]);
  });

  it("the same N43 after the 24-hour gate is stale and makes no current", () => {
    const n43 = p4Receive(emptyState(), p4Report("VXSE43", "live", 0), 1);
    const gone = p4Tick(p4Delivered(n43, 1), 86_401);
    const same = p4Receive(gone.state, p4Report("VXSE43", "live", 0), 86_402);
    expect([p4Reason(same), same.state.current]).toEqual(["stale", []]);
  });
});

describe("P3-EEW-WARNING43-001 the first switch report after a VXSE45 (R1 §3.1)", () => {
  it("P3-EW43-T01 regression / AC01: a VXSE43 after a VXSE45 rings the warning once (場面 1)", () => {
    const forecast = receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45"));
    expect(forecast.intents.map((item) => [item.channel, item.payload.level, item.payload.title])).toEqual([["desktop", "warning", "緊急地震速報（予報）"], ["sound", "warning", "緊急地震速報（予報）"]]);
    const warned = receive(forecast.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    expect(warned.intents.map((item) => [item.channel, item.payload.level, item.payload.title])).toEqual([["desktop", "critical", "緊急地震速報（警報）"], ["sound", "critical", "緊急地震速報（警報）"]]);
    expect(warned.intents.map((item) => item.payload.body.startsWith("続報: "))).toEqual([false, false]);
    const training = receive(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45", (xml) => withOperation(xml, "training"))).state,
      decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => withOperation(xml, "training")));
    expect(training.intents.map((item) => [item.channel, item.payload.level, item.payload.title])).toEqual([["desktop", "critical", "【訓練】緊急地震速報（警報）"]]);
  });

  it("P3-EW43-T02 acceptance / AC01: the later VXSE45 warning version does not ring again (場面 2)", () => {
    const forecast = receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45"));
    const warned = receive(forecast.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    const later = receive(warned.state, decodeFixture("77_01_04_240613_VXSE45", "VXSE45"));
    expect([forecast, warned, later].map((step) => step.intents.length)).toEqual([2, 2, 0]);
  });

  it("P3-EW43-T03 contractBoundary / AC01: the warning rings after the forecast was refused by full notifications (場面 3)", () => {
    const refused = receive({ ...emptyState(), intents: Array.from({ length: 128 }, (_, index) => pendingIntent(`normal/VXSE43/${String(index).padStart(14, "0")}`)) }, decodeFixture("77_01_01_240613_VXSE45", "VXSE45"));
    expect(refused.intents).toEqual([]);
    const warned = receive(refused.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"), BASE_TIME + 15_001);
    expect(warned.intents.map((item) => [item.channel, item.payload.level, item.payload.title])).toEqual([["desktop", "critical", "緊急地震速報（警報）"], ["sound", "critical", "緊急地震速報（警報）"]]);
  });

  it("P3-EW43-T04 contractBoundary / AC01: a refused first switch report leaves the next VXSE43 as the first switch (場面 3)", () => {
    const forecast = receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45"));
    expect(forecast.intents).toHaveLength(2);
    const refused = receive({ ...forecast.state, intents: Array.from({ length: 128 }, (_, index) => pendingIntent(`normal/VXSE43/${String(index).padStart(14, "0")}`)) }, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    expect(refused.intents).toEqual([]);
    const second = receive(refused.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43"), BASE_TIME + 15_001);
    expect(second.intents.map((item) => [item.channel, item.payload.level, item.payload.title])).toEqual([["desktop", "critical", "緊急地震速報（警報）"], ["sound", "critical", "緊急地震速報（警報）"]]);
    expect(second.intents.map((item) => item.payload.body.startsWith("続報: "))).toEqual([false, false]);
  });

  it("P3-EW43-T05 contractBoundary / AC02,AC03: the cancel fact survives encode, decode and restore (場面 6 の起動し直す形)", () => {
    const cancelled = receive(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state, decodeFixture("77_01_33_240613_VXSE45", "VXSE45"),
      Date.parse("2024-04-17T23:17:00+09:00"));
    const saved = JSON.parse(JSON.stringify(eewUnitCodec.encode(cancelled.state)));
    expect(eewUnitCodec.decode(saved).kind).toBe("restored");
    const restored = reduceEewUnit(emptyState(), { kind: "restore", persisted: saved, clock: clock(Date.parse("2024-04-17T23:17:01+09:00")) });
    const late = receive(restored.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"), Date.parse("2024-04-17T23:17:01+09:00"));
    expect([late.decisions[0]?.decision, late.intents]).toEqual(["changed", []]);
  });

  it("P3-EW43-T06 contractBoundary / AC02 (4): a saved mark without the fact is not restored and U-E starts without marks", () => {
    const saved = eewUnitCodec.encode(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state);
    const old = JSON.parse(JSON.stringify({ ...saved, notices: saved.notices.map(({ closed: _closed, ...rest }) => rest) }));
    expect(eewUnitCodec.decode(old).kind).toBe("invalid");
    const restored = reduceEewUnit(emptyState(), { kind: "restore", persisted: old, clock: clock(BASE_TIME) });
    expect([restored.decisions[0]?.decision, restored.state.notices]).toEqual(["rejected", []]);
  });

  it("P3-EW43-T07 contractBoundary / AC03: the VXSE43 follow-up after the first switch stays silent (場面 4)", () => {
    const forecast = receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45"));
    const warned = receive(forecast.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    const followUp = receive(warned.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43"), BASE_TIME + 15_001);
    expect([forecast, warned, followUp].map((step) => step.intents.length)).toEqual([2, 2, 0]);
  });

  it("P3-EW43-T08 contractBoundary / AC03: a first VXSE43 that is a final report or a correction stays silent (場面 5、OVERLAP=B)", () => {
    const forecast = receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state;
    const final = receive(forecast, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml.replace("</Body>", "<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory></Body>"), "ew43-final"));
    const corrected = receive(forecast, decodeFixture("37_01_01_240613_VXSE43", "VXSE43",
      (xml) => xml.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>"), "ew43-correction"));
    expect([final, corrected].map((step) => [step.decisions[0]?.decision, step.intents.length])).toEqual([["changed", 0], ["changed", 0]]);
  });

  it("P3-EW43-T09 contractBoundary / AC03: a final VXSE43 arriving 200 seconds late stays silent (場面 5)", () => {
    const forecast = receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state;
    const late = receive(forecast, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml.replace("</Body>", "<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory></Body>"), "ew43-late-final"),
      Date.parse("2024-04-17T23:14:59+09:00") + 200_000);
    expect([late.decisions[0]?.decision, late.intents]).toEqual(["changed", []]);
  });

  it("P3-EW43-T10 contractBoundary / AC02,AC03: a late VXSE43 after the VXSE45 cancel stays silent (場面 6)", () => {
    const cancelled = receive(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state, decodeFixture("77_01_33_240613_VXSE45", "VXSE45"),
      Date.parse("2024-04-17T23:17:00+09:00"));
    const late = receive(cancelled.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"), Date.parse("2024-04-17T23:17:01+09:00"));
    expect([late.decisions[0]?.decision, late.intents]).toEqual(["changed", []]);
  });

  it("P3-EW43-T11 contractBoundary / AC02,AC03: new VXSE43 reports after the VXSE43 cancel stay silent (場面 7)", () => {
    const cancelled = receive(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state, decodeFixture("37_01_03_240613_VXSE43", "VXSE43"),
      Date.parse("2024-04-17T23:17:00+09:00"));
    const renewed = receive(cancelled.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml
      .replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime>2024-04-17T14:18:00Z</DateTime>")
      .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, "<ReportDateTime>2024-04-17T23:18:00+09:00</ReportDateTime>")
      .replace("<Serial>1</Serial>", "<Serial>3</Serial>"), "ew43-renewed"), Date.parse("2024-04-17T23:18:00+09:00"));
    const followUp = receive(renewed.state, decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) => xml
      .replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime>2024-04-17T14:18:01Z</DateTime>")
      .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, "<ReportDateTime>2024-04-17T23:18:01+09:00</ReportDateTime>")
      .replace("<Serial>2</Serial>", "<Serial>4</Serial>"), "ew43-renewed-2"), Date.parse("2024-04-17T23:18:01+09:00"));
    expect([renewed, followUp].map((step) => [step.decisions[0]?.decision, step.intents.length])).toEqual([["changed", 0], ["changed", 0]]);
    // 取消の intent だけを作る経路（horizon の外の取消、P3-NL-AC04 (5)）も取消の事実を立てる（P3-EW43-AC02 (1)）。
    const lateCancel = receive(p4Delivered(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")), 0), decodeFixture("37_01_03_240613_VXSE43", "VXSE43"), Date.parse("2024-04-17T23:27:00+09:00"));
    const afterLateCancel = receive(lateCancel.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43", (xml) => xml.replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime>2024-04-17T14:27:01Z</DateTime>")
      .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, "<ReportDateTime>2024-04-17T23:27:01+09:00</ReportDateTime>").replace("<Serial>1</Serial>", "<Serial>3</Serial>"), "ew43-after-late-cancel"), Date.parse("2024-04-17T23:27:01+09:00"));
    expect([lateCancel.decisions[0]?.decision, lateCancel.intents.length, afterLateCancel.decisions[0]?.decision, afterLateCancel.intents.length]).toEqual(["unchanged", 2, "changed", 0]);
  });

  it("P3-EW43-T12 contractBoundary / AC02,AC03: a VXSE43 after the VXSE45 final report stays silent (場面 8)", () => {
    const final = receive(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state, decodeFixture("77_01_01_240613_VXSE45", "VXSE45", (xml) => xml
      .replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime>2024-04-17T14:15:00Z</DateTime>")
      .replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, "<ReportDateTime>2024-04-17T23:15:00+09:00</ReportDateTime>")
      .replace("<Serial>1</Serial>", "<Serial>2</Serial>")
      .replace("</Body>", "<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory></Body>"), "ew43-final-45"), Date.parse("2024-04-17T23:15:00+09:00"));
    const late = receive(final.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"), Date.parse("2024-04-17T23:15:01+09:00"));
    expect([late.decisions[0]?.decision, late.intents]).toEqual(["changed", []]);
  });

  it("P3-EW43-T13 contractBoundary / AC03: a VXSE43 with one area swapped after the VXSE45 warning version stays silent (場面 9)", () => {
    const forecast = receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45"));
    const warned = receive(forecast.state, decodeFixture("77_01_04_240613_VXSE45", "VXSE45"));
    const swapped = receive(warned.state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43",
      (xml) => xml.replaceAll("<Code>622</Code>", "<Code>999</Code>"), "ew43-swapped"));
    expect([forecast, warned, swapped].map((step) => step.intents.length)).toEqual([2, 2, 0]);
  });

  it("P3-EW43-T14 acceptance / AC04: after the first switch report was stopped by the gate the VXSE45 warning version stays silent (減る側 X)", () => {
    const warned = receive(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    expect(warned.intents).toHaveLength(2);
    const later = receive(p4Delivered(warned, 1), decodeFixture("77_01_04_240613_VXSE45", "VXSE45"), p4At(2));
    expect(later.intents).toEqual([]);
  });

  it("P3-EW43-T15 acceptance / AC04: a same-content VXSE45 final report replaces the pending warning with a normal sound (減る側 Y)", () => {
    const warned = receive(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    const final = receive(warned.state, decodeFixture("77_01_04_240613_VXSE45", "VXSE45", (xml) => xml.replace("</Body>", "<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory></Body>"), "ew43-final-04"), BASE_TIME + 1_000);
    expect(final.intents.map((item) => [item.channel, item.payload.level, item.payload.body.startsWith("最終報: ")]))
      .toEqual([["desktop", "normal", true], ["sound", "normal", true]]);
    expect(final.state.intents.filter((item) => item.subject.split("/")[2] === "20240417231454")).toEqual(final.intents);
  });

  it("P3-EW43-T16 acceptance / AC04: after the first switch report expired before sounding the VXSE45 warning version stays silent (減る側 X)", () => {
    const warned = receive(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    expect(warned.intents).toHaveLength(2);
    const expired = reduceEewUnit(warned.state, { kind: "intentUpdate", clock: clock(p4At(16)), intentUpdate: warned.intents.map((item) =>
      ({ ...item, attempts: 1, nextAttemptAt: p4At(16), disposition: "expired" as const, lossReason: "notificationExpired" as const })) });
    const later = receive(expired.state, decodeFixture("77_01_04_240613_VXSE45", "VXSE45"), p4At(17));
    expect(later.intents).toEqual([]);
  });
});

describe("P4-EEW-EXPIRY-001 発表・取消の別が読めない報", () => {
  const infoType = (to: string) => (xml: string) => xml.replace(/<InfoType>[^<]*<\/InfoType>/, to);
  const second = decodeFixture("37_01_02_240613_VXSE43", "VXSE43");
  const at2 = Date.parse("2024-04-17T23:15:10+09:00"), at3 = Date.parse("2024-04-17T23:17:00+09:00");
  const warned = receive(receive(emptyState(), decodeFixture("37_01_01_240613_VXSE43", "VXSE43")).state, second, at2).state;

  it("P4-EEX-T06 regression / AC05 (1)(2)(3): a cancel whose InfoType is unreadable is refused, and surrounding white space is ignored", () => {
    for (const broken of ["<InfoType>取り消し</InfoType>", "<InfoType></InfoType>", ""]) {
      const step = receive(warned, decodeFixture("37_01_03_240613_VXSE43", "VXSE43", infoType(broken)), at3);
      expect(step.decisions[0]).toMatchObject({ decision: "rejected", reason: "requiredStructureInvalid" });
      expect(step.state).toBe(warned);
    }
    const cancelled = receive(warned, decodeFixture("37_01_03_240613_VXSE43", "VXSE43", infoType("<InfoType>\n取消\n</InfoType>")), at3);
    expect(cancelled.state.current).toMatchObject([{ terminal: true, source: { infoTypeRaw: "取消" }, cancel: { reportDateTimeRaw: "2024-04-17T23:15:10+09:00" } }]);
    const corrected = receive(warned, decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) => sentLater(infoType("<InfoType> 訂正 </InfoType>")(xml))), at2 + 1_000);
    expect(corrected.intents.map((item) => item.payload.title)).toEqual(["[訂正] 緊急地震速報（警報）", "[訂正] 緊急地震速報（警報）"]);
    // 震源だけ・震度だけの報は、別が読めなくても発表として受ける。
    for (const dropped of [/<Intensity>[\s\S]*<\/Intensity>/, /<Earthquake>[\s\S]*<\/Earthquake>/]) {
      const step = receive(emptyState(), decodeFixture("37_01_02_240613_VXSE43", "VXSE43", (xml) => infoType("<InfoType>取り消し</InfoType>")(xml).replace(dropped, "")), at2);
      expect([step.decisions[0].decision, step.state.current.map((item) => item.terminal), step.intents.length]).toEqual(["changed", [false], 2]);
    }
  });

  it("P4-EEX-T06 regression / AC05 (4): through the owner the refused cancel sounds once as unreadable and keeps the card of the second report", () => {
    const empty = restoreOwner({ runId: "run", place: "urgent", clock: clock(at2), restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" },
      "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs).state;
    const material = decodeFixture("37_01_03_240613_VXSE43", "VXSE43", infoType("<InfoType>取り消し</InfoType>"));
    const step = receiveOwner({ ...empty, units: { ...empty.units, "U-E": { ...warned, intents: [] } } },
      { runId: "run", inputId: material.inputId, result: { kind: "decoded", material } }, clock(at3), linkedUnitTable);
    const eew = step.state.units["U-E"]!;
    expect(eew.intents.map((item) => [item.channel, item.payload.level, item.payload.title])).toEqual([
      ["desktop", "critical", "緊急地震速報（処理できなかった情報）を受信"], ["sound", "critical", "緊急地震速報（処理できなかった情報）を受信"]]);
    expect(eew.current).toEqual(warned.current);
    expect(step.state.unreadable["U-E"]?.map((card) => [card.kind, card.reason])).toEqual([["unreadable", "requiredStructureInvalid"]]);
  });
});

describe("P4-EEW-EXPIRY-001 時計が合う前に受けた報", () => {
  const DAY2 = 2 * 86_400;
  type Basis = "verified" | "awaiting" | "unverified";
  // real は本当の時刻（p4Report の報時刻と同じ数え方の秒）、mono は戻らない時計（ms）、behind は手元の時計の遅れ（秒）。
  const take = (state: EewUnitState, material: DecodedMaterial, real: number, mono: number, behind = 0, basis: Basis = behind === 0 ? "verified" : "awaiting") =>
    reduceEewUnit(state, { kind: "receive", material, clock: clock(p4At(real - behind), mono), basis });
  const tick = (state: EewUnitState, real: number, mono: number) => {
    const step = reduceEewUnit(state, { kind: "deadline", clock: clock(p4At(real), mono) });
    // AC03 (6): カードか版の記録が残る間は必ず返し、過ぎた時刻を返さない。
    const { wallTimeMs, monotonicMs } = step.nextDeadline ?? { wallTimeMs: null, monotonicMs: null };
    expect([step.nextDeadline != null || step.state.gates.length + step.state.current.length === 0,
      (wallTimeMs ?? Infinity) > p4At(real), (monotonicMs ?? Infinity) > mono]).toEqual([true, true, true]);
    return step;
  };
  const cards = (state: EewUnitState) => state.current.map((item) => [item.subject, item.cancel != null ? "cancel" : item.terminal ? "final" : "live"]);

  it("P4-EEX-T04 acceptance / AC03 (1)(4)(5): the card ends 10 minutes (final 2 minutes) after receipt, however the wall clock is corrected", () => {
    for (const behind of [3_600, DAY2, -900]) for (const basis of ["awaiting", "unverified"] as const)
      for (const [kind, limit, removal] of [["live", 600_000, "expired"], ["final", 120_000, "ended"], ["cancel", 600_000, "cancelled"]] as const) {
        const live = take(emptyState(), p4Report("VXSE43", "live", 0), 1, 500, behind, basis);
        const step = kind === "live" ? live : take(live.state, p4Report("VXSE43", kind, 1), 1, 500, behind, basis);
        const last = 1 + limit / 1000, scene = JSON.stringify([behind, basis, kind]);
        const corrected = tick(step.state, 11, 10_500);
        const kept = tick(corrected.state, last, 499 + limit);
        expect([cards(corrected.state), cards(kept.state), kept.nextDeadline?.monotonicMs], scene)
          .toEqual([[[p4Subject("VXSE43"), kind]], [[p4Subject("VXSE43"), kind]], 500 + limit]);
        const ended = tick(kept.state, last, 500 + limit);
        expect([cards(ended.state), p4Diffs(ended), ended.intents, p4Gate(ended.state, "VXSE43") ?? null], scene)
          .toEqual([[], [[p4Subject("VXSE43"), removal]], [], null]);
        expect(JSON.stringify([toEewView(kept.state), step.displayChanges, eewUnitCodec.encode(kept.state)])).not.toContain("monotonic");
      }
  });

  it("P4-EEX-T04 acceptance / AC03 (2)(3): a newer version restarts the count under its own basis, a duplicate does not, and a verified card stays on the wall clock", () => {
    const live = take(emptyState(), p4Report("VXSE43", "live", 0), 1, 0, 3_600);
    const again = take(live.state, p4Report("VXSE43", "live", 0), 301, 300_000, 3_600);
    expect([again.state === live.state, again.nextDeadline?.monotonicMs]).toEqual([true, 600_000]);
    // 確かめた後の続報は報時刻から手元の時計で数え、戻らない時計では消えない。
    const verified = take(live.state, p4Report("VXSE43", "live", 60), 61, 60_000);
    expect(verified.nextDeadline?.monotonicMs).toBeNull();
    const kept = tick(verified.state, 659.999, 9_000_000);
    expect([cards(kept.state).length, cards(tick(kept.state, 660, 9_000_001).state).length]).toEqual([1, 0]);
    // 繋ぎ直しで確かめが合わなくなった間の続報は、また受けた時から数える。
    const unverified = take(verified.state, p4Report("VXSE43", "live", 90), 91, 90_000, 0, "unverified");
    const jumped = tick(unverified.state, 7_200, 689_999);
    expect([cards(jumped.state).length, cards(tick(jumped.state, 7_200, 690_000).state).length]).toEqual([1, 0]);
  });

  it("P4-EEX-T04 acceptance / AC03 (1): a cancel after the end of the card rings once and makes no card even before the deadline step", () => {
    const live = take(emptyState(), p4Report("VXSE43", "live", 0), 1, 0, DAY2);
    const corrected = tick(p4Delivered(live, 1 - DAY2), 11, 10_000);
    const cancel = take(corrected.state, p4Report("VXSE43", "cancel", 600), 601.001, 600_001);
    expect([p4Sounds(cancel), cards(cancel.state), p4Diffs(cancel)]).toEqual([1, [], [[p4Subject("VXSE43"), "expired"]]]);
    expect(cancel.outcomes).toMatchObject([{ kind: "deadlineApplied", subjects: [{ transition: "expired" }] }, { kind: "accepted" }]);
    expect(cancel.decisions).toMatchObject([{ currentEstablished: { family: "VXSE43" } }, { subject: p4Subject("VXSE43"), decision: "changed", change: "semantic", currentEstablished: null }]);
  });

  it("P4-EEX-T05 acceptance / AC04 (2)(a)(b): a late cancel still ends the warning, and the cancelled warning does not come back", () => {
    const warned = take(emptyState(), p4Report("VXSE43", "live", 0), 720, 0, DAY2);
    const corrected = tick(p4Delivered(warned, 720 - DAY2), 740, 20_000);
    const late = take(corrected.state, p4Report("VXSE43", "cancel", 60), 760, 40_000);
    expect([p4Sounds(late), cards(late.state)]).toEqual([1, []]);
    for (const family of ["VXSE43", "VXSE45"] as const) {
      const first = take(emptyState(), p4Report("VXSE43", "live", 0), 30, 0, DAY2);
      const cancelled = take(p4Delivered(first, 30 - DAY2), p4Report(family, "cancel", 10), 40, 10_000, DAY2);
      const after = tick(p4Delivered(cancelled, 40 - DAY2), 50, 20_000);
      const resent = take(after.state, p4Report("VXSE43", "live", 0), 70, 40_000);
      expect([family, resent.intents, cards(resent.state)]).toEqual([family, [], [[p4Subject(family), "cancel"]]]);
    }
    // 10 分の内の取消では、同じ 1 枚が取消のカードに替わる。
    const live = take(emptyState(), p4Report("VXSE43", "live", 0), 30, 0, DAY2);
    const cancel = take(tick(p4Delivered(live, 30 - DAY2), 40, 10_000).state, p4Report("VXSE43", "cancel", 50), 51, 21_000);
    expect([p4Sounds(cancel), cards(cancel.state)]).toEqual([1, [[p4Subject("VXSE43"), "cancel"]]]);
  });

  it("P4-EEX-T05 acceptance / AC04 (2)(c)(d): a resent report is a silent duplicate, also after the final card is gone, and the next version rings once", () => {
    for (const kind of ["live", "final"] as const) {
      // 配送しない: 時計が合った時に通知が期限切れで消える（(d)）。
      const corrected = tick(take(emptyState(), p4Report("VXSE43", kind, 0), 30, 0, DAY2).state, 40, 10_000);
      expect([corrected.state.intents, corrected.state.notices]).toEqual([[], []]);
      const resent = take(corrected.state, p4Report("VXSE43", kind, 0), 70, 40_000);
      expect([resent.intents, resent.state === corrected.state, resent.nextDeadline]).toEqual([[], true, corrected.nextDeadline]);
      expect(cards(resent.state)).toEqual([[p4Subject("VXSE43"), kind]]);
      if (kind === "final") continue;
      const next = take(resent.state, p4Report("VXSE43", "live", 60), 80, 50_000);
      const later = take(p4Delivered(next, 80), p4Report("VXSE43", "live", 81), 82, 52_000);
      expect([p4Sounds(next), p4Sounds(later)]).toEqual([1, 0]);
    }
    const live = take(emptyState(), p4Report("VXSE43", "live", 0), 30, 0, DAY2);
    const final = take(p4Delivered(live, 30 - DAY2), p4Report("VXSE43", "final", 5), 31, 1_000, DAY2);
    const gone = tick(tick(p4Delivered(final, 31 - DAY2), 40, 10_000).state, 151, 121_000);
    expect(cards(gone.state)).toEqual([]);
    for (const [kind, seconds] of [["final", 5], ["live", 0]] as const) {
      const resent = take(gone.state, p4Report("VXSE43", kind, seconds), 160, 130_000);
      expect([kind, resent.intents, cards(resent.state)]).toEqual([kind, [], []]);
    }
  });

  it("P4-EEX-T05 acceptance / AC04 (1): a version record past its 24 hours leaves exactly 600,000 ms after receipt", () => {
    const corrected = tick(take(emptyState(), p4Report("VXSE43", "final", 0), 1, 0, DAY2).state, 11, 10_000);
    const kept = tick(corrected.state, 600, 599_999);
    expect([kept.state.current.length, kept.state.gates.length, kept.nextDeadline]).toEqual([0, 1, { wallTimeMs: null, monotonicMs: 600_000 }]);
    expect([tick(kept.state, 600, 600_000).state.gates, tick(kept.state, 600, 600_000).nextDeadline]).toEqual([[], null]);
    // 24 時間をまだ過ぎていなければ、24 時間（受けた時の手元の時計から）のまま。
    const hour = tick(take(emptyState(), p4Report("VXSE43", "live", 0), 1, 0, 3_600).state, 601, 600_000);
    expect([hour.state.current.length, hour.state.gates.length, hour.nextDeadline]).toEqual([0, 1, { wallTimeMs: p4At(1 - 3_600) + 86_400_000, monotonicMs: null }]);
  });
});

describe("P4-EEW-FINAL-SOUND-001 the sound file of a final report without a hazard increase", () => {
  const finalOf = (seconds: number, file = "77_01_04_240613_VXSE45", infoType = "発表") => decodeFixture(file, "VXSE45", (xml) => sentLater(xml, seconds)
    .replace("<InfoType>発表</InfoType>", `<InfoType>${infoType}</InfoType>`)
    .replace("</Body>", "<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory></Body>"), `efs-final-${file}-${seconds}`);
  const updated = (state: EewUnitState, sound: "started" | "failed" | "delivered") => reduceEewUnit(state, { kind: "intentUpdate", clock: clock(BASE_TIME),
    intentUpdate: { ...state.intents.find((item) => item.channel === "sound")!, attempts: 1, lossReason: null,
      ...sound === "delivered" ? { disposition: "delivered" } : { lastAttempt: sound } } }).state;
  // 予報 → 警報。null は順番を待つ間、started は保存を待つ間か鳴っている間、failed はやり直しを待つ間の警報の音。delivered は鳴り終えて待ちから外れた形。
  const warned = (sound: "started" | "failed" | "delivered" | null) => {
    const { state } = receive(receive(emptyState(), decodeFixture("77_01_01_240613_VXSE45", "VXSE45")).state, decodeFixture("37_01_01_240613_VXSE43", "VXSE43"));
    return sound == null ? state : updated(state, sound);
  };
  const tones = (step: ReturnType<typeof receive>) => step.intents.map((item) => [item.channel, item.payload.level, item.tone ?? null]);
  const loud = [["desktop", "normal", null], ["sound", "normal", "critical"]], plain = [["desktop", "normal", null], ["sound", "normal", null]];

  it.each([null, "started", "failed"] as const)("P4-EFS-T01 regression / AC01・AC03: a warning sound in state %s hands its file to the final report and its correction, across a restart", (sound) => {
    const final = receive(warned(sound), finalOf(0), BASE_TIME + 1_000);
    expect(tones(final)).toEqual(loud);
    expect(final.state.intents).toEqual(final.intents);
    const decoded = eewUnitCodec.decode(JSON.parse(JSON.stringify(eewUnitCodec.encode(final.state))));
    if (decoded.kind !== "restored") throw new Error("checkpoint not restored");
    expect(decoded.state.intents).toEqual(final.intents);
    const corrected = receive(final.state, finalOf(1, undefined, "訂正"), BASE_TIME + 2_000);
    expect([tones(corrected), corrected.intents[1].payload.title]).toEqual([loud, "[訂正] 緊急地震速報（警報）"]);
    expect(corrected.state.intents).toEqual(corrected.intents);
  });

  it.each([
    ["(a) a final report of the forecast class", () => receive(warned(null), finalOf(1, "77_01_01_240613_VXSE45"), BASE_TIME + 1_000), plain],
    ["(b) a cancel", () => receive(warned("started"), decodeFixture("37_01_03_240613_VXSE43", "VXSE43"), BASE_TIME + 1_000), [["desktop", "cancel", null], ["sound", "cancel", null]]],
    ["(c) a final report 15 s after the warning", () => receive(warned(null), finalOf(0), BASE_TIME + 15_000), plain],
    ["(d) a final report after the warning sound ended", () => receive(warned("delivered"), finalOf(0), BASE_TIME + 1_000), plain],
    ["(e) a correction after the final report sounded", () => receive(updated(receive(warned(null), finalOf(0), BASE_TIME + 1_000).state, "delivered"), finalOf(1, undefined, "訂正"), BASE_TIME + 2_000), plain],
  ] as const)("P4-EFS-T02 contractBoundary / AC02 (2): %s keeps its own file", (_, run, expected) => {
    expect(tones(run())).toEqual(expected);
  });

  it("P4-EFS-T02 contractBoundary / AC03: a save without the field reads as before, and the field on anything but a normal sound is refused", () => {
    const saved = eewUnitCodec.encode(receive(warned("delivered"), finalOf(0), BASE_TIME + 1_000).state), warning = eewUnitCodec.encode(warned(null));
    expect(saved.intents.some((item) => "tone" in item)).toBe(false);
    expect(eewUnitCodec.decode(saved)).toMatchObject({ kind: "restored", state: { intents: saved.intents } });
    const marked = (value: typeof saved, at: number, tone: string) => ({ ...value, intents: value.intents.map((item, index) => index === at ? { ...item, tone } : item) });
    expect([marked(saved, 1, "critical"), marked(saved, 0, "critical"), marked(saved, 1, "warning"), marked(warning, 1, "critical")]
      .map((value) => eewUnitCodec.decode(value).kind)).toEqual(["restored", "invalid", "invalid", "invalid"]);
  });
});

// 受入条件 P4-NTX-T06（P4-NTX-AC05・P5-47）。1 つ目の ForecastInt は電文の全体の値、2 つ目からは区域の値。
it("P4-NTX-T06 acceptance / P4-NTX-AC05: the warning body says the whole value, the shaken regions, then the hypocenter", () => {
  const body = (transform: (xml: string) => string = (xml) => xml) =>
    receive(emptyState(), decodeFixture("37_01_02_240613_VXSE43", "VXSE43", transform)).intents.map((item) => item.payload.body);
  const levels = (whole: string, area: (index: number) => string) => (xml: string) => {
    let at = 0;
    return xml.replace(/<ForecastInt>[\s\S]*?<\/ForecastInt>/g, () => {
      const [from, to] = (at++ === 0 ? whole : area(at - 2)).split("〜");
      return `<ForecastInt><From>${from}</From><To>${to ?? from}</To></ForecastInt>`;
    });
  };
  const both = (label: string) => Array(2).fill(`最大予測震度${label} / 四国 九州 中国で強い揺れ / 豊後水道 M6.6`);
  expect(body()).toEqual(both("6弱"));
  for (const [whole, area, label] of [
    ["7", () => "5-〜7", "7"],
    ["5+〜6-", () => "5+〜6-", "5強〜6弱"],
    ["6-", (index: number) => index % 2 === 0 ? "5+〜6-" : "6-", "6弱"],
    ["6-", (index: number) => index === 0 ? "NaN〜6-" : "6-", "6弱"], // 全体の字にする時、区域の下の値は元から書かない
    ["NaN〜6-", () => "5+〜6-", "5強〜6弱"], // 全体の下の値だけが読めない時は、区域ごとの字のまま
    // 全体の字だけにすると隠れる物がある報は、区域ごとの字のまま。
    ["6-", (index: number) => index === 0 ? "不明" : "6-", "6弱以上の可能性・一部不明"],
    ["5-", (index: number) => index === 0 ? "5-〜over" : "5-", "5弱程度以上"],
    ["5-", (index: number) => index === 0 ? "6-" : "5-", "6弱"],
    ["5-", (index: number) => index === 0 ? "5弱以上未入電" : "5-", "5弱以上未入電"],
  ] as const) expect(body(levels(whole, area)), `${whole} ${label}`).toEqual(both(label));
  // 全体の From か To の要素だけが無い時も、区域ごとの幅を消さない。
  for (const element of [/<From>[^<]*<\/From>/, /<To>[^<]*<\/To>/]) expect(body((xml) => levels("6-", () => "5+〜6-")(xml).replace(element, "")), String(element)).toEqual(both("5強〜6弱"));
  for (const said of ["で強い揺れ", "で地震"]) expect(body((xml) => xml.replace(said, "")), said).toEqual(Array(2).fill("最大予測震度6弱 / 豊後水道 M6.6"));
  expect(body((xml) => xml.replace("豊後水道で地震", "豊後水道\nで地震"))).toEqual(both("6弱")); // 実配信 2026-10-16 の千島列島の改行
  expect(receive(emptyState(), decodeFixture("77_02_01_260101_VXSE45_PLUM", "VXSE45")).intents.map((item) => item.payload.body))
    .toEqual(Array(2).fill("震源は調査中 / 最大予測震度5弱"));
});
