import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockReading, DiagnosticEvent, RuntimeConfirmation, RuntimeDisplayChange, RuntimeUnitId, UnreadableCardView } from "../../contracts/p2-shared-runtime.types";
import type { DisplaySnapshot, DisplaySummaryItem, SnapshotProjectionInput } from "../../contracts/p2-snapshot-sse.types";
import type { OwnerNotice } from "../../contracts/p3-cli-repl.types";
import type { DisplayWireSnapshot } from "../../contracts/p4-display-wire.types";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { initialUnits } from "../../src/runtime/owner-runtime";
import { executionPlaces, runtimeUnits } from "../../src/runtime/unit-coverage";
import { reduceEewUnit, toEewView } from "../../src/units/eew/eew-unit";
import * as wirePath from "../../src/view-projector/display-wire";
import type { DisplayWireInput, DisplayWireState } from "../../src/view-projector/display-wire";
import * as legacyPath from "../../src/view-projector/view-projector";
import { envelope, harnessedRoot, manualAdapter, startHarness, submit, unitBodies } from "../execution-split/owner-harness";
import { decodeXml as decodeQuake, receive as receiveQuake, vxse53 } from "../seismic-unit/seismic-fixture";
import { baseInput, eewStep, eewXml, emptyEew, emptyQuake, material, quietLosses } from "./display-wire-fixture";

// P4-REPORT-FAULT-001 発注 2 (ロ) の AC06: 1 つの分野の画面の値の計算が投げても、ほかを続ける。故障はどれも試験で入れた物。

const KEYS = { "U-E": "eew", "U-W": "weatherCurrent", "U-F": "weatherTimeseries", "U-T": "tsunami", "U-Q": "earthquake", "U-N": "nankai", "U-V": "volcano", "U-L": "landslide",
  "U-R": "flood", "U-B": "briefing", "U-M": "localBulletins", "U-Y": "typhoon" } as const satisfies Record<RuntimeUnitId, keyof DisplaySnapshot["current"]>;
const MIB = 1_048_576;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

// 読むと投げる欄。inside を渡せば、その名の関数の中で読んだ時だけ投げる（同じ欄をほかの計算も読むため）。
function poisoned<T extends object>(target: T, key: keyof T, inside = ""): T {
  const value = target[key];
  return Object.defineProperty(Object.create(null, Object.getOwnPropertyDescriptors(target)), key, { enumerable: true, get() {
    if (new Error().stack!.includes(inside)) throw new TypeError("合成の故障");
    return value;
  } });
}
// 分野の計算が必ず読む確認の状態を、読むと投げる形にする（12 分野に同じ入れ方。どちらの経路でも、中身の控えを書き換えた後に投げる）。
const broken = (confirmation: RuntimeConfirmation, ...units: readonly RuntimeUnitId[]): RuntimeConfirmation =>
  ({ ...confirmation, units: units.reduce((all, unit) => poisoned(all, unit), confirmation.units) });
const confirmedSlot = { whole: null, counts: {}, confirmedScopeCount: 1, scopeBytes: 0, scopes: [], confirmedAt: 1 } as const;
const confirmedAll = (confirmation: RuntimeConfirmation): RuntimeConfirmation => {
  const units = { ...confirmation.units };
  for (const unit of runtimeUnits) units[unit] = { normal: confirmedSlot, training: confirmedSlot, test: confirmedSlot };
  return { ...confirmation, units };
};
const suspects = (items: readonly DisplaySummaryItem[]) => items.map((item) => item.unconfirmed.freshnessSuspect ?? 0);
const states = (items: readonly DisplaySummaryItem[]) => items.map((item) => [item.confirmation.state, item.confirmation.confirmedAt]);
const UNCONFIRMED = [["unconfirmed", null], ["unconfirmed", null], ["unconfirmed", null]];

// ---- composition root を通す ----

