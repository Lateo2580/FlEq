import { createHash } from "node:crypto";
import { existsSync, lstatSync, unlinkSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { join, resolve } from "node:path";

import { Refusal } from "./settings";

const WAIT_MS = 40_000;
// P4-SI-AC04: Node 20・22 は OS の上限（macOS 104 byte、Linux 108 byte）を越える path を黙って切り詰め、頭の同じ別の保存先の FlEq を待ってしまう。
const PATH_MAX_BYTES = 103;
// P4-SI-D-HOLD: この process が持った名前。同じ process の 2 回目の起動が自分の終わりを待つと、必ず 40 秒で断ることになる。
const held = new Set<string>();

const codeOf = (error: unknown): unknown => error != null && typeof error === "object" && "code" in error ? error.code : undefined;

// P4-SI-D-HOLD: 自分では閉じない（OS が process の終わりに外す）。閉じると、最後の保存の前に外れうるうえ、node がその時 path にある別の物まで消す。
// error の listener を残すのは、起動した後の socket の失敗で FlEq を落とさないため（P4-SI-AC04）。
const listen = (name: string) => new Promise<void>((done, failed) => {
  const server = createServer((socket) => { socket.on("error", () => {}); socket.resume(); socket.unref(); });
  server.on("error", failed);
  server.listen(name, () => { server.unref(); done(); });
});

const reach = (name: string) => new Promise<Socket>((done, failed) => {
  const socket = connect(name, () => done(socket));
  socket.on("error", failed);
  socket.resume(); // 読まないと、相手の終わりの close が来ない
});

// P4-SINGLE-INSTANCE-001: 同じ保存先の FlEq を 1 つに限る。起動してよければ戻り、40 秒待っても 1 つ目が終わらなければ断る。
async function waitForSingleInstance(directory: string): Promise<void> {
  if (!existsSync(directory)) return;
  const win32 = process.platform === "win32";
  const name = win32 ? `\\\\.\\pipe\\fleq-next-${createHash("sha256").update(resolve(directory)).digest("hex").slice(0, 32)}` : join(directory, "run.sock");
  if (held.has(name)) return;
  let timer: NodeJS.Timeout | undefined;
  let expired = false;
  let wake = () => {};
  try {
    // 持てず繋がりもしない試みが続けて 3 回で、確かめられない側（P4-SI-AC04）。
    for (let misses = 0; misses < 3 && (win32 || Buffer.byteLength(name) <= PATH_MAX_BYTES); misses += 1) {
      try { await listen(name); held.add(name); return; }
      catch (error) {
        const code = codeOf(error);
        if (code === "EEXIST" || code === "ENOENT") continue; // ほぼ同時の起動で macOS は EADDRINUSE の代わりに EEXIST を返す。失敗に数えると両方が起動する（Q-SI-RACE (3)）
        if (code !== "EADDRINUSE") break;
      }
      try {
        const found = win32 ? null : lstatSync(name, { bigint: true });
        if (found?.isSocket() === false) break; // Linux は普通の file への connect も ECONNREFUSED なので、繋いだ結果だけで消すと利用者の file が消える
        let first: Socket;
        try { first = await reach(name); }
        catch (error) {
          // 消してよいのは待ち受けの無い ECONNREFUSED だけ。権限などの失敗では、相手が動いていることがある（P4-SI-D-RACE）。
          if (codeOf(error) !== "ECONNREFUSED" || found == null) throw error;
          // 繋いでみた file と同じかを確かめないと、ほぼ同時に起動した相手が作り直した socket を消し、両方が起動する。inode の番号は使い回されうるので ctime も見る。
          const now = lstatSync(name, { bigint: true });
          if (now.ino === found.ino && now.ctimeNs === found.ctimeNs) unlinkSync(name);
          continue;
        }
        if (expired) { first.destroy(); throw new Refusal("40 秒待ちましたが、もう一方の FlEq が終わらないので、起動をやめました。もう一方を終えてから、もう一度起動してください"); }
        await new Promise<void>((done) => {
          wake = done;
          first.on("close", () => done());
          if (timer != null) return; // ほかの待ちが先に起動しても 40 秒を数え直さない（P4-SI-AC01）
          process.stderr.write("この保存先は別の FlEq がすでに使っています。40 秒以内に終われば、起動を試みます（やめるには Ctrl+C）\n");
          // その場で断らずにもう一度持ちにいくのは、1 つ目が終わった知らせより timer が先に来ることがあるため（P4-SI-D-DEADLINE）。
          timer = setTimeout(() => { expired = true; wake(); }, WAIT_MS);
        });
        first.destroy();
        misses = -1; // 繋がったら数え直す
      } catch (error) {
        if (error instanceof Refusal) throw error;
        if (codeOf(error) !== "ENOENT") break;
      }
    }
  } finally { clearTimeout(timer); }
  process.stderr.write("この保存先で別の FlEq が動いているかを確かめられませんでした\n");
}

export { waitForSingleInstance };
