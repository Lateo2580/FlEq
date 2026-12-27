import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AcquisitionOrigin } from "../../contracts/p1-parser-boundary.types";
import type { ClockReading, RuntimeUnitDeadline } from "../../contracts/p2-shared-runtime.types";
import type { OwnerReply } from "../../contracts/p3-execution-split.types";
import type { UnitTable } from "../../contracts/p3-unit-table.types";
import type { CheckpointFileSystem } from "../../src/checkpoint/checkpoint";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { OwnerHost } from "../../src/runtime/owner-host";
import { errorText } from "../../src/runtime/runtime-diagnostic";
import * as material from "../../src/terminal/material";
import { createTerminalOutput } from "../../src/terminal/output";
import { calls } from "../notification-delivery/delivery-fixture";
import { vtse41 } from "../tsunami-unit/tsunami-fixture";
import { envelope, harnessedRoot, manualAdapter, startHarness, submit } from "./owner-harness";
import type { Harness } from "./owner-harness";

// P4-REPORT-FAULT-001 発注 2 (ロ): 1 通の処理の例外（AC02）と、端末の材料の例外（AC03）を、場所を止めずに受け止める。

const directories: string[] = [];
const roots: { diagnostics: { flush(): Promise<void> } }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  // 診断の書き出しは settle() が待たない。終わる前に消すと、消している途中の directory に file ができる。
  for (const root of roots.splice(0)) await root.diagnostics.flush();
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
function config() {
  const path = mkdtempSync(join(tmpdir(), "fleq-rf-"));
  directories.push(path);
  return { appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(path, "state"), legacyStateDirectory: join(path, "legacy"),
    diagnosticDirectory: join(path, "diagnostics") } as const;
}
const fixture = (name: string): string => readFileSync(`test/fixtures/${name}.xml`, "utf8");

// 受信の計算だけに入れる故障: 投げる形、返した期限の値が壊れている形、読めない例外を投げる形（どれも入力 ID で選ぶ）。
type Fault = "throw" | "deadline" | "odd";
type Faults = Readonly<Record<string, Fault>>;
function faulty(faults: Faults): UnitTable {
  const run = <Step extends Readonly<{ nextDeadline: RuntimeUnitDeadline | null }>>(
    input: Readonly<{ kind: string; material?: Readonly<{ inputId: string }> }>, reduce: () => Step): Step => {
    const fault = input.kind === "receive" && input.material != null ? faults[input.material.inputId] : undefined;
    if (fault === "throw") throw new TypeError("合成の故障");
    if (fault === "odd") throw Object.assign(new TypeError("合成の故障"), { stack: 1 });
    const step = reduce();
    return fault == null ? step : { ...step, nextDeadline: { wallTimeMs: Number.NaN, monotonicMs: null } };
  };
  const { "U-E": eew, "U-T": tsunami, "U-V": volcano } = linkedUnitTable;
  return { ...linkedUnitTable,
    "U-E": { ...eew, reduce: (state, input) => run(input, () => eew.reduce(state, input)) },
    "U-T": { ...tsunami, reduce: (state, input) => run(input, () => tsunami.reduce(state, input)) },
    "U-V": { ...volcano, reduce: (state, input) => run(input, () => volcano.reduce(state, input)) } };
}

const NOW: ClockReading = { wallTimeMs: Date.parse("2024-04-17T14:15:00Z"), monotonicMs: 1_000 };
// 受信時刻は、処理の時計（NOW）と違う値にする。
const RECEIVED: ClockReading = { ...NOW, wallTimeMs: NOW.wallTimeMs - 7_000 };
const EEW = fixture("37_01_01_240613_VXSE43"), EEW_CANCEL = fixture("37_01_03_240613_VXSE43");
const FLASH = fixture("67_01_01_140927_VFVO56").replaceAll("2014-09-27T12:00:00+09:00", "2024-04-17T23:14:30+09:00").replace("2014-09-27T03:00:12Z", "2024-04-17T14:14:31Z");
const warning = (eventId: string, second = 0): string => vtse41({ eventId, at: `2024-04-17T23:14:${String(10 + second)}+09:00`, areas: [{ code: "311", name: "千葉県内房", kind: "51" }] });
const errors = (reply: OwnerReply) => reply.kind === "detailDone" ? [] : reply.output.diagnostics.filter((event) => event.level === "ERROR");