const directories: string[] = [];
const roots: { diagnostics: { flush(): Promise<void> } }[] = [];
// 経路ごとに、次からの計算へ渡す入力を差し替える口。
let editLegacy = (input: SnapshotProjectionInput): SnapshotProjectionInput => input, editWire = (input: DisplayWireInput): DisplayWireInput => input;
beforeEach(() => {
  const { projectSnapshot } = legacyPath, { projectDisplayWire } = wirePath;
  vi.spyOn(legacyPath, "projectSnapshot").mockImplementation((input, ...rest) => projectSnapshot(editLegacy(input), ...rest));
  vi.spyOn(wirePath, "projectDisplayWire").mockImplementation((input, ...rest) => projectDisplayWire(editWire(input), ...rest));
});
const heal = () => { editLegacy = (input) => input; editWire = (input) => input; };
function fail(paths: "legacy" | "both", ...units: readonly RuntimeUnitId[]): void {
  editLegacy = (input) => ({ ...input, confirmation: broken(input.confirmation, ...units) });
  if (paths === "both") editWire = (input) => ({ ...input, confirmation: broken(input.confirmation, ...units) });
}
afterEach(async () => {
  heal();
  vi.restoreAllMocks();
  // 診断の書き出しは settle() が待たない。終わる前に消すと、消している途中の directory に file ができる。
  for (const root of roots.splice(0)) await root.diagnostics.flush();
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
function config() {
  const path = mkdtempSync(join(tmpdir(), "fleq-vf-"));
  directories.push(path);
  return { appName: "fleq-p2", legacyAppName: "fleq", stateDirectory: join(path, "state"), legacyStateDirectory: join(path, "legacy"), diagnosticDirectory: join(path, "diagnostics") } as const;
}
const NOW: ClockReading = { wallTimeMs: Date.parse("2026-12-27T21:12:00+09:00"), monotonicMs: 1_000 };
const jst = (ms: number) => new Date(ms + 9 * 3_600_000).toISOString().replace(".000Z", "+09:00");
// 報の時刻だけを試験の時計に合わせる。
const retimed = (body: Uint8Array | string, ms = NOW.wallTimeMs - 60_000) => Buffer.from(String(typeof body === "string" ? body : Buffer.from(body)).replace(/<ReportDateTime>[^<]*/, `<ReportDateTime>${jst(ms)}`)
  .replace(/<TargetDateTime>[^<]*/, `<TargetDateTime>${jst(ms)}`).replace(/(<Control>[\s\S]*?<DateTime>)[^<]*/, `$1${new Date(ms).toISOString()}`));
async function boot(directory = config(), runId = "vf") {
  const notices: OwnerNotice[] = [], old: DisplaySnapshot[] = [], wires: DisplayWireSnapshot[] = [], diagnostics: DiagnosticEvent[] = [];
  const h = harnessedRoot(directory, linkedUnitCodecs, { clock: () => NOW, notificationAdapter: manualAdapter().adapter, onOwnerNotice: (notice) => { notices.push(notice); },
    display: { publish: (snapshot) => { old.push(snapshot); }, publishWire: (snapshot) => { wires.push(snapshot); } } });
  roots.push(h.root);
  const enqueue = h.root.enqueueDiagnostic.bind(h.root);
  vi.spyOn(h.root, "enqueueDiagnostic").mockImplementation((event) => { diagnostics.push(event); return enqueue(event); });
  await startHarness(h, runId, NOW);
  let sequence = 0;
  return { h, notices, last: () => ({ old: old.at(-1)!.current, wire: wires.at(-1)!.current, worker: wires.at(-1)!.worker, screenNotices: old.at(-1)!.notices }),
    failures: () => diagnostics.filter((event) => event.reason === "displayViewFailed"),
    send: async (unit: RuntimeUnitId, body: Uint8Array = retimed(unitBodies[unit].body), headType = unitBodies[unit].headType) => {
      const inputId = `${runId}-${sequence += 1}`;
      await submit(h, envelope(runId, headType, inputId, body, NOW, sequence));
      // 同じ分野の前の保存が終わるまで、次の入力は待たされる。
      for (let turn = 0; !h.delivered.some(({ reply }) => reply.kind === "inputDone" && reply.settlement.inputId === inputId); turn += 1) {
        if (turn === 50) throw new Error(`${inputId} was not answered`);
        h.root.tick(NOW);
        await h.settle();
      }
    } };
}

describe("P4-RF-T09 受入条件 1 つの分野の画面の値の計算の失敗は、その分野だけで止まる（P4-RF-AC06 (1)(2)(8)(10)）", () => {
  it.each(runtimeUnits)("%s: 2 通目の計算で投げると、前の中身のまま 3 つの区分とも未確認になり、ほかの 11 分野は進む。確認の証拠が来ても戻らず、知らせと診断は 1 回", async (unit) => {
    const t = await boot(), key = KEYS[unit], others = runtimeUnits.filter((item) => item !== unit);
    await t.send(unit);
    const before = t.last();
    expect(before.wire[key].contentRevision).not.toBe("0");
    fail("both", unit);
    await t.send(unit, retimed(unitBodies[unit].body, NOW.wallTimeMs - 30_000));
    heal();
    const stopped = t.last();
    for (const path of ["old", "wire"] as const) {
      expect([states(stopped[path][key].items), suspects(stopped[path][key].items)]).toEqual([UNCONFIRMED, suspects(before[path][key].items).map((count) => count + 1)]);
      expect({ ...stopped[path][key], items: null }).toEqual({ ...before[path][key], items: null });
      expect(stopped[path][key].items.map((item) => item.activeCount)).toEqual(before[path][key].items.map((item) => item.activeCount));
    }
    for (const other of others) await t.send(other);
    t.h.root["current"] = { ...t.h.root.state, confirmation: confirmedAll(t.h.root.state.confirmation) };
    t.h.root.tick(NOW);
    await t.h.settle();
    const after = t.last();
    for (const path of ["old", "wire"] as const) {
      expect(after[path][key]).toEqual(stopped[path][key]);
      expect(others.filter((other) => after[path][KEYS[other]].contentRevision === before[path][KEYS[other]].contentRevision)).toEqual([]);
      expect(others.filter((other) => after[path][KEYS[other]].items[1].confirmation.state !== "confirmed")).toEqual([]);
    }
    expect(t.notices).toEqual([{ kind: "viewStopped", units: [unit], fromWallMs: NOW.wallTimeMs }]);
    expect(t.failures().map((event) => [event.level, event.unit, event.component.includes("TypeError: 合成の故障 at ")])).toEqual([["ERROR", unit, true]]);
    expect(after.worker).toEqual(before.worker);
  });

  it("まだ 1 度も送っていない分野で投げれば 0 件・未確認。保存から戻した地震で投げても起動が終わり、ほかの分野は進む", async () => {
    const directory = config(), first = await boot(directory, "vf-a");
    await first.send("U-Q", Buffer.from(vxse53({ at: jst(NOW.wallTimeMs - 60_000) })), "VXSE53");
    expect(first.last().wire.earthquake.wire.rows).toHaveLength(1);
    await first.h.root.driveCheckpoint();
    await first.h.settle();
    fail("both", ...runtimeUnits);
    const t = await boot(directory, "vf-b");
    heal();
    const { old, wire } = t.last();
    expect(t.h.unit("U-Q").earthquakes).toHaveLength(1);
    for (const unit of runtimeUnits) for (const domain of [old[KEYS[unit]], wire[KEYS[unit]]])
      expect([unit, states(domain.items), domain.items.map((item) => item.activeCount), domain.contentRevision]).toEqual([unit, UNCONFIRMED, [0, 0, 0], "0"]);
    expect([old.earthquake.delivery === "full" && old.earthquake.view.earthquakes, wire.earthquake.wire.rows, wire.eew.wire, wire.flood.delivery === "full" && wire.flood.wire.items])
      .toEqual([[], [], { cards: [], composites: [[]], omitted: 0 }, []]);
    expect(t.notices).toEqual([{ kind: "viewStopped", units: runtimeUnits, fromWallMs: NOW.wallTimeMs }]);
  });

  it("洪水で投げた公開の後も、緊急地震速報は両方の画面に出る。/ 向けだけで投げれば、新しい画面の洪水は進む。2 分野が同時に止まれば知らせは 1 回", async () => {
    const flood = readFileSync("test/fixtures/16_00_01_260603_VXKO70_kozagawa_l5.xml", "utf8"), t = await boot();
    await t.send("U-R", retimed(flood), "VXKO70");
    const before = t.last();
    fail("legacy", "U-R");
    await t.send("U-R", retimed(flood.replace(/<Serial>[^<]*/, "<Serial>99"), NOW.wallTimeMs - 30_000), "VXKO70");
    heal();
    const after = t.last();
    expect([after.old.flood.contentRevision === before.old.flood.contentRevision, after.wire.flood.contentRevision === before.wire.flood.contentRevision]).toEqual([true, false]);
    expect([states(after.old.flood.items), after.wire.flood.items[0].unconfirmed.freshnessSuspect]).toEqual([UNCONFIRMED, before.wire.flood.items[0].unconfirmed.freshnessSuspect]);
    await t.send("U-E");
    expect([t.last().wire.eew.wire.cards.length, t.last().old.eew.items[0].activeCount]).toEqual([1, 1]);
    fail("both", "U-R", "U-Y", "U-L");
    await t.send("U-T");
    heal();
    expect(t.last().wire.tsunami.wire.forecasts).toHaveLength(1);
    // 洪水は / 向けで知らせ終えたので、新しい画面で止まっても重ねない。
    expect(t.notices.map((notice) => notice.kind === "viewStopped" && notice.units)).toEqual([["U-R"], ["U-L", "U-Y"]]);
    expect(t.failures().map((event) => event.unit).sort()).toEqual(["U-L", "U-R", "U-Y"]);
  });

  it("場所ごと止まった分野も、画面へ送る値だけが同じ印で未確認になる（P4-RF-AC06 (9)）", async () => {
    const t = await boot();
    t.h.root["current"] = { ...t.h.root.state, confirmation: confirmedAll(t.h.root.state.confirmation) };
    t.h.root.ownerFailed("urgent", new Error("stopped"));
    const { old, wire } = t.last();
    for (const unit of runtimeUnits) for (const domain of [old[KEYS[unit]], wire[KEYS[unit]]])
      expect([unit, states(domain.items)[0][0], suspects(domain.items)]).toEqual(executionPlaces[unit] === "urgent" ? [unit, "unconfirmed", [1, 1, 1]] : [unit, "confirmed", [0, 0, 0]]);
    expect(t.h.root.state.confirmation.units["U-T"].normal).toBe(confirmedSlot);
  });
});

// ---- 射影を直に呼ぶ ----

const AT = Date.parse("2099-01-01T09:00:00+09:00");
const at = (seconds: number) => jst(AT + seconds * 1_000);
const id = (index: number) => `2099010100${String(index).padStart(4, "0")}`;
type EewOptions = Partial<Parameters<typeof eewXml>[0]>;
const live = (index: number, seconds: number, options: EewOptions = {}) => eewXml({ eventId: id(index), at: at(seconds), areas: [["622", "3", "3"]], ...options });
const finalOf = (index: number, seconds: number) => live(index, seconds, { serial: 2, body: (body) => `${body}<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory>` });
const cancelOf = (index: number, seconds: number) => live(index, seconds, { serial: 9, cancel: true });
const { projectDisplayWire } = wirePath, { projectSnapshot } = legacyPath;

// 緊急地震速報と、それを閉じる地震の情報だけが動く 1 本の列。どちらの経路にも同じ差分を渡す。
async function screen() {
  const { input, old } = await baseInput(), failures: unknown[] = [];
  let eew = emptyEew(), quake = emptyQuake(), wire: DisplayWireState | null = null, legacy: Parameters<typeof projectSnapshot>[1] = old;
  const failed = (place: unknown) => { failures.push(place); };
  const publish = (changes: readonly RuntimeDisplayChange[], fault = false) => {
    const confirmation = fault ? broken(input.confirmation, "U-E") : input.confirmation, view = toEewView(eew);
    const result = projectDisplayWire({ projection: { ...input, displayChanges: changes }, views: { ...input, eew: view }, confirmation, notices: [], removalLoss: quietLosses }, wire, failed);
    wire = result.state;
    legacy = projectSnapshot({ ...input, eew: view, displayChanges: changes, confirmation }, legacy, { failed, empty: () => input }).state;
    return { wire: wire.snapshot!.current.eew, legacy: legacy.snapshot!.current.eew };
  };
  publish([]);
  const take = (step: ReturnType<typeof reduceEewUnit>) => { eew = step.state; return step.displayChanges; };
  return { publish, failures, state: () => wire!,
    eew: (xml: string, family: "VXSE43" | "VXSE45" = "VXSE43") => take(eewStep(eew, xml, family)),
    tick: (seconds: number) => take(reduceEewUnit(eew, { kind: "deadline", clock: { wallTimeMs: AT + seconds * 1_000, monotonicMs: 0 } })),
    quake: (index: number, seconds: number) => {
      const step = receiveQuake(quake, decodeQuake(vxse53({ eventId: id(index), at: at(seconds) }), "VXSE53"), { wallTimeMs: AT + seconds * 1_000 + 1_000, monotonicMs: 0 });
      quake = step.state;
      return step.displayChanges;
    } };
}
const shown = ({ wire }: { wire: DisplayWireSnapshot["current"]["eew"] }) => ({ cards: wire.wire.cards.map((card) => `${Number(card.eventId.slice(-2))}:${card.letter}:${card.slot.column}${card.slot.row}`),
  painted: wire.wire.composites[0].length !== 0, omitted: wire.wire.omitted });

describe("P4-RF-T09 受入条件 新しい画面の緊急地震速報は、止まった後も終わった物を残さない（P4-RF-AC06 (3)）", () => {
  it("止める公開で 1 枚が取消、次に残りが期限切れ: カードが 1 枚・0 枚、塗りは最初の取消で空、内容版は毎回違う。/ 向けは止まった時のまま", async () => {
    const s = await screen();
    s.publish(s.eew(live(1, 0)));
    const before = s.publish(s.eew(live(2, 10)));
    expect(shown(before)).toEqual({ cards: ["1:A:right0", "2:B:right1"], painted: true, omitted: 0 });
    const cancelled = s.publish(s.eew(cancelOf(1, 20)), true);
    expect(s.failures).toEqual(["U-E", "U-E"]);
    expect(shown(cancelled)).toEqual({ cards: ["2:B:right0"], painted: false, omitted: 0 });
    // 残るカードは、2 枚の時に送った形のまま（枚数で変わる形を作り直さない）。
    expect({ ...cancelled.wire.wire.cards[0], slot: null }).toEqual({ ...before.wire.wire.cards[1], slot: null });
    expect(s.publish([]).wire).toBe(cancelled.wire);
    const expired = s.publish(s.tick(700));
    expect(shown(expired)).toEqual({ cards: [], painted: false, omitted: 0 });
    expect(new Set([before, cancelled, expired].map(({ wire }) => wire.contentRevision)).size).toBe(3);
    // 外したカードと塗りは戻らず、新しい報は件数にだけ入る。
    expect(shown(s.publish(s.eew(live(1, 710))))).toEqual({ cards: [], painted: false, omitted: 1 });
    expect([cancelled, expired].map(({ legacy }) => [legacy.contentRevision, legacy.delivery === "full" && legacy.view.current.length, legacy.items[0].activeCount]))
      .toEqual([[before.legacy.contentRevision, 2, 2], [before.legacy.contentRevision, 2, 2]]);
  });

  it("右の列の 1 番上が終わると残る 2 枚が詰まり、3 枚とも終わると左の列の 1 枚が右の列へ移る", async () => {
    const s = await screen();
    for (const index of [1, 2, 3, 4]) s.publish(s.eew(live(index, index)));
    expect(shown(s.publish([], true)).cards).toEqual(["1:A:right0", "2:B:right1", "3:C:right2", "4:D:left0"]);
    expect(shown(s.publish(s.eew(cancelOf(1, 10))))).toEqual({ cards: ["2:B:right0", "3:C:right1", "4:D:left0"], painted: false, omitted: 0 });
    s.publish(s.eew(cancelOf(2, 11)));
    expect(shown(s.publish(s.eew(cancelOf(3, 12)))).cards).toEqual(["4:D:right0"]);
  });

  it("出ていた取消のカードは止めた公開で外れ、同じ地震に新しい報が来た公開でも残らない", async () => {
    const s = await screen();
    s.publish(s.eew(live(1, 0)));
    s.publish(s.eew(live(2, 1)));
    s.publish(s.eew(cancelOf(1, 10)));
    expect(shown(s.publish(s.eew(live(1, 20, { serial: 10 })), true))).toEqual({ cards: ["2:B:right0"], painted: true, omitted: 1 });
  });

  it("VXSE45 だけが期限切れで VXSE43 が続く時は、カードも塗りも残る", async () => {
    const s = await screen();
    s.publish(s.eew(live(1, 0, { family: "VXSE45" }), "VXSE45"));
    const before = s.publish(s.eew(live(1, 60)));
    s.publish([], true);
    const changes = s.tick(630);
    expect(changes.map((change) => [change.subject.split("/")[1], change.after])).toEqual([["VXSE45", null]]);
    expect(s.publish(changes).wire.wire).toEqual(before.wire.wire);
  });

  it("止まる前に地震の情報で閉じた地震の期限が切れても、訓練の地震が終わっても、続いている通常の地震の塗りは残る", async () => {
    const s = await screen();
    s.publish(s.eew(live(2, 0)));
    s.publish(s.eew(live(3, 1, { status: "訓練" })));
    s.publish(s.eew(finalOf(1, 10)));
    s.publish(s.quake(1, 20));
    expect(shown(s.publish([], true))).toEqual({ cards: ["2:A:right0", "3:B:right1"], painted: true, omitted: 0 });
    const expired = s.tick(140);
    expect(expired.map((change) => [change.subject, change.after])).toEqual([[`normal/VXSE43/${id(1)}`, null]]);
    expect(shown(s.publish(expired))).toEqual({ cards: ["2:A:right0", "3:B:right1"], painted: true, omitted: 0 });
    expect(shown(s.publish(s.eew(live(3, 150, { serial: 9, cancel: true, status: "訓練" }))))).toEqual({ cards: ["2:A:right0"], painted: true, omitted: 0 });
  });

  it("8 件続いてカードが 6 枚の時に、カードに出ていない地震の 1 つが終わると、カードは残り、塗りが空になり、出ない件数が 1 減る", async () => {
    const s = await screen();
    for (let index = 1; index <= 8; index += 1) s.publish(s.eew(live(index, index)));
    const stopped = shown(s.publish([], true));
    expect([stopped.cards.length, stopped.painted, stopped.omitted]).toEqual([6, true, 2]);
    const hidden = [1, 2, 3, 4, 5, 6, 7, 8].filter((index) => !stopped.cards.some((card) => card.startsWith(`${index}:`)));
    expect(shown(s.publish(s.eew(cancelOf(hidden[0], 20))))).toEqual({ cards: stopped.cards, painted: false, omitted: 1 });
  });

  // 失効した記録ごとに残り全部を読むと、多い時に件数の 2 乗になる（ヘルツのレビューの P2-4）。
  it("止まった後にまとめて期限が切れても、続いている地震の全部を読むのは、件数によらず 1 回の公開に 2 回（終わった物を外す計算と、お知らせを隠す計算）", async () => {
    const s = await screen();
    for (let index = 1; index <= 6; index += 1) s.publish(s.eew(live(index, index)));
    s.publish([], true);
    const reads = vi.spyOn(s.state().stops.eew!.live, "values"), expired = s.tick(700);
    expect(expired).toHaveLength(6);
    expect(shown(s.publish(expired)).cards).toEqual([]);
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("投げた公開で閉じた地震は続いている地震に数え、期限が来ればカードも塗りも消える（計算の途中で投げた時）", async () => {
    const s = await screen();
    s.publish(s.eew(live(1, 0)));
    s.publish(s.eew(finalOf(1, 10)));
    s.publish(s.eew(live(2, 11)));
    // 2 番の続報の予測が欠けた形: 地震の情報で 1 番の閉じた印を書いた後、塗りの参照数を引いた所で投げる。
    const torn = structuredClone(s.eew(live(2, 20, { serial: 2 })));
    for (const change of torn) if (change.after?.unit === "U-E" && change.after.current != null) Reflect.deleteProperty(change.after.current, "prediction");
    expect(shown(s.publish([...s.quake(1, 20), ...torn]))).toEqual({ cards: ["1:A:right0", "2:B:right1"], painted: true, omitted: 0 });
    expect(s.failures[0]).toBe("U-E");
    expect(shown(s.publish(s.tick(140)))).toEqual({ cards: ["2:B:right0"], painted: false, omitted: 0 });
  });
});

// 読めない報のカードの区域で、分野の包みを重くする（display-capacity.test.ts と同じ組み方。区域 1 つは 45 byte）。
const heavy = (inputId: string, areas: number): readonly UnreadableCardView[] => [{ kind: "unreadable", inputId, headType: "VPWW54", operation: "normal", receivedAt: 1, reason: "xmlInvalid",
  title: null, headline: null, reportDateTimeRaw: null, rawCut: false, count: 1, hasRaw: true, areas: Array.from({ length: areas }, () => ({ code: "1000000", name: "地域", value: 0 })) }];

// 市町村の名前だけで全体の上限を越える地震の報。
const hugeQuake = () => receiveQuake(emptyQuake(), decodeQuake(vxse53({ at: at(0), city: Array.from({ length: 12_000 }, (_, index) =>
  `<City><Name>市町村${index}</Name><Code>${1_000_000 + index}</Code><MaxInt>3</MaxInt></City>`).join("") }), "VXSE53"), { wallTimeMs: AT + 1_000, monotonicMs: 0 });

describe("P4-RF-T09 契約境界 止めた分野の全文と要約（P4-RF-AC06 (4)）", () => {
  // 洪水の包みは約 300 KB。気象が約 1 MB の間だけ全体が 1 MiB を越える（要約の順は洪水が先）。
  async function pair() {
    const { input, old } = await baseInput();
    let wire: DisplayWireState | null = null, legacy: Parameters<typeof projectSnapshot>[1] = old;
    return (weather: number, fault = false) => {
      const views = { ...input, flood: { ...input.flood, contentRevision: "1", unreadableCards: heavy("r", 6_700) }, weatherCurrent: { ...input.weatherCurrent, contentRevision: String(weather + 1), unreadableCards: heavy("w", weather) } };
      const confirmation = fault ? broken(input.confirmation, "U-R") : input.confirmation;
      const result = projectDisplayWire({ projection: { ...input, displayChanges: [] }, views, confirmation, notices: [], removalLoss: quietLosses }, wire, () => {});
      wire = result.state;
      legacy = projectSnapshot({ ...views, displayChanges: [], confirmation }, legacy, { failed: () => {}, empty: () => input }).state;
      expect([bytes(wire.snapshot) <= MIB, bytes(legacy.snapshot) <= MIB]).toEqual([true, true]);
      return [wire.snapshot!.current.flood, legacy.snapshot!.current.flood] as const;
    };
  }
  const deliveries = (domains: readonly Readonly<{ delivery: string }>[]) => domains.map(({ delivery }) => delivery);

  it("全文の時に止まった洪水は、全体が上限を越える間だけ要約になる", async () => {
    const publish = await pair();
    expect(deliveries(publish(0))).toEqual(["full", "full"]);
    const stopped = publish(0, true);
    expect(deliveries(publish(20_000))).toEqual(["summary", "summary"]);
    const [wire, legacy] = publish(0);
    expect([wire, legacy]).toEqual(stopped);
  });

  it("要約の時に止まった洪水は、余りが戻っても要約のまま", async () => {
    const publish = await pair();
    expect(deliveries(publish(20_000))).toEqual(["summary", "summary"]);
    const stopped = publish(20_000, true);
    expect(deliveries(stopped)).toEqual(["summary", "summary"]);
    expect(publish(0)).toEqual(stopped);
  });

  it("/ 向けで要約のまま止まった地震は、送る要約の byte で数えるので、ほかの分野を要約にしない（ヘルツのレビューの P2-2）", async () => {
    const { input, old } = await baseInput(), step = hugeQuake(), faults = { failed: () => {}, empty: () => input };
    const quake = { ...input, earthquake: linkedUnitTable["U-Q"].toView(step.state) }, flood = { ...input.flood, contentRevision: "1", unreadableCards: heavy("r", 2_000) };
    const first = projectSnapshot({ ...quake, displayChanges: step.displayChanges }, old, faults);
    const stopped = projectSnapshot({ ...quake, displayChanges: [], confirmation: broken(input.confirmation, "U-Q") }, first.state, faults);
    const after = projectSnapshot({ ...quake, flood, displayChanges: [] }, stopped.state, faults).state.snapshot!.current;
    expect([first, stopped].map(({ state }) => state.snapshot!.current.earthquake)).toMatchObject([{ delivery: "summary" }, { delivery: "summary" }]);
    expect(after.earthquake).toEqual(stopped.state.snapshot!.current.earthquake);
    expect([after.flood.delivery, bytes(after.flood) > 65_536]).toEqual(["full", true]);
  });
});

describe("P4-RF-T10 受入条件 分野に分けられない計算の失敗は、投げた部分だけを次の値にする（P4-RF-AC06 (5)）", () => {
  // 洪水が 1 件出ている所へ、緊急地震速報の第 1 報と洪水の取消を同じ公開で入れる。poison は、その 1 回の公開の入力だけに当てる。
  async function together(poison: (input: DisplayWireInput) => DisplayWireInput, poisonLegacy: (input: SnapshotProjectionInput) => SnapshotProjectionInput = (input) => input) {
    const { input, old } = await baseInput(), reduce = linkedUnitTable["U-R"].reduce, failures: unknown[] = [], legacyFailures: unknown[] = [];
    const xml = String(retimed(readFileSync("test/fixtures/16_06_01_220728_VXKO50.xml", "utf8"), AT)), clock = { wallTimeMs: AT + 1_000, monotonicMs: 0 };
    const up = reduce(initialUnits["U-R"], { kind: "receive", material: material(xml, "VXKO50"), clock });
    const down = reduce(up.state, { kind: "receive", material: material(String(retimed(xml, AT + 5_000)).replace("<InfoType>発表", "<InfoType>取消"), "VXKO50"), clock: { wallTimeMs: AT + 6_000, monotonicMs: 0 } });
    expect(down.displayChanges.map((change) => change.after)).toEqual([null]);
    const first = eewStep(emptyEew(), live(1, 5)), second = eewStep(first.state, live(1, 8, { serial: 2 }));
    let wire: DisplayWireState | null = null, legacy: Parameters<typeof projectSnapshot>[1] = old;
    const publish = (eew: typeof first.state, flood: typeof up.state, displayChanges: readonly RuntimeDisplayChange[], fault = false) => {
      const views = { ...input, eew: toEewView(eew), flood: linkedUnitTable["U-R"].toView(flood) };
      const outcomes = displayChanges.some((item) => item.unit === "U-E") ? (eew === first.state ? first : second).outcomes.map((outcome) => ({ unit: "U-E" as const, outcome })) : [];
      const legacyInput = { ...views, displayChanges, outcomes };
      const shown = projectSnapshot(fault ? poisonLegacy(legacyInput) : legacyInput, legacy, { failed: (place) => { legacyFailures.push(place); }, empty: () => input });
      const wireInput: DisplayWireInput = { projection: { ...input, displayChanges }, views, confirmation: input.confirmation, notices: shown.state.notices, removalLoss: quietLosses };
      const result = projectDisplayWire(fault ? poison(wireInput) : wireInput, wire, (place) => { failures.push(place); });
      wire = result.state;
      legacy = shown.state;
      if (result.kind !== "projected") throw new Error(result.kind);
      return { urgent: result.urgent, wire: result.snapshot, legacy: legacy.snapshot! };
    };
    const before = publish(emptyEew(), up.state, up.displayChanges);
    const at1 = publish(first.state, down.state, [...first.displayChanges, ...down.displayChanges], true), at2 = publish(second.state, down.state, second.displayChanges);
    // どの部分で投げても、この公開の変化はカードと件数に入り、次の公開も続く。
    for (const { wire: { current }, legacy: { current: olds } } of [at1, at2])
      expect([current.eew.wire.cards.length, current.eew.items[0].activeCount, olds.eew.items[0].activeCount, current.flood.items[0].activeCount, olds.flood.items[0].activeCount]).toEqual([1, 1, 1, 0, 0]);
    expect(at2.wire.current.eew.wire.cards[0].serial).toBe(2);
    expect(before.wire.current.flood.items[0].activeCount).toBe(1);
    return { before, at1, at2, failures, legacyFailures };
  }
  const change = (unit: RuntimeUnitId, edit: (value: RuntimeDisplayChange) => RuntimeDisplayChange) => (input: DisplayWireInput): DisplayWireInput =>
    ({ ...input, projection: { ...input.projection, displayChanges: input.projection.displayChanges.map((item) => item.unit === unit ? edit(item) : item) } });

  it("急ぐかの判定: 待ってよい洪水の新しい報でも、急ぐ公開になる", async () => {
    const { input } = await baseInput(), xml = String(retimed(readFileSync("test/fixtures/16_06_01_220728_VXKO50.xml", "utf8"), AT));
    const up = linkedUnitTable["U-R"].reduce(initialUnits["U-R"], { kind: "receive", material: material(xml, "VXKO50"), clock: { wallTimeMs: AT + 1_000, monotonicMs: 0 } });
    const run = (edit: (input: DisplayWireInput) => DisplayWireInput) => {
      const failures: unknown[] = [], views = { ...input, flood: linkedUnitTable["U-R"].toView(up.state) };
      const source = (displayChanges: readonly RuntimeDisplayChange[]): DisplayWireInput => ({ projection: { ...input, displayChanges }, views, confirmation: input.confirmation, notices: [], removalLoss: quietLosses });
      const result = projectDisplayWire(edit(source(up.displayChanges)), projectDisplayWire({ ...source([]), views: input }, null).state, (place) => { failures.push(place); });
      return [failures, result.kind === "projected" && result.urgent, result.state.snapshot?.current.flood.items[0].activeCount];
    };
    expect(run((value) => value)).toEqual([[], false, 1]);
    expect(run(change("U-R", (item) => poisoned(item, "after", "urgentOf")))).toEqual([["urgent"], true, 1]);
  });

  it("消えた物の一覧: 前に送った値（まだ無いので空）のまま", async () => {
    const { at1, at2, failures } = await together(change("U-R", (item) => poisoned(item, "after", "projectRemovals")));
    expect([failures, at1.wire.removals, at2.wire.removals]).toEqual([["removals"], {}, {}]);
  });

  it("落とした物の一覧: 前に送った値のまま", async () => {
    const { before, at1, failures } = await together((input) => ({ ...input, removalLoss: poisoned(input.removalLoss, "mirror") }));
    expect(failures).toEqual(["losses"]);
    expect(at1.wire.losses).toBe(before.wire.losses);
  });

  it("お知らせを隠す計算: この公開だけ 0 件で、次の公開で出る", async () => {
    const { at1, at2, failures } = await together(change("U-E", (item) => poisoned(item, "after", "hiddenNotices")));
    expect([failures, at1.legacy.notices.length, at1.wire.notices, at2.wire.notices]).toEqual([["notices"], 1, [], at1.legacy.notices]);
  });

  it("お知らせを作る計算（/ 向け）: 両方の画面で 0 件", async () => {
    const { at1, failures, legacyFailures } = await together((input) => input, (input) => poisoned(input, "nowMs", "attempt"));
    expect([failures, legacyFailures, at1.wire.notices, at1.legacy.notices]).toEqual([[], ["notices"], [], []]);
  });

  it("要約の選び（新しい画面）: 全体が上限を越える所で、9 分野が要約、緊急地震速報・津波・地震は全文で、上限に収まる。次の公開でまた選ぶ", async () => {
    const { input } = await baseInput(), failures: unknown[] = [];
    const views = { ...input, weatherCurrent: { ...input.weatherCurrent, unreadableCards: heavy("w", 24_500) } };
    const source = (connection: SnapshotProjectionInput["connection"]): DisplayWireInput => ({ projection: { ...input, connection }, views, confirmation: input.confirmation, notices: [], removalLoss: quietLosses });
    const throwing = Object.assign({ ...input.connection }, { toJSON() { if (new Error().stack!.includes("commonBytes")) throw new TypeError("合成の故障"); return input.connection; } });
    const result = projectDisplayWire(source(throwing), null, (place) => { failures.push(place); });
    if (result.kind !== "projected") throw new Error(result.kind);
    const summaries = ({ current }: DisplayWireSnapshot) => Object.values(current).flatMap((domain) => "delivery" in domain && domain.delivery === "summary" ? [domain.unit] : []);
    expect(failures).toEqual(["summaries"]);
    expect(summaries(result.snapshot).sort()).toEqual(runtimeUnits.filter((unit) => !["U-E", "U-T", "U-Q"].includes(unit)).sort());
    expect(bytes(result.snapshot)).toBeLessThanOrEqual(MIB);
    expect(summaries(projectDisplayWire(source(input.connection), result.state, () => {}).state.snapshot!)).toEqual(["U-W"]);
  });

  it("要約の選び（/ 向け）: 市町村の名前だけで上限を越える地震の報で、地震が要約になり、上限に収まる", async () => {
    const { input, old } = await baseInput(), failures: unknown[] = [];
    const step = hugeQuake();
    const first = projectSnapshot({ ...input, earthquake: linkedUnitTable["U-Q"].toView(step.state), displayChanges: step.displayChanges }, old, { failed: () => {}, empty: () => input });
    // 変わらない分野は前の控えをそのまま使うので、控えの byte を読む所で投げる。
    const again = projectSnapshot({ ...input, earthquake: linkedUnitTable["U-Q"].toView(step.state), displayChanges: [], connection: { ...input.connection, lastInputAt: 1 } },
      { ...first.state, domains: { ...first.state.domains, flood: poisoned(first.state.domains.flood, "utf8Bytes", "attempt") } }, { failed: (place) => { failures.push(place); }, empty: () => input });
    if (again.kind !== "projected") throw new Error(again.kind);
    expect([failures, again.snapshot.current.earthquake.delivery, again.snapshot.current.flood.delivery]).toEqual([["summaries"], "summary", "full"]);
    expect(bytes(again.snapshot)).toBeLessThanOrEqual(MIB);
  });

  it("composition root では、分野が止まらず知らせも出ず、診断は部分ごとに 1 件", async () => {
    const t = await boot(), before = t.last();
    editLegacy = (input) => poisoned(input, "nowMs", "attempt");
    editWire = (input) => ({ ...input, removalLoss: poisoned(input.removalLoss, "mirror") });
    await t.send("U-E");
    await t.send("U-T");
    heal();
    expect([t.last().wire.eew.wire.cards.length, t.last().wire.tsunami.wire.forecasts.length, t.last().screenNotices]).toEqual([1, 1, []]);
    expect([t.notices, t.last().worker]).toEqual([[], before.worker]);
    expect(t.failures().map((event) => [event.unit, event.component.split(":")[0]])).toEqual([[undefined, "view-projector.notices"], [undefined, "display-wire.losses"]]);
  });
});
