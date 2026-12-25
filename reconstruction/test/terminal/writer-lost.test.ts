import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createTerminalOutput } from "../../src/terminal/output";

const fakes = vi.hoisted(() => ({ worker: null as null | (() => object), spawned: [] as unknown[][] }));
vi.mock("node:worker_threads", async (original) => ({ ...await original<typeof import("node:worker_threads")>(),
  // new で呼ばれ、返した object がそのまま worker になる。
  Worker: function Worker() { return fakes.worker!(); } }));
vi.mock("node:child_process", async (original) => ({ ...await original<typeof import("node:child_process")>(),
  spawn: (...args: unknown[]) => { fakes.spawned.push(args); return Object.assign(new EventEmitter(), { unref() {} }); } }));

const LOST = "端末へ表示する処理が止まったため、以後この端末には電文や返事を表示しません（受信と通知は続けます）\n";
const told = [[process.execPath, ["-e", "process.stderr.write(process.argv[1])", LOST], { stdio: ["ignore", "ignore", "inherit"] }]];
let opened: ReturnType<typeof createTerminalOutput> | null = null;
// platform は createTerminalOutput の中で 1 回だけ読む。
function start(worker: () => object) {
  const real = process.platform;
  fakes.worker = worker;
  Object.defineProperty(process, "platform", { value: "linux" });
  try { return opened = createTerminalOutput({ tipInterval: 0 }); } finally { Object.defineProperty(process, "platform", { value: real }); }
}
const fakeWorker = () => Object.assign(new EventEmitter(), { unref() {}, postMessage: vi.fn(), terminate: () => Promise.resolve(0) });

// 閉じないと stdout の resize の購読が次の試験に残る。
afterEach(async () => { await opened?.close(); opened = null; fakes.spawned.length = 0; vi.restoreAllMocks(); });

// P4-TOUT-T06 regression / P4-TOUT-AC04
describe("P4-TOUT-T06 macOS・Linux の書き手が消えた知らせ", () => {
  it.each([["例外", ["error"]], ["終了", ["exit"]], ["例外と終了の両方", ["error", "exit"]]])("%s で 1 回だけ別の process に書かせ、main は標準エラーへ書かず、列を止める", (_name, events) => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true), worker = fakeWorker();
    const terminal = start(() => worker);
    terminal.line("一行目");
    for (const event of events) worker.emit(event, event === "error" ? new Error("lost") : 1);
    terminal.line("二行目");
    expect(fakes.spawned).toEqual(told);
    expect([worker.postMessage.mock.calls.length, terminal.drained()]).toEqual([1, true]);
    expect(stderr).not.toHaveBeenCalled();
  });

  it("起動が同期で投げても main に投げず、1 回知らせる", () => {
    const terminal = start(() => { throw new Error("start"); });
    expect(() => { terminal.line("一行目"); }).not.toThrow();
    expect(fakes.spawned).toEqual(told);
  });

  it("閉じ始めた後の終了では知らせない", async () => {
    const worker = fakeWorker(), terminal = start(() => worker);
    terminal.line("一行目");
    const closing = terminal.close();
    worker.emit("exit", 1);
    await closing;
    expect(fakes.spawned).toEqual([]);
  });
});
