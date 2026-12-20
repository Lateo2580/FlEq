import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

const REPO = join(__dirname, "../../..");
const WAITING = "この保存先は別の FlEq がすでに使っています。40 秒以内に終われば、起動を試みます（やめるには Ctrl+C）\n";
const SETTINGS = { apiKey: "watch", appName: "fleq-watch", sound: false };
const work = mkdtempSync(join(tmpdir(), "fleq-si-"));
const spawned: ReturnType<typeof start>[] = [];
// 偽の dmdata。start の frame は watch.mjs と同じ形。
const dmdata = new WebSocketServer({ host: "127.0.0.1", port: 0 });
dmdata.on("connection", (socket) => { socket.send(JSON.stringify({ type: "start", socketId: 1, classifications: [], time: new Date().toISOString() })); });

const save = (home: string, settings: object) => { mkdirSync(join(work, home, "fleq-next"), { recursive: true }); writeFileSync(join(work, home, "fleq-next", "config.json"), JSON.stringify(settings)); };
function start(home: string) {
  const child: ChildProcess = spawn(process.execPath, [join(REPO, "reconstruction/cli/fleq.mjs")], {
    cwd: REPO, stdio: ["pipe", "pipe", "pipe"], // 標準入力は閉じない（閉じると REPL が終わる）
    env: { ...process.env, XDG_CONFIG_HOME: join(work, home), FLEQ_WS_URL: `ws://127.0.0.1:${(dmdata.address() as AddressInfo).port}/`, FLEQ_NO_UPDATE_CHECK: "1" },
  });
  const fleq = { child, out: "", err: "", exit: new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => child.once("exit", (code, signal) => done({ code, signal }))) };
  child.stdout!.setEncoding("utf8").on("data", (text: string) => { fleq.out += text; });
  child.stderr!.setEncoding("utf8").on("data", (text: string) => { fleq.err += text; });
  spawned.push(fleq);
  return fleq;
}
const until = (check: () => void) => vi.waitFor(check, { timeout: 15_000, interval: 20 });
const started = (fleq: ReturnType<typeof start>) => until(() => expect(fleq.out, fleq.err).toContain("受信を始めました"));
// 待つか始まるかのどちらかが出たところで見る（壊れた形を、時間切れでなく「待たずに始まった」で落とす）。
const waiting = async (fleq: ReturnType<typeof start>) => {
  await until(() => expect(fleq.out + fleq.err).not.toBe(""));
  expect([fleq.out, fleq.err]).toEqual(["", WAITING]);
};
const quit = (fleq: ReturnType<typeof start>) => { fleq.child.stdin!.write("quit\n"); return fleq.exit; };

afterAll(async () => {
  for (const { child, exit } of spawned) if (child.exitCode == null && child.signalCode == null) { child.kill("SIGKILL"); await exit; }
  await new Promise((done) => dmdata.close(done));
  rmSync(work, { recursive: true, force: true });
});

// P4-SI-T01 regression (P4-SI-AC01・AC02・AC03・AC05): 実不具合（構造的欠陥台帳 209）
it("P4-SI-T01: 同じ保存先の 2 つ目は待ち、1 つ目の終わりで 1 つだけが起動する。落ちた後の起動は待たない", async () => {
  // (a)
  save("a", SETTINGS);
  save("b", SETTINGS);
  const first = start("a");
  await started(first);
  const other = start("b");
  await started(other);
  expect((await quit(other)).code).toBe(0);
  await until(() => expect(dmdata.clients.size).toBe(1));
  const [kept] = dmdata.clients;
  const pair = [start("a"), start("a")];
  await Promise.all(pair.map(waiting));
  expect([...dmdata.clients]).toEqual([kept]);
  // (b) 待つ前の設定で始めれば、ミュートの行が出ない
  save("a", { ...SETTINGS, mute: { until: null, rules: [] } });
  expect((await quit(first)).code).toBe(0);
  await until(() => expect(pair.some((fleq) => fleq.out.includes("受信を始めました"))).toBe(true));
  const [winner, loser] = pair[0].out !== "" ? pair : [pair[1], pair[0]];
  await until(() => expect(winner.out).toContain("ミュート中です（mute off まで）。"));
  loser.child.kill("SIGINT");
  expect(await loser.exit).toEqual({ code: null, signal: "SIGINT" });
  expect([loser.out, loser.err, winner.err, dmdata.clients.size]).toEqual(["", WAITING, WAITING, 1]);
  // (c)
  winner.child.kill("SIGKILL");
  await winner.exit;
  const next = start("a");
  await started(next);
  expect(next.err).toBe("");
  const last = start("a");
  await waiting(last);
  last.child.kill("SIGINT");
  await last.exit;
  expect((await quit(next)).code).toBe(0);
}, 90_000);