describe("P4-RF-T03 受入条件 1 通の処理の例外は、その 1 通で止まる（P4-RF-AC02）", () => {
  async function urgent(faults: Faults) {
    const h = harnessedRoot(config(), linkedUnitCodecs, { clock: () => NOW, notificationAdapter: manualAdapter().adapter,
      runtimeCalls: { ...calls, units: faulty(faults) } });
    roots.push(h.root);
    await startHarness(h, "rf", NOW);
    let sequence = 0;
    return { h, send: async (inputId: string, headType: string, xml: string, received = RECEIVED) => {
      await submit(h, envelope("rf", headType, inputId, Buffer.from(xml), received, sequence += 1));
      return done(h, inputId);
    } };
  }
  function done(h: Harness, inputId: string) {
    for (const { reply } of h.delivered) if (reply.kind === "inputDone" && reply.settlement.inputId === inputId) return reply;
    throw new Error(`${inputId} has no reply`);
  }
  const volcano = (h: Harness) => { const { persistence: _persistence, ...rest } = h.unit("U-V"); return rest; };

  it.each([["throw", "TypeError: 合成の故障 at "], ["deadline", "RangeError: unit returned an invalid deadline at "]] as const)(
    "噴火速報の受信の故障（%s）: 火山は受ける前と同じでカード 1 枚・未確認・ERROR 1 件、後の緊急地震速報・津波・噴火速報は採られる", async (fault, text) => {
      const { h, send } = await urgent({ broken: fault });
      await send("alert", "VFVO50", fixture("45_01_01_200522_VFVO50"));
      const before = volcano(h);
      expect(before.alerts).toHaveLength(1);
      const reply = await send("broken", "VFVO56", FLASH);
      expect(volcano(h)).toEqual(before);
      expect(reply.output.units.flatMap(({ view }) => view?.unreadableCards ?? []).map((card) => [card.kind, card.reason, card.inputId, card.headType]))
        .toEqual([["unreadable", "requiredStructureInvalid", "broken", "VFVO56"]]);
      expect(h.root.state.confirmation.units["U-V"].normal.whole).toBe("unreadableReport");
      expect(errors(reply).map(({ reason, unit, inputId }) => [reason, unit, inputId])).toEqual([["unitReceiveFailed", "U-V", "broken"]]);
      expect(errors(reply)[0].component).toContain(text);
      expect(reply.failedReports).toEqual([{ unit: "U-V", headType: "VFVO56", operation: "normal", receivedAt: RECEIVED.wallTimeMs, report: expect.any(String) }]);
      const [eew, tsunami] = [await send("eew", "VXSE43", EEW), await send("tsunami", "VTSE41", warning("20240417231400"))];
      expect([h.unit("U-E").current.length, h.unit("U-T").forecasts.length, tsunami.terminal?.kind]).toEqual([1, 1, "tsunami"]);
      expect([eew, tsunami].flatMap((item) => Object.hasOwn(item, "failedReports") ? [item] : [])).toEqual([]);
      await send("again", "VFVO56", FLASH);
      expect(h.unit("U-V").eruptions).toHaveLength(1);
    });

  it("緊急地震速報の取消で投げると、カードが残り、今ある「（処理できなかった情報）を受信」の通知の予約ができる", async () => {
    const { h, send } = await urgent({ cancel: "throw" });
    await send("eew", "VXSE43", EEW);
    const before = h.unit("U-E").current;
    expect(before).toHaveLength(1);
    const reply = await send("cancel", "VXSE43", EEW_CANCEL);
    expect(h.unit("U-E").current).toEqual(before);
    expect(reply.output.units.flatMap(({ pendingIntents }) => pendingIntents ?? []).filter((intent) => intent.source.inputId === "cancel").map((intent) => [intent.channel, intent.payload.title]))
      .toEqual(["desktop", "sound"].map((channel) => [channel, "緊急地震速報（処理できなかった情報）を受信"]));
  });

  it("例外の情報を読めなくても、その 1 通で止まり、診断は固定の字になる", async () => {
    const { h, send } = await urgent({ broken: "odd" });
    expect(errors(await send("broken", "VFVO56", FLASH)).map(({ reason, component }) => [reason, component])).toEqual([["unitReceiveFailed", "shared-runtime: unreadable error"]]);
    await send("eew", "VXSE43", EEW);
    expect(h.unit("U-E").current).toHaveLength(1);
    const unreadable = (key: "name" | "message" | "stack") => Object.defineProperty(new Error("x"), key, { get() { throw new Error("no"); } });
    expect([unreadable("name"), unreadable("message"), unreadable("stack"), Object.assign(new Error("x"), { message: Symbol("x") }), new Proxy({}, { getPrototypeOf() { throw new Error("no"); } })].map(errorText))
      .toEqual(Array.from({ length: 5 }, () => "unreadable error"));
  });

  it("読めない報のカードが 8 枚とも新しい時に、待っていた古い津波の 1 通で投げても、端末の帯は 1 回出る", async () => {
    const { h, send } = await urgent({ late: "throw", last: "throw" }), earlier = { ...RECEIVED, wallTimeMs: RECEIVED.wallTimeMs - 1_000 }, bands: unknown[] = [];
    const terminal = createTerminalOutput({ tipInterval: 0, clock: () => NOW, notify: async () => {}, sound: async () => {},
      write: (batch, end) => { bands.push(...batch.units.map((unit) => unit.kind === "unreadable" ? [unit.card.inputId, unit.card.headType, unit.card.receivedAt] : unit.kind)); end(); } });
    for (let index = 1; index <= 8; index += 1) await send(`broken${index}`, "VTSE41", "<Report>");
    terminal.sink.inputDone(await send("late", "VTSE41", warning("20240417231400"), earlier));
    expect(h.root.state.mirror["U-T"].view.unreadableCards?.map((card) => card.inputId).sort()).toEqual(Array.from({ length: 8 }, (_, index) => `broken${index + 1}`));
    // カードが残る失敗では、今ある帯だけ。
    terminal.sink.inputDone(await send("last", "VTSE41", warning("20240417231401")));
    await terminal.close();
    expect(bands).toEqual([["late", "VTSE41", earlier.wallTimeMs], ["last", "VTSE41", RECEIVED.wallTimeMs]]);
  });

  it("同じ報を見分ける値は、受け直しでは同じで、発表時刻と Serial が同じ訂正では違う（P4-RF-AC04）", async () => {
    const { send } = await urgent({ first: "throw", second: "throw", corrected: "throw" });
    const alert = fixture("45_01_01_200522_VFVO50"), reports: (string | undefined)[] = [];
    for (const [inputId, xml] of [["first", alert], ["second", alert], ["corrected", alert.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")]])
      reports.push((await send(inputId, "VFVO50", xml)).failedReports?.[0].report);
    expect([reports[1] === reports[0], reports[2] === reports[0]]).toEqual([true, false]);
  });
});

// 停止の期限の後の返信は、状態も診断も採らない（数えるだけ）のに、端末が通知と音を出していた（ヘルツのレビューの P2）。
describe("P4-RF-T05 不具合の再発防止 採らなかった返信の失敗は端末に出さない（P4-RF-AC03・AC04）", () => {
  // 1 通を製品の publisher と端末に通し、端末を閉じるまでに出た物を返す。late は、返信を止めたまま停止の期限を過ぎさせてから届ける。before は、その前に普段どおり採る 1 通。
  async function shown(inputId: string, headType: string, xml: string, late: boolean, start = NOW, before?: readonly [headType: string, xml: string]) {
    let now = start;
    const seen: string[] = [], replies: string[] = [];
    const terminal = createTerminalOutput({ tipInterval: 0, clock: () => now, notify: async () => { seen.push("通知"); }, sound: async () => { seen.push("音"); },
      write: (batch, end) => { seen.push(...batch.units.map((unit) => unit.kind === "notice" ? unit.notice.kind : unit.kind)); end(); } });
    const h: Harness = harnessedRoot(config(), linkedUnitCodecs, { clock: () => now, notificationAdapter: manualAdapter().adapter, runtimeCalls: { ...calls, units: faulty({ broken: "throw" }) },
      shutdownHooks: { drainMailbox: async (_deadline, active) => h.root.drainInputs(active) },
      onInputDone: (reply, adopted) => { replies.push(reply.settlement.inputId); terminal.sink.inputDone(reply, adopted); } });
    roots.push(h.root);
    await startHarness(h, "rf", now);
    if (before != null) await submit(h, envelope("rf", before[0], "before", Buffer.from(before[1]), now, 1));
    const unhold = late ? h.hold((_place, reply) => reply.kind === "inputDone") : () => {};
    await submit(h, envelope("rf", headType, inputId, Buffer.from(xml), now, 2));
    if (late) {
      const stopping = h.root.shutdownRuntime(2, now);
      now = { wallTimeMs: now.wallTimeMs + 10_500, monotonicMs: now.monotonicMs + 10_500 };
      h.root["wake"]();
      for (let turn = 0; turn < 5; turn += 1) await new Promise((end) => setImmediate(end));
      unhold();
      h.release();
      for (let turn = 0; turn < 10; turn += 1) await h.settle();
      await stopping;
    }
    expect(replies).toEqual([...before == null ? [] : ["before"], inputId]);
    await terminal.close();
    return seen;
  }

  it("受信の計算の失敗: 採った返信は帯・通知・音、停止の期限の後の返信は通知も音も無い", async () => {
    expect(await shown("broken", "VFVO56", FLASH, false)).toEqual(["通知", "音", "unreadable"]);
    expect(await shown("broken", "VFVO56", FLASH, true)).toEqual(["unreadable"]);
  });

  it("端末の材料の失敗: 採った返信は 1 行、停止の期限の後の返信は 0 行", async () => {
    vi.spyOn(material, "inputTerminal").mockImplementation(() => { throw new TypeError("合成の故障"); });
    const alert = fixture("45_01_01_200522_VFVO50");
    expect(await shown("alert", "VFVO50", alert, false)).toEqual(["lostText"]);
    expect(await shown("alert", "VFVO50", alert, true)).toEqual([]);
  });

  it("対応報の材料の失敗: 停止の期限の後の返信でも、待っていた記録的短時間大雨の報は終わる時に出る（ヘルツのレビューの P2-1）", async () => {
    const make = material.inputTerminal, rain = fixture("phase6b_VPOA50_JPTC202608211633_202608211633"), answer = fixture("phase6b_VPBS50_KJPTC202608211633_202608211633");
    vi.spyOn(material, "inputTerminal").mockImplementation((...args) => { if (JSON.stringify(args).includes('"inputId":"answer"')) throw new TypeError("合成の故障"); return make(...args); });
    const start = { wallTimeMs: Date.parse(/<ReportDateTime>([^<]+)/.exec(rain)![1]) + 10_000, monotonicMs: 1_000 };
    expect(await shown("answer", "VPBS50", answer, false, start, ["VPOA50", rain])).toEqual(["lostText", "report"]);
    expect(await shown("answer", "VPBS50", answer, true, start, ["VPOA50", rain])).toEqual(["report"]);
  });
});

// 緊急の場所の owner を直に動かす（取り直しの候補の要求を 1 つずつ渡す）。保存はしない。
const noFiles: CheckpointFileSystem = { readFile: () => null, unlinkSync: () => {}, mkdir: async () => {}, rename: async () => {}, syncDirectory: async () => {},
  open: async () => { throw new Error("no save here"); } };
function urgentOwner(faults: Faults = {}) {
  const replies: OwnerReply[] = [], sent = { clock: NOW, sharedMs: NOW.monotonicMs, basis: "verified" } as const;
  const owner = new OwnerHost({ start: { place: "urgent", stateDirectory: "rf-state", publisherTimeOriginMs: 0, measured: false, inputHeap: false },
    units: faulty(faults), codecs: linkedUnitCodecs, fileSystem: noFiles, sharedNow: () => NOW.monotonicMs,
    reply: (reply) => { replies.push(structuredClone(reply)); }, fail: (error) => { throw error; } });
  owner.handle({ kind: "restore", runId: "rf", ...sent });
  let sequence = 0;
  const input = (inputId: string, headType: string, xml: string, origin: AcquisitionOrigin = "live") => {
    const made = envelope("rf", headType, inputId, Buffer.from(xml), NOW, sequence += 1);
    owner.handle({ kind: "input", envelope: { ...made, payload: { ...made.payload, item: { ...made.payload.item, origin } } }, ...sent });
    return replies.at(-1)!;
  };
  const recovery = (phase: "open" | "adopt" | "discard") => {
    owner.handle({ kind: "recovery", recoveryId: "rf-recovery", unit: "U-T", phase, ...sent });
    const reply = replies.at(-1)!;
    if (reply.kind !== "recoveryDone") throw new Error(reply.kind);
    return reply;
  };
  return { replies, input, recovery, units: () => owner["state"]!.units, deadline: () => { owner.handle({ kind: "deadline", ...sent }); },
    // 津波警報 4 通（どれも別の地震）の取り直し。between は採る前にする事。
    recover(phase: "adopt" | "discard" = "adopt", between: () => void = () => {}) {
      recovery("open");
      for (let index = 1; index <= 4; index += 1) input(`r${index}`, "VTSE41", warning(`2024041723140${index}`, index), "recovery");
      between();
      return recovery(phase);
    } };
}
const TWO: Faults = { r1: "throw", r3: "deadline" };

describe("P4-RF-T03 受入条件 取り直しの候補の中の例外（P4-RF-AC02 (5)）", () => {
  it("2 通投げても残りの本文が採られ、採った返信にだけ失敗 2 通と ERROR 2 件が載る", () => {
    const owner = urgentOwner(TWO), reply = owner.recover();
    if (reply.result.kind !== "adopted") throw new Error(reply.result.kind);
    expect(reply.result.inputs.map(({ result }) => result)).toEqual(["unreadableReport", "adopted", "unreadableReport", "adopted"]);
    expect(owner.units()["U-T"]?.forecasts).toHaveLength(2);
    expect(errors(reply).map(({ reason, inputId }) => [reason, inputId])).toEqual([["unitReceiveFailed", "r1"], ["unitReceiveFailed", "r3"]]);
    expect(reply.failedReports?.map(({ unit, headType }) => [unit, headType])).toEqual([["U-T", "VTSE41"], ["U-T", "VTSE41"]]);
    expect(new Set(reply.failedReports?.map(({ report }) => report)).size).toBe(2);
    expect(owner.replies.slice(0, -1).filter((item) => errors(item).length > 0 || Object.hasOwn(item, "failedReports"))).toEqual([]);
  });

  it("途中で live の報が入って当て直すと、当て直した結果の失敗だけが載る", () => {
    // 初めは r1 だけ、当て直しでは r2 だけが投げる。
    const faults: Record<string, Fault> = { r1: "throw" }, owner = urgentOwner(faults);
    const reply = owner.recover("adopt", () => { delete faults.r1; faults.r2 = "throw"; owner.input("live", "VTSE41", warning("20240417231409", 9)); });
    const [second] = urgentOwner({ r2: "throw" }).recover().failedReports ?? [];
    expect([reply.result.kind, reply.failedReports, errors(reply).map(({ inputId }) => inputId), owner.units()["U-T"]?.forecasts.length]).toEqual(["adopted", [second], ["r2"], 4]);
  });

  it("捨てた候補では、返信にも診断にも出ない", () => {
    const owner = urgentOwner(TWO);
    expect(owner.recover("discard").result.kind).toBe("discarded");
    owner.deadline();
    expect(owner.replies.filter((item) => errors(item).length > 0 || Object.hasOwn(item, "failedReports"))).toEqual([]);
  });
});

describe("P4-RF-T04 受入条件 端末の材料を作る計算の例外（P4-RF-AC03）", () => {
  const broken = () => { throw new TypeError("合成の故障"); };
  // 端末の材料と診断と、処理の時間の実測（marks）のほかを残した返信。
  const rest = (reply: OwnerReply) => {
    if (reply.kind === "inputDone") return { ...reply, marks: null, terminal: null, output: { ...reply.output, diagnostics: [] } };
    if (reply.kind === "recoveryDone") return { ...reply, result: reply.result.kind === "adopted" ? { ...reply.result, reports: [] } : reply.result, output: { ...reply.output, diagnostics: [] } };
    return reply;
  };
  const textErrors = (reply: OwnerReply) => errors(reply).map(({ reason, unit, inputId }) => [reason, unit, inputId]);

  it("受けた報の材料: 状態と返信は投げない時と同じで、材料だけが無い", () => {
    const plain = urgentOwner(), expected = plain.input("flash", "VFVO56", FLASH);
    vi.spyOn(material, "inputTerminal").mockImplementation(broken);
    const owner = urgentOwner(), reply = owner.input("flash", "VFVO56", FLASH);
    if (expected.kind !== "inputDone" || reply.kind !== "inputDone") throw new Error("not inputDone");
    expect([expected.terminal == null, reply.terminal]).toEqual([false, null]);
    expect(rest(reply)).toEqual(rest(expected));
    expect(owner.units()).toEqual(plain.units());
    expect(textErrors(reply)).toEqual([["terminalTextFailed", "U-V", "flash"]]);
    expect(errors(reply)[0].component).toContain("TypeError: 合成の故障 at ");
  });

  // 控えは 2 通目と 3 通目で投げる（ERROR は 1 回の採用に 1 件）。
  it.each([["noteRecovered", "r2"], ["recoveredReports", undefined]] as const)("取り直しの %s: 採否・状態・通知の予約は投げない時と同じで、出す報が 1 つも無い", (name, inputId) => {
    const plain = urgentOwner(), expected = plain.recover();
    if (name === "noteRecovered") {
      const original = material.noteRecovered;
      let count = 0;
      vi.spyOn(material, name).mockImplementation((...args) => { count += 1; if (count === 2 || count === 3) broken(); original(...args); });
    } else vi.spyOn(material, name).mockImplementation(broken);
    const owner = urgentOwner(), reply = owner.recover();
    if (expected.result.kind !== "adopted" || reply.result.kind !== "adopted") throw new Error("not adopted");
    expect([expected.result.reports.length, reply.result.reports]).toEqual([4, []]);
    expect(rest(reply)).toEqual(rest(expected));
    expect(owner.units()).toEqual(plain.units());
    expect(textErrors(reply)).toEqual([["terminalTextFailed", "U-T", inputId]]);
  });
});
