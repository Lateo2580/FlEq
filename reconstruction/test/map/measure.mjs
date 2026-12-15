// P4-MAP-AC09 描画方式の測定（計画 §4.5 の段 1 の N13）。node reconstruction/test/map/measure.mjs [--shot <png の path>] [--real]
// Pi の Chromium で開いて JSON を出す（FLEQ_CHROME で Chromium の実行 file、FLEQ_HEADLESS=0 で画面に出す、--real で画面の大きさを替えない）。
// 先に tsc（reconstruction/tsconfig.json と screen の tsconfig）が要る。合否は付けない（値は Pi の段 1 で表示設計 spec に写す）。
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { startDisplayServer } from "../../dist/src/http-sse/http-sse.js";
import { openChrome, sleep } from "./chrome.mjs";

const repo = join(import.meta.dirname, "../../..");
const WORKER = { state: "healthy", lastProgressAtMonotonicMs: null, lastResponseAtMonotonicMs: null };

// 試作・測定のページを /display で配る server（module は製品の dist/screen、形の file は G0 の資材）
function servePage(page) {
  return startDisplayServer({ host: "127.0.0.1", port: 0, worker: WORKER, wireAssets: { htmlPath: join(repo, "reconstruction/test/map", page),
    moduleDirectory: join(repo, "reconstruction/dist/screen/src/display/screen"), mapDirectory: join(repo, "reconstruction/assets/gis/shapes") } });
}

// 実 paint の証拠は Chrome の描画 trace（新築の spec §8.8.3「DOM 更新完了や rAF callback だけを実 paint の証拠にしない」）。
// ページが置いた mark の後に始まった最初の commit（DOM を替えた task の後）の、その後の最初の DrawFrame を、替えた物が描かれた時刻とする
async function trace(chrome, run) {
  const events = [];
  let complete = () => {};
  const finished = new Promise((done) => { complete = done; });
  const stop = chrome.listen((message) => {
    if (message.method === "Tracing.dataCollected") events.push(...message.params.value);
    if (message.method === "Tracing.tracingComplete") complete();
  });
  await chrome.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline", "blink.user_timing", "disabled-by-default-devtools.timeline.frame"] }, transferMode: "ReportEvents" });
  try { await run(); } finally { await chrome.send("Tracing.end"); await finished; stop(); }
  const marks = new Map(events.filter((event) => event.cat === "blink.user_timing" && event.name.startsWith("m0-")).map((event) => [event.name, event.ts]));
  const draws = events.filter((event) => event.name === "DrawFrame").map((event) => event.ts).sort((a, b) => a - b);
  const commits = events.filter((event) => event.name === "Commit" && event.ph === "b").map((event) => event.ts).sort((a, b) => a - b);
  // start の mark から、change の mark の後の最初の commit の後の DrawFrame まで（ms）。見つからなければ null
  const painted = (start, change = start) => {
    const from = marks.get(start), at = marks.get(change), commit = at == null ? undefined : commits.find((ts) => ts > at), draw = commit == null ? undefined : draws.find((ts) => ts > commit);
    return from == null || draw == null ? null : (draw - from) / 1000;
  };
  const between = (start, end) => { const from = marks.get(start), to = marks.get(end); return from == null || to == null ? [] : draws.filter((ts) => ts > from && ts <= to); };
  return { painted, between };
}

async function measure(chrome, url, { shot, emulate = true }) {
  await chrome.open(url, emulate);
  if (!(await chrome.until("window.__measureReady === true", 20000))) throw new Error("measure page did not load");
  let values = null;
  const at = (type, x, y) => chrome.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const traced = await trace(chrome, async () => {
    values = await chrome.evaluate("window.__measure()");
    // drag: 画面の中央から 30 回動かす（1 回 16ms 空ける）
    await at("mousePressed", 960, 540);
    for (let i = 1; i <= 30; i++) { await at("mouseMoved", 960 + i * 8, 540 + i * 4); await sleep(16); }
    await at("mouseReleased", 1200, 660);
    await sleep(100);
  });
  const frames = traced.between("m0-drag-start", "m0-drag-end");
  const dragIntervals = frames.slice(1).map((ts, i) => (ts - frames[i]) / 1000);
  const timed = (lod) => ({ ...values[lod], firstPaintMs: traced.painted(`m0-${lod}-draw`), repaintMs: traced.painted(`m0-${lod}-repaint`) });
  const screen = await chrome.evaluate("({ userAgent: navigator.userAgent, innerWidth, innerHeight, devicePixelRatio })");
  const version = await chrome.send("Browser.getVersion");
  const png = await chrome.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(shot, Buffer.from(png.data, "base64"));
  return { ...values, overview: timed("overview"), zoom: timed("zoom"), switchMs: traced.painted("m0-switch", "m0-switch-change"), dragIntervals, chromium: version.product, ...screen, screenshot: shot,
    // 数え方の限界（合否は付けず、Pi の段 1 で値と一緒に写す）
    limits: ["mark の後の最初の DrawFrame は、その frame が測る変更のほかの描画（同じページのほかの要素の変化など）のためのものでも数える",
      "drag の間隔は m0-drag-start と m0-drag-end の間の DrawFrame どうしの差だけで、押した時刻から最初の DrawFrame まで・最後の DrawFrame から離した時刻までの端の時間は数えない"] };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const shotIndex = process.argv.indexOf("--shot");
  // --shot が無ければ一時の dir に書く（repo に png を残さない）
  const shot = shotIndex > 0 ? process.argv[shotIndex + 1] : join(tmpdir(), `map-measure-${Date.now()}.png`);
  const server = await servePage("measure.html");
  const chrome = await openChrome({ headless: process.env.FLEQ_HEADLESS !== "0" });
  try {
    console.log(JSON.stringify(await measure(chrome, `http://127.0.0.1:${server.port}/display`, { shot, emulate: !process.argv.includes("--real") }), null, 2));
  } finally {
    await chrome.close();
    await server.close().catch(() => {});
  }
}

export { measure, servePage };
