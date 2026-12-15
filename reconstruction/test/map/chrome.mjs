// P4-MAP-001 の smoke・試作・測定が共有する、Chrome（CDP）を起こして式を評価する部品。
// FLEQ_CHROME で Chrome・Chromium の実行 file を替える（Pi では Chromium）。途中で throw しても close で必ず kill する。
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const CHROME = process.env.FLEQ_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function openChrome({ headless = true } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "fleq-m0-chrome-"));
  const port = 9800 + Math.floor(Math.random() * 500);
  const chrome = spawn(CHROME, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    ...(headless ? ["--headless=new"] : []), "--force-color-profile=srgb", "--disable-background-timer-throttling", "about:blank"], { stdio: "ignore" });
  const exited = new Promise((done) => chrome.once("exit", done));
  let socket = null;
  const close = async () => {
    socket?.close();
    chrome.kill();
    await Promise.race([exited, sleep(5000)]);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    for (let i = 0; i < 100 && socket == null; i++) {
      try {
        const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((target) => target.type === "page");
        if (page != null) socket = new WebSocket(page.webSocketDebuggerUrl);
      } catch { /* 起動待ち */ }
      if (socket == null) await sleep(100);
    }
    if (socket == null) throw new Error("chrome did not start");
    await new Promise((done) => socket.once("open", done));
  } catch (error) { await close(); throw error; }
  let nextId = 0;
  const waiting = new Map(), listeners = new Set();
  socket.on("message", (raw) => { const message = JSON.parse(raw.toString()); waiting.get(message.id)?.(message); for (const listener of listeners) listener(message); });
  // CDP の event（id の無い message）を受ける。戻り値で外す
  const listen = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
  const send = (method, params = {}) => new Promise((done, fail) => {
    const id = ++nextId;
    waiting.set(id, (message) => { waiting.delete(id); if (message.error != null) fail(new Error(message.error.message)); else done(message.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const answer = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (answer.exceptionDetails != null) throw new Error(`${answer.exceptionDetails.text} ${answer.exceptionDetails.exception?.description ?? ""}`);
    return answer.result.value;
  };
  const until = async (expression, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await evaluate(expression)) return true; await sleep(50); } return false; };
  // 1920×1080 の画面を作って開く（--window-size だけでは viewport の高さが減る）
  // emulate が偽なら画面の大きさを替えない（Pi の実の画面で測る）
  const open = async (url, emulate = true) => {
    await send("Page.enable");
    if (emulate) await send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url });
  };
  return { send, evaluate, until, open, close, listen };
}

export { openChrome, sleep };
