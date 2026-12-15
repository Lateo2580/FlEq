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

async function measure(chrome, url, { shot, emulate = true }) {
  await chrome.open(url, emulate);
  if (!(await chrome.until("window.__measureReady === true", 20000))) throw new Error("measure page did not load");
  const values = await chrome.evaluate("window.__measure()");
  // drag: 画面の中央から 30 回動かす（1 回 16ms 空ける）
  const at = (type, x, y) => chrome.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  await at("mousePressed", 960, 540);
  for (let i = 1; i <= 30; i++) { await at("mouseMoved", 960 + i * 8, 540 + i * 4); await sleep(16); }
  await at("mouseReleased", 1200, 660);
  const dragIntervals = await chrome.evaluate("window.__dragLog");
  const screen = await chrome.evaluate("({ userAgent: navigator.userAgent, innerWidth, innerHeight, devicePixelRatio })");
  const version = await chrome.send("Browser.getVersion");
  const png = await chrome.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(shot, Buffer.from(png.data, "base64"));
  return { ...values, dragIntervals, chromium: version.product, ...screen, screenshot: shot };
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
