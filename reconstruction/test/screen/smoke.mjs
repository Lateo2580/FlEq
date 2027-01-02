// P4-DS-T10 実 Chrome の smoke（P4-DS-AC03・AC04・AC06・AC09・AC11・AC12・AC13。終わりに P4-SR-T03・T04）。node reconstruction/test/screen/smoke.mjs
// 統合担当が開発機で走らせる（子の sandbox は listen できない）。先に tsc の 4 本（reconstruction/dist と dist/screen を作る）が要る。
// S0 は登録が 0 本でカードが出ないので、dist/screen の module を一時の dir へ写し、試験用のカードの登録（cards.js）と、
// 押した点・ページの番号・描き直しの入口を読む 3 行だけを差し替える（製品の module は変えない）。
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

import { startDisplayServer } from "../../dist/src/http-sse/http-sse.js";

const repo = join(import.meta.dirname, "../../..");
const CHROME = process.env.FLEQ_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// 本物の書体（BIZ UDPGothic の BIZUDPGothic-Regular.ttf・Bold.ttf）の dir。書体の file は repo に入れない（P4-DS-D-FONT=A、S0 の表 §7.3）
const FONT_DIR = process.env.FLEQ_SMOKE_FONT_DIR ?? null;
const work = mkdtempSync(join(tmpdir(), "fleq-s0-smoke-"));
const results = [];
const check = (id, ok, detail) => { results.push({ id, status: ok ? "Pass" : "Fail", detail }); };
// 出力の先頭に、どの書体で描いたかを置く（字の幅の場面は本物の書体でないと確かめにならない）
results.push({ id: "書体", status: "Record", detail: FONT_DIR == null ? "代わりの書体（FLEQ_SMOKE_FONT_DIR が無い。字の幅の場面と固定の字の表は確かめにならない）" : `BIZ UDPGothic（${FONT_DIR} の file を FontFace で入れた）` });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ---- 試験用の module の dir（dist/screen の写し。差し替えは cards.js と main.js の 3 行）----
const modules = join(work, "modules");
cpSync(join(repo, "reconstruction/dist/screen/src/display/screen"), modules, { recursive: true });
writeFileSync(join(modules, "cards.js"), `import { eewCards } from "./eew-cards.js"; import { quakeCards } from "./quake-cards.js"; import { tsunamiCards } from "./tsunami-cards.js";
const row = (height, text, token) => ({ id: null, height, token: null, texts: [{ kind: "text", text, token }], continuation: [] });
const head = (text) => ({ id: null, height: 90, token: null, texts: [{ kind: "text", text, token: "ink" }], continuation: [] });
const text = (value) => ({ kind: "text", text: value, token: "ink" });
// T04（P4-ST-AC03）: 束（表にある token と無い token）、カードの token（表にある物と無い物）、鍵の衝突の行。字は snapshot の smokeT04 から取る
const t04 = ({ groups, collide }) => [
  { id: "g1", column: "right", place: 0, take: 0, slot: null, mayHide: false, opened: null, token: "ink", inner: null, report: null, cancelHeight: null,
    forms: [{ head: [head("束")], body: [
      { id: "b1", height: 100, token: null, texts: [{ kind: "group", token: "ink", texts: groups.slice(0, 2).map(text) }, { kind: "group", token: "bogus-group", texts: groups.slice(2, 4).map(text) }], continuation: [] },
      // 鍵の衝突は token が全部 null のときに起きた形なので、この行の字は token を持たない
      { id: "b2", height: 100, token: null, texts: collide.map((value) => ({ kind: "text", text: value, token: null })), continuation: [] },
    ], maxPages: null, minBodyRows: 1 }] },
  { id: "g2", column: "right", place: 1, take: 1, slot: null, mayHide: false, opened: null, token: "bogus-card", inner: null, report: null, cancelHeight: null,
    forms: [{ head: [head("札")], body: [], maxPages: null, minBodyRows: 0 }] },
];
const slots = (snapshot) => Array.from({ length: snapshot.smokeSlots ?? 0 }, (_, i) => ({ id: "e" + i, column: "right", place: 0, take: 0, slot: i, mayHide: false, opened: null, token: null, inner: null, report: null, cancelHeight: null,
  forms: [{ head: [head("緊急 " + i)], body: [], maxPages: null, minBodyRows: 0 }] }));
// 本文の字と slot のカードの数は snapshot の欄から取る（同じ構造・同じ件数で字だけを替える、AC09 (2)）
const besideCard = (height, coveredName) => ({ id: "beside", column: "left", place: 0, take: 0, slot: null, mayHide: false, opened: null, token: null, inner: null, report: null, cancelHeight: null, coveredName, forms: [{ head: [{ ...head("ほかのカード"), height }], body: [], maxPages: null, minBodyRows: 0 }] }); const quake = (snapshot) => [...quakeCards(snapshot, snapshot.smokeQuake.now), ...(snapshot.smokeQuake.beside === 0 ? [] : [() => besideCard(snapshot.smokeQuake.beside, snapshot.smokeQuake.name)]), ...slots(snapshot).map((card) => () => card)]; /* P4-QCD-T04: 製品の地震 24時間のカード。smokeQuake は画面の時計と、左の列で先に高さを取る箱の高さ（0 なら置かない）と、その箱の覆われた時の名前（省ける、P4-CVN-T02） */ /* P4-TCD-T05: 製品の津波・地震・緊急地震速報のカード */ const source = (snapshot, nowMs, stations) => snapshot.smokeTsunami === true ? [...(snapshot.smokeAbove == null ? [] : [() => besideCard(snapshot.smokeAbove)]), ...quakeCards(snapshot, nowMs, stations), ...eewCards(snapshot, nowMs)] : snapshot.smokeQuake != null ? quake(snapshot) : snapshot.smokeEew === true ? [...eewCards(snapshot, 0), ...(snapshot.smokeUnder === true ? [() => ({ id: "under", column: "right", place: 0, take: 0, slot: null, mayHide: false, opened: null, token: null, inner: null, report: null, cancelHeight: null, forms: [{ head: [head("下のカード")], body: [], maxPages: null, minBodyRows: 0 }] })] : [])] /* P4-EEW2-AC08: 製品の緊急地震速報の source に current.eew.wire の手製の wire */ : (snapshot.smokeT04 != null ? t04(snapshot.smokeT04) : [
  { id: "t1", column: "right", place: 0, take: 0, slot: null, mayHide: false, opened: null, token: null, inner: null, report: null, cancelHeight: null,
    forms: [{ head: [head("見出し")], body: (snapshot.smokeTexts ?? []).map((text, i) => row(100, text, i % 2 === 0 ? "ink" : "bogus-token")), maxPages: null, minBodyRows: 1 }] },
  ...slots(snapshot),
]).map((card) => () => card);
// P4-SCF-T05: smokeFault の公開だけ、カードを作る時に例外を投げる別の登録
const fault = (snapshot) => snapshot.smokeFault === true ? [() => { throw new Error("smoke fault"); }] : [];
const CARD_SOURCES = [{ source, max: 10, title: "緊急地震速報" }, { source: fault, max: 1, title: "試験の情報" }];
import { warningCards } from "./warning-cards.js"; CARD_SOURCES.push({ source: (snapshot, nowMs) => (snapshot.smokeWarning === true ? warningCards(snapshot, nowMs) : []), max: 12, title: "気象警報" }); /* 設定した地域のカードは、津波のカードの高さを先に引くので、製品と同じく津波より前の登録にする（P4-HAC-AC04） */ import { homeCards } from "./home-card.js"; CARD_SOURCES.push({ source: (snapshot, nowMs, stations, room) => (snapshot.smokeHome === true ? homeCards(snapshot, nowMs, stations, room) : []), max: 2, title: "設定した地域" }); import { riverCards } from "./river-cards.js"; CARD_SOURCES.push({ source: (snapshot, nowMs) => (snapshot.smokeRiver === true ? riverCards(snapshot, nowMs) : []), max: 13, title: "洪水" }); /* P4-RVC-T06 */ import { rainCards } from "./rain-cards.js"; CARD_SOURCES.push({ source: (snapshot, nowMs) => (snapshot.smokeRain === true ? rainCards(snapshot, nowMs) : []), max: 4, title: "記録的短時間大雨" }); /* P4-HRC-T04 */ import { volcanoCards } from "./volcano-cards.js"; CARD_SOURCES.push({ source: (snapshot, nowMs) => (snapshot.smokeVolcano === true ? volcanoCards(snapshot, nowMs) : []), max: 7, title: "噴火警報" }); // P4-VCC-T05
// 津波のカードの上限は、先に集めたカードから決まる（P4-CHT-AC02）。製品と同じく、地震と緊急地震速報より後の登録にする
CARD_SOURCES.push({ source: (snapshot, nowMs, stations, room) => (snapshot.smokeTsunami === true ? tsunamiCards(snapshot, nowMs, stations, room) : []), max: 2, title: "津波情報" }); export { CARD_SOURCES };
`);
const mainPath = join(modules, "main.js");
let main = readFileSync(mainPath, "utf8");
const patch = (pattern, replacement) => {
  if (!pattern.test(main)) throw new Error(`main.js に ${pattern} が無い（smoke の差し替え）`);
  main = main.replace(pattern, replacement);
};
patch(/reduceShell\(shell, \{ kind: "press", frame, x: event\.clientX \/ scale \/ k, y: event\.clientY \/ scale \/ k, name: [^;]*\}\)(?=;)/, (call) => `(window.__press = { x: event.clientX / scale / k, y: event.clientY / scale / k }, ${call})`);
patch(/let pages = \{ left: null, right: null, eew: null, tsunami: null \};/, (line) => `${line} window.__page = { set right(page) { pages = { ...pages, right: { page, seconds: 0 } }; } };`); patch(/const turned = turnPages\(frame\);/, "const turned = window.__paging === true && turnPages(frame);"); // P4-SCN-T03 のほかの場面では、時間でページを進めない
patch(/const MARK_KEEP = 64;/, "const MARK_KEEP = 2;"); // 追い出しを少ない版で起こす
patch(/\nboot\(\);/, "\nwindow.__requestFrame = requestFrame;\nboot();"); patch(/listen\(source, "snapshot", \(event\) => \{/, (head) => `${head} window.__snaps = (window.__snaps ?? 0) + 1;`); // P4-EFR-T05: listener に入った数（早い return の前）
// P4-SR-T03: 描いた状態の行の字の記録
patch(/drawStatus\(next\.status\);/, (call) => `(window.__statuses ??= []).push(next.status.map((row) => row.texts.map((part) => part.text).join(""))); ${call}`);
// P4-DS4-T03 の計器（写しの module だけ、製品は変えない）: render() の入口の数と、計算・描画の関数の入口の数
patch(/function render\(first = \[\]\) \{/, "function render(first = []) { window.__renders = (window.__renders ?? 0) + 1;");
const tally = (name) => (head) => `${head} window.__calls = window.__calls ?? {}; window.__calls.${name} = (window.__calls.${name} ?? 0) + 1;`;
for (const name of ["clipMiddle", "drawCards", "drawStatus"]) patch(new RegExp(`function ${name}\\([^)]*\\) \\{`), tally(name));
for (const [file, names] of [["frame.js", ["screenFrame", "shellSync"]], ["layout.js", ["reduceShell"]], ["eew-map.js", ["eewMap"]]]) {
  let source = readFileSync(join(modules, file), "utf8");
  for (const name of names) {
    const pattern = new RegExp(`function ${name}\\([^)]*\\) \\{`);
    if (!pattern.test(source)) throw new Error(`${file} に ${pattern} が無い（smoke の差し替え）`);
    source = source.replace(pattern, tally(name));
  }
  writeFileSync(join(modules, file), source);
}
writeFileSync(mainPath, main);

// ---- snapshot（外形だけの v3。client が確かめるのは外形で、カードは試験用の登録が smokeTexts・smokeSlots から作る）----
const UNITS = { eew: "U-E", tsunami: "U-T", earthquake: "U-Q", weatherCurrent: "U-W", weatherTimeseries: "U-F", nankai: "U-N",
  volcano: "U-V", landslide: "U-L", flood: "U-R", briefing: "U-B", localBulletins: "U-M", typhoon: "U-Y" };
const snapshot = (sequence, texts, slots = 0, streamId = "smoke") => ({ schemaVersion: "p4-display-wire-v3", streamId, sequence, semanticRevision: `s${sequence}`,
  current: Object.fromEntries(Object.entries(UNITS).map(([key, unit]) => [key, { unit, contentRevision: `r${sequence}`, ...(key === "eew" ? { wire: { cards: [], composites: [], omitted: 0 } } : {}) }])), notices: [], smokeTexts: texts, smokeSlots: slots });
const plain = (tag = "") => Array.from({ length: 30 }, (_, i) => `行${tag} ${i + 1}`);
const WORKER = { state: "healthy", lastProgressAtMonotonicMs: null, lastResponseAtMonotonicMs: null };
const serve = (port) => startDisplayServer({ host: "127.0.0.1", port, worker: WORKER, detail, settings: desk,
  wireAssets: { htmlPath: join(repo, "reconstruction/src/display/screen/index.html"), moduleDirectory: modules, mapDirectory: join(repo, "reconstruction/assets/gis/shapes") } });

// ---- Chrome（CDP）。途中で throw しても必ず kill し、exit を待ってから一時 dir を消す ----
const profile = join(work, "profile");
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(CHROME, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
  "--headless=new", "--force-color-profile=srgb", "--disable-background-timer-throttling", "about:blank"], { stdio: "ignore" });
const exited = new Promise((done) => chrome.once("exit", done));
let socket = null, server = null;

async function run() {
  for (let i = 0; i < 100 && socket == null; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = targets.find((target) => target.type === "page");
      if (page != null) socket = new WebSocket(page.webSocketDebuggerUrl);
    } catch { /* 起動待ち */ }
    if (socket == null) await sleep(100);
  }
  if (socket == null) throw new Error("chrome did not start");
  await new Promise((done) => socket.once("open", done));
  let nextId = 0;
  const waiting = new Map();
  socket.on("message", (raw) => { const message = JSON.parse(raw.toString()); waiting.get(message.id)?.(message); });
  const send = (method, params = {}) => new Promise((done, fail) => {
    const id = ++nextId;
    waiting.set(id, (message) => { waiting.delete(id); if (message.error != null) fail(new Error(message.error.message)); else done(message.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
  // smoke 自身が layout を読む式は、画面の側の呼びの数に入れない
  const probe = (expression) => evaluate(`(() => { window.__quiet = true; try { return (${expression}); } finally { window.__quiet = false; } })()`);
  const until = async (expression, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await evaluate(expression)) return true; await sleep(50); } return false; };
  const click = async (x, y) => {
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };

  // listener・timer・EventSource の生きている数と、layout を読む API の呼びの数を数える包み（document の開始前に入れる）
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const live = new Map(), timers = new Set(), frames = new Set(), sources = new Set(); let layoutCalls = 0;
    const key = (target, type, handler) => { if (!live.has(target)) live.set(target, new Map()); const map = live.get(target); if (!map.has(type)) map.set(type, new Set()); map.get(type).add(handler); };
    const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (type, handler, ...rest) { key(this, type, handler); return add.call(this, type, handler, ...rest); };
    EventTarget.prototype.removeEventListener = function (type, handler, ...rest) { live.get(this)?.get(type)?.delete(handler); return remove.call(this, type, handler, ...rest); };
    const st = window.setTimeout, ct = window.clearTimeout;
    // P4-DS4-T03: 最後に張った timer の待ちと、それを今すぐ実行する関数（元の clearTimeout で外し、timers から消して callback を呼ぶ）
    window.setTimeout = (fn, ms, ...a) => { const id = st(() => { timers.delete(id); fn(...a); }, ms); timers.add(id);
      window.__lastTimeout = { ms, run: () => { if (!timers.has(id)) return; ct(id); timers.delete(id); fn(...a); } }; return id; };
    // 生きていない（発火済みか外し済みの）id を外す呼びを数える（P4-DS4-AC03 (1)）
    window.__staleClears = 0;
    window.clearTimeout = (id) => { if (!timers.has(id)) window.__staleClears++; timers.delete(id); ct(id); };
    // window.__now が数ならその値を返す（P4-DS4-T03 の固定の時刻）
    const realNow = Date.now; Date.now = () => (typeof window.__now === "number" ? window.__now : realNow.call(Date));
    const raf = window.requestAnimationFrame, caf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (fn) => { const id = raf((t) => { frames.delete(id); fn(t); }); frames.add(id); return id; };
    window.cancelAnimationFrame = (id) => { window.__held = window.__held?.filter((held) => held.id !== id); frames.delete(id); caf(id); }; // __held は hold が溜めた予約
    const ES = window.EventSource;
    // P4-SR-T03: 届いた heartbeat の数。画面が heartbeat を聞かない版でも数えるように、接続の側で数える（元の add で張り、listeners の数に入れない）
    window.EventSource = class extends ES { constructor(...a) { super(...a); sources.add(this); window.__link = this; window.__opened++; add.call(this, "heartbeat", () => { window.__beats++; }); } close() { sources.delete(this); super.close(); } };
    // P4-SR-T03: 張った接続の数、ブラウザが閉じた接続があるか、画面の単調な時計に足す ms
    window.__opened = 0; window.__beats = 0; window.__closed = () => [...sources].some((source) => source.readyState === ES.CLOSED);
    window.__skew = 0; const monotonic = performance.now; performance.now = () => window.__still ?? monotonic.call(performance) + window.__skew; (${watchAsks})();
    const count = () => { if (!window.__quiet) layoutCalls++; };
    for (const name of ["getBoundingClientRect", "getClientRects"]) { const original = Element.prototype[name]; Element.prototype[name] = function (...a) { count(); return original.apply(this, a); }; }
    for (const name of ["offsetTop", "offsetLeft", "offsetWidth", "offsetHeight", "offsetParent", "clientTop", "clientLeft", "clientWidth", "clientHeight", "scrollTop", "scrollLeft", "scrollWidth", "scrollHeight"]) {
      for (const proto of [HTMLElement.prototype, Element.prototype]) {
        const descriptor = Object.getOwnPropertyDescriptor(proto, name);
        if (descriptor?.get != null) { Object.defineProperty(proto, name, { ...descriptor, get() { count(); return descriptor.get.call(this); } }); break; }
      }
    }
    const computed = window.getComputedStyle;
    window.getComputedStyle = (...a) => { count(); return computed.apply(window, a); };
    window.__count = () => ({ listeners: [...live.values()].reduce((n, m) => n + [...m.values()].reduce((k, s) => k + s.size, 0), 0), timers: timers.size, frames: frames.size, sources: sources.size, layoutCalls });
    window.__resetLayout = () => { layoutCalls = 0; };
  })();` });

  server = await serve(0);
  const serverPort = server.port;
  await send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/display` });
  await until(`document.getElementById("clock-time")?.textContent !== undefined`);
  // 本物の書体を描く前に入れる（page を開くのはこの 1 回だけ）。入ったかは、無い書体の名前で量った幅と違うかで見る（document.fonts.check は無い書体でも true）
  if (FONT_DIR != null) {
    const b64 = (name) => readFileSync(join(FONT_DIR, `BIZUDPGothic-${name}.ttf`)).toString("base64");
    const real = await evaluate(`(async () => { for (const [weight, data] of [["400", "${b64("Regular")}"], ["700", "${b64("Bold")}"]]) {
      const face = new FontFace("BIZ UDPGothic", Uint8Array.from(atob(data), (x) => x.charCodeAt(0)), { weight }); await face.load(); document.fonts.add(face); }
      const ctx = document.createElement("canvas").getContext("2d"), width = (family) => { ctx.font = "100px " + family; return ctx.measureText("緊急地震速報（警報）を取り消します。").width; };
      return width("'BIZ UDPGothic'") !== width("'NoSuchFont123'"); })()`);
    check("書体 BIZ UDPGothic が page に入った", real === true, "FontFace");
  }

  // (e) 名前つきの snapshot の 1 通が画面に出る。2 ページ以上の列でページの表示の字、時計の位置が tokens.ts の値、カードの面の色はカード自身で
  server.publishWire(snapshot(1, plain()), true);
  check("T10-e1 snapshot が画面に出る", await until(`document.querySelectorAll(".card").length === 1`), "名前つき event: snapshot");
  check("T10-e2 ページの表示は字だけ（点は無い、P4-SC2-AC03 (5)）", await evaluate(`/^1\\/\\d+$/.test(document.querySelector(".mark.last span")?.textContent ?? "") && document.querySelectorAll(".mark.last .dot").length === 0`), "mark");
  check("T10-e3 時計の位置", await probe(`(() => { const c = document.getElementById("clock"); return c.style.left === "40px" && c.style.top === "960px"; })()`), "clock (40,960)");
  check("T10-e3 カードの面の色（カード自身）", await probe(`getComputedStyle(document.querySelector(".card")).backgroundColor === "rgb(20, 23, 35)"`), "surface #141723");
  check("T10-e4 token の class は表にあるものだけ", await evaluate(`document.querySelectorAll(".card .t-ink").length > 0 && !document.querySelector(".card [class*=bogus]")`), "TOKEN_CLASS");

  // (a) 字の差し替え: 同じ構造・同じ件数のまま字だけを HTML や改行を含む値にし、4 種とも字面を照らす
  const before = await evaluate(`document.querySelectorAll(".card *").length`);
  const hostile = Array.from({ length: 30 }, (_, i) => [`<img src=x onerror="window.__x=1">`, `<script>window.__x=2</script>`, `&lt;b&gt;`, `改\n行`][i % 4]);
  server.publishWire(snapshot(2, hostile), true);
  await until(`document.querySelector(".card .row:nth-child(2) span")?.textContent === ${JSON.stringify(hostile[0])}`);
  check("T10-a 要素の数が変わらない", (await evaluate(`document.querySelectorAll(".card *").length`)) === before, "count");
  check("T10-a 実行される要素が 0", await evaluate(`typeof window.__x === "undefined" && document.querySelectorAll(".card img, .card script").length === 0`), "no exec");
  for (let i = 0; i < 4; i++) check(`T10-a 字面が一致（${i + 1}/4）`, await evaluate(`document.querySelector(".card .row:nth-child(${i + 2}) span").textContent === ${JSON.stringify(hostile[i])}`), "textContent");

  // (b)(c) 再接続とページの切替を繰り返した後の数が最初と同じ。更新と時計で layout を読む API の呼びが 0
  const baseline = await evaluate(`window.__count()`);
  await evaluate(`window.__resetLayout()`);
  for (let round = 0; round < 5; round++) {
    await server.close();
    server = await serve(serverPort);
    // 3 回目（round 2）は新しい streamId で sequence 1（host の起動し直しと同じ形）。以降はその stream で続ける
    const fresh = round === 2;
    server.publishWire(snapshot(fresh ? 1 : 10 + round, plain(`#${round}`), 0, round >= 2 ? "smoke2" : "smoke"), true);
    // EventSource の自動の再接続（既定の待ちは約 3 秒）の後、この回に固有の版が画面に届く
    check(`T10-b 再接続 ${round + 1} 回目の版が画面に届く`, await until(`document.querySelector(".card .row:nth-child(2) span")?.textContent === "行#${round} 1"`, 15000), fresh ? "新しい stream・sequence 1" : `版 ${10 + round}`);
  }
  for (let i = 0; i < 20; i++) {
    const to = i % 3;
    await evaluate(`window.__page.right = ${to}; window.__requestFrame()`);
    if (!(await until(`document.querySelector(".mark.last span")?.textContent?.startsWith("${to + 1}/")`, 3000))) check(`T10-b ページ ${to + 1} へ切り替わる`, false, `i=${i}`);
  }
  await evaluate(`window.__page.right = 0; window.__requestFrame()`);
  await sleep(200);
  const after = await evaluate(`window.__count()`);
  check("T10-b 再接続 5 回とページの切替 20 回の後の数が同じ", ["listeners", "timers", "sources"].every((name) => after[name] === baseline[name]), JSON.stringify({ baseline, after }));
  // P4-DS4-T03: 時計の字の読み（時分は #clock-time の子のうち #clock-sec を除いた子の字）と、数えの決まり
  // （予約された rAF が残っていない時に、字と render() の入口の数を同じ evaluate で取る。2 秒まで待つ）
  const clockRead = `(() => { const t = document.getElementById("clock-time"), s = document.getElementById("clock-sec");
    return { date: document.getElementById("clock-date").textContent, time: [...t.childNodes].filter((n) => n !== s).map((n) => n.textContent).join(""),
      sec: t.contains(s) ? s.textContent : "", renders: window.__renders ?? 0, timers: window.__count().timers }; })()`;
  const settle = async (extra = "true") => {
    for (const end = Date.now() + 2000; ;) {
      const got = await evaluate(`window.__count().frames === 0 && (${extra}) ? ${clockRead} : null`);
      if (got != null || Date.now() >= end) return got;
      await sleep(50);
    }
  };
  // 時計の年月日（withDate が偽なら見ない）・時分が実時間の字と一致し、秒が 2 桁
  const realClock = (withDate) => `(() => { const c = ${clockRead}, j = new Date(Date.now() + 32400000), p = (v, w = 2) => String(v).padStart(w, "0");
    return (!${withDate} || c.date === p(j.getUTCFullYear(), 4) + "/" + p(j.getUTCMonth() + 1) + "/" + p(j.getUTCDate())) && c.time === p(j.getUTCHours()) + ":" + p(j.getUTCMinutes()) && /^\\d{2}$/.test(c.sec); })()`;
  // __now を置いて（null なら消して）最後に張った timer を今すぐ実行し、張り直した待ちと実行した直後（rAF の前）の字を返す
  const fire = (ms) => evaluate(`(() => { ${ms == null ? "delete window.__now" : `window.__now = ${ms}`}; window.__lastTimeout.run(); return { wait: window.__lastTimeout.ms, now: ${clockRead} }; })()`);
  const JST = (y, mo, d, h, mi, s, ms) => Date.UTC(y, mo - 1, d, h, mi, s, ms) - 32_400_000;
  const BOX = `((n) => n.nodeType === 1 && n.tagName === "SPAN" && n.className === "fx-d" && n.childNodes.length === 1 && n.firstChild.nodeType === 3 && /^\\d$/.test(n.firstChild.data))`;
  // #clock-time の子は箱 2 つ・「:」・箱 2 つ・#clock-sec（中に箱 2 つ）、#clock-date の子は箱 4 つ・「/」・箱 2 つ・「/」・箱 2 つ（P4-DS4-AC02 (1)）
  const TIME_SHAPE = `(() => { const k = [...document.getElementById("clock-time").childNodes], s = document.getElementById("clock-sec");
    return k.length === 6 && [0, 1, 3, 4].every((i) => ${BOX}(k[i])) && k[2].nodeType === 3 && k[2].data === ":" && k[5] === s && s.className === "fx-clock-sec" && s.childNodes.length === 2 && [...s.childNodes].every(${BOX}); })()`;
  const DATE_SHAPE = `(() => { const k = [...document.getElementById("clock-date").childNodes];
    return k.length === 10 && [0, 1, 2, 3, 5, 6, 8, 9].every((i) => ${BOX}(k[i])) && [4, 7].every((i) => k[i].nodeType === 3 && k[i].data === "/"); })()`;

  // P4-DS4-T03 (ii) 実時間: 分の境目にかからない 3.5 秒のあいだ、秒は替わり、時分と render() の入口の数は替わらない
  const inMinute = await until(`Date.now() % 60000 >= 1000 && Date.now() % 60000 < 50000`, 15000);
  const liveStart = await settle();
  const seen = [];
  for (let i = 0; i < 35; i++) { seen.push(await evaluate(clockRead)); await sleep(100); }
  const liveEnd = await settle();
  const secs = new Set(seen.map((c) => c.sec)), mins = new Set(seen.map((c) => c.time));
  check("P4-DS4-T03 (ii) 実時間で秒が替わり、時分と描き直しの数は替わらない", inMinute && liveStart != null && liveEnd != null && secs.size >= 3 && mins.size === 1 && liveEnd.renders - liveStart.renders === 0 && liveEnd.timers === 1,
    JSON.stringify({ inMinute, secs: [...secs], mins: [...mins], liveStart, liveEnd }));

  // P4-DS4-T03 (iii) 固定の時刻（JST）。各段は __now を置いて最後の timer を今すぐ実行し、数えの決まりで段の終わり（次の段の始め）を取る
  const begin = await settle();
  const a = await fire(JST(2026, 12, 5, 6, 58, 29, 780));
  const aEnd = await settle();
  const shapes = await evaluate(`${DATE_SHAPE} && ${TIME_SHAPE}`);
  check("P4-DS4-T03 (a) 固定の時刻の字、張り直しの待ち 240ms、数字の箱と「/」「:」の形", aEnd != null && aEnd.date === "2026/12/05" && aEnd.time === "06:58" && aEnd.sec === "29" && a.wait === 240 && aEnd.timers === 1 && shapes,
    JSON.stringify({ begin, a, aEnd, shapes }));
  const steps = [];
  let last = aEnd;
  // 段の終わりを取り、前の段の終わりからの render() の入口の数の増分を記録する
  const step = async (name, ms) => { const fired = await fire(ms); const end = await settle(); steps.push({ name, fired, end, renders: end == null || last == null ? null : end.renders - last.renders }); last = end; };
  // (b) callback を 3 秒あまり遅らせた形: 秒の箱の text node だけが書かれ、計算と描画の関数を呼ばない
  await evaluate(`(() => { window.__mutations = []; window.__observer = new MutationObserver((list) => { window.__mutations.push(...list); });
    window.__observer.observe(document.getElementById("screen"), { subtree: true, childList: true, attributes: true, characterData: true }); window.__callsAt = { ...(window.__calls ?? {}) }; return true; })()`);
  await step("b", JST(2026, 12, 5, 6, 58, 33, 50));
  const observed = await evaluate(`(() => { window.__mutations.push(...window.__observer.takeRecords()); window.__observer.disconnect();
    const inSec = (m) => m.type === "characterData" && m.target.parentNode?.className === "fx-d" && m.target.parentNode.parentNode?.id === "clock-sec";
    const names = ["screenFrame", "shellSync", "reduceShell", "clipMiddle", "drawCards", "drawStatus"];
    return { all: window.__mutations.length, sec: window.__mutations.filter(inSec).length, calls: names.map((n) => (window.__calls?.[n] ?? 0) - (window.__callsAt[n] ?? 0)) }; })()`);
  await step("c", JST(2026, 12, 5, 7, 58, 33, 50));
  await step("d", JST(2026, 12, 6, 7, 58, 40, 0));
  await step("e-1", JST(2026, 12, 6, 23, 59, 59, 900));
  await step("e-2", JST(2026, 12, 7, 0, 0, 0, 20));
  // (e2) 数字の「1」が入れ替わる段。tick は evaluate で実行し、矩形の読みだけを probe に分ける
  const rects = [];
  for (const [name, ms] of [["e2-1", JST(2026, 9, 30, 23, 59, 59, 900)], ["e2-2", JST(2026, 10, 1, 0, 0, 0, 20)], ["e2-3", JST(2026, 10, 1, 0, 1, 0, 20)]]) {
    await step(name, ms);
    rects.push(await probe(`(() => { const t = document.getElementById("clock-time"); return { width: document.getElementById("clock-date").getBoundingClientRect().width, left: t.querySelector(".fx-d").getBoundingClientRect().left, clock: ${clockRead} }; })()`));
  }
  // (e3) 「時刻不明」（年 10000）から戻る段
  await step("e3-1", 253_402_268_400_000);
  const unknownDom = await evaluate(`document.getElementById("clock-date").childNodes.length === 0 && (() => { const k = document.getElementById("clock-time").childNodes; return k.length === 1 && k[0].nodeType === 3 && k[0].data === "時刻不明"; })()`);
  await step("e3-2", JST(2026, 12, 7, 0, 0, 30, 20));
  // (e4) 1970 年より前
  await step("e4", -1500);
  // (f) 実時間へ戻す（分の境目の描き直しと重なりうるので増分は見ない）
  const back = await fire(null);
  const fEnd = await settle(realClock(true));
  const byName = Object.fromEntries(steps.map((item) => [item.name, item]));
  const shown = (item, date, time, sec) => item?.end != null && item.end.date === date && item.end.time === time && item.end.sec === sec;
  const now = (item, date, time, sec) => item?.fired.now.date === date && item.fired.now.time === time && item.fired.now.sec === sec;
  const fixedOk = steps.every((item) => item.end?.timers === 1) && fEnd != null
    && shown(byName.b, "2026/12/05", "06:58", "33") && byName.b.renders === 0 && observed.all === 2 && observed.sec === 2 && observed.calls.every((n) => n === 0)
    && byName.c.end?.time === "07:58" && byName.c.renders === 1 && byName.d.end?.date === "2026/12/06" && byName.d.renders === 1
    && now(byName["e-2"], "2026/12/07", "00:00", "00")
    && ["e2-1", "e2-2", "e2-3"].every((name) => byName[name].renders === 1)
    && [["2026/09/30", "23:59", "59"], ["2026/10/01", "00:00", "00"], ["2026/10/01", "00:01", "00"]].every(([date, time, sec], i) => rects[i].clock.date === date && rects[i].clock.time === time && rects[i].clock.sec === sec)
    && Math.max(...rects.map((r) => r.width)) - Math.min(...rects.map((r) => r.width)) < 0.5 && Math.max(...rects.map((r) => r.left)) - Math.min(...rects.map((r) => r.left)) < 0.5
    && unknownDom && byName["e3-1"].renders === 1 && now(byName["e3-2"], "2026/12/07", "00:00", "30") && byName["e3-2"].renders === 1
    && byName.e4.fired.wait === 520;
  check("P4-DS4-T03 (b)〜(f) 固定の時刻の tick: 同じ分は秒の箱だけ、年月日か時分が変われば 1 回描き直す", fixedOk, JSON.stringify({ steps, observed, rects, unknownDom, back, fEnd }));

  // (c) 分の変わり目を 1 回起こして、時分の字が変わり、全体を 1 回描き直すこと（P4-DS4-T03 (iv)。秒は毎秒変わるので時分の字を見る）
  const minuteStart = await settle();
  check("T10-c 分の変わり目で時分の字が変わり、全体を 1 回描き直す", minuteStart != null && await until(`(() => { const c = ${clockRead}; return c.time !== ${JSON.stringify(minuteStart?.time)} && c.renders - ${minuteStart?.renders} === 1 && window.__count().frames === 0; })()`, 65000), JSON.stringify(minuteStart));
  const finalCount = await evaluate(`window.__count()`);
  check("T10-c layout を読む API の呼びが 0", finalCount.layoutCalls === 0, `layoutCalls=${finalCount.layoutCalls}`);

  // (d) E04 の 2 つの mark の差（記録だけ、合否にしない）
  const marks = await evaluate(`performance.getEntriesByType("mark").map((m) => [m.name, m.startTime])`);
  const late = marks.filter(([name]) => name.startsWith("fleq:s0:painted:")).at(-1);
  const got = late == null ? null : marks.find(([name]) => name === late[0].replace("painted", "received"));
  results.push({ id: "T10-d E04 received→painted", status: "Record", detail: late == null || got == null ? "mark なし" : `${Math.round((late[1] - got[1]) * 10) / 10} ms (${late[0]})` });

  // 印の名前は streamId と sequence の両方。古い stream の追い出しが、新しい stream の同じ sequence の印を消さない（MARK_KEEP を 2 に差し替えてある）
  const markCount = (kind, version) => evaluate(`performance.getEntriesByName("fleq:s0:${kind}:${version}", "mark").length`);
  for (const [stream, sequence] of [["sa", 1], ["sa", 2], ["sb", 1]]) {
    server.publishWire(snapshot(sequence, ["一"], 0, stream), true);
    await until(`performance.getEntriesByName("fleq:s0:painted:${stream}:${sequence}", "mark").length === 1`, 5000);
  }
  check("T10-b2 追い出された版の印は消える", (await markCount("painted", "sa:1")) === 0 && (await markCount("received", "sa:1")) === 0, "sa:1");
  check("T10-b2 新しい stream の sequence 1 の印が残る", (await markCount("received", "sb:1")) === 1 && (await markCount("painted", "sb:1")) === 1, "sb:1");

  // C5: 伸ばさないカードで、1 行目の上端＝カードの上端、最後の行の下端＝カードの下端。時計の字の大きさと上の内側
  server.publishWire(snapshot(30, ["一", "二"]), true);
  await until(`document.querySelectorAll(".card .row").length === 3`);
  check("T10-c5 行がカードをはみ出さず隙間も無い", await probe(`(() => { const c = document.querySelector(".card").getBoundingClientRect(), rows = [...document.querySelectorAll(".card .row")].map((r) => r.getBoundingClientRect());
    return Math.abs(rows[0].top - c.top) < 0.5 && Math.abs(rows.at(-1).bottom - c.bottom) < 0.5; })()`), "row top/bottom = card");
  check("T10-c5 時計の字の大きさと上の内側", await probe(`(() => { const s = (id) => getComputedStyle(document.getElementById(id)); return s("clock-date").fontSize === "30px" && s("clock-time").fontSize === "56px" && s("clock").paddingTop === "6px" && s("clock-sec").fontSize === "28px" && s("clock-sec").marginLeft === "8px"; })()`), "30/56/6・秒 28・間 8");

  // C1: 中間の層のカードは cover の中に描かない。slot のカード 3 枚（右の列）と右の列のカード 1 枚。間 362〜379 の点には中間の層のカードが見え、押すと右の列が上がる（P4-DS3-AC01 (1)）
  server.publishWire(snapshot(40, ["一", "二", "三", "四", "五"], 3), true); // 高さ 590（40〜630）で間 362〜379 にかかる
  await until(`document.querySelectorAll("#cards-top .card").length === 3`);
  check("T10-c1 間の点に中間の層のカードが見え、カードの面の中には見えない", await evaluate(`document.elementsFromPoint(1500, 370).some((node) => node.closest("#cards-middle .card")) && !document.elementsFromPoint(1500, 200).some((node) => node.closest("#cards-middle .card"))`), "elementsFromPoint (1500, 370)・(1500, 200)");
  check("T10-c1 カードの面の点にはカードがある", await evaluate(`!!document.elementFromPoint(1500, 200)?.closest("#cards-top .card")`), "elementFromPoint (1500, 200)");
  check("P4-DS3-T03 暗いカードの明るさは 0.45", await probe(`getComputedStyle(document.querySelector("#cards-middle .card.dim")).filter === "brightness(0.45)"`), "filter");
  await click(1500, 370);
  // 製品に属性を足さず、カードは見出しの字で見分ける（試験用の登録の右の列のカードは「見出し」、緊急は「緊急 N」）
  const parentOf = (text) => `[...document.querySelectorAll(".card")].find((c) => c.textContent.startsWith(${JSON.stringify(text)}))?.parentElement.id`;
  check("T10-c1 間を押すと右の列が上がる", await until(`document.querySelectorAll("#cards-top .card").length !== 3`, 3000), "raised");
  check("T10-c1 上げたカードの親は最上層", (await evaluate(parentOf("見出し"))) === "cards-top", "#cards-top");
  check("T10-c1 下がった緊急地震速報のカードの親は中間の層", (await evaluate(parentOf("緊急 0"))) === "cards-middle", "#cards-middle");
  check("T10-c1 右の列が上がっている間、下がった緊急地震速報のカードが押す点に見える", await evaluate(`document.elementsFromPoint(1830, 100).some((node) => node.closest("#cards-middle .card")?.textContent.startsWith("緊急 0"))`), "elementsFromPoint (1830, 100)");
  await click(1830, 100);
  check("T10-c1 下がったカードを押すと戻る", await until(`(${parentOf("見出し")}) === "cards-middle" && (${parentOf("緊急 0")}) === "cards-top"`, 3000), "戻した後の親");
  check("T10-c1 戻した後の間に中間の層のカードがまたある", await evaluate(`document.elementsFromPoint(1500, 370).some((node) => node.closest("#cards-middle .card")) && !document.elementsFromPoint(1500, 200).some((node) => node.closest("#cards-middle .card"))`), "elementsFromPoint (1500, 370)・(1500, 200)");

  // P4-EFR-T05（P4-EFR-AC02、表 §3 の F8 と対照 1・2）: client が変わった snapshot をまだ描いていない間の押下は何も変えない。C1 と同じ試験用のカードを別の streamId で組む。
  // rAF は page 側で止めて callback を溜め、戻す時に溜めた順に呼ぶ。listener の処理の終わりは、listener の頭に差し込んだ数（window.__snaps）の増えで見る（listener は同期で走る）
  const t05 = (sequence, tag) => snapshot(sequence, ["一", "二", "三", "四", "五"].map((value) => value + tag), 3, "smoke-t05");
  const deliver = async (wire) => { const n = await evaluate(`window.__snaps ?? 0`); server.publishWire(wire, true); return until(`(window.__snaps ?? 0) > ${n}`, 5000); };
  // 予約された rAF が無いのを見るのと止めるのを 1 つの evaluate で行う（間に時計の tick の rAF が入らない）
  const hold = () => until(`window.__count().frames === 0 && (() => { window.__held = []; window.__raf = window.requestAnimationFrame;
    window.requestAnimationFrame = (fn) => { const id = window.__heldId = (window.__heldId ?? -1) - 1; window.__held.push(Object.assign((at) => fn(at), { id })); return id; }; return true; })()`, 3000);
  const release = () => evaluate(`(() => { if (window.__raf == null) return false; window.requestAnimationFrame = window.__raf; window.__raf = null;
    while (window.__held.length > 0) window.__held.shift()(performance.now()); return true; })()`);
  // 押下が pointerdown の handler に届いたことは、差し替えた press の印（window.__press）で見る
  const pressGap = async () => { await evaluate(`window.__press = null; true`); await click(1500, 370); return until(`window.__press != null`, 3000); };
  const rightAt = () => evaluate(parentOf("見出し"));
  const lowerRight = async () => { await click(1830, 100); return until(`(${parentOf("見出し")}) === "cards-middle"`, 3000); };
  server.publishWire(t05(1, ""), true);
  const f8 = { ready: await until(`performance.getEntriesByName("fleq:s0:painted:smoke-t05:1", "mark").length === 1 && (${parentOf("見出し")}) === "cards-middle"`) };
  // (i) F8: 本文の字だけ替えた snapshot を受け、描く前に押す → 描いた後も右の列は上がらない。続けて押すと上がる（押下の入口が生きていることの対照）
  Object.assign(f8, { held: await hold(), received: await deliver(t05(2, "改")), pressed: await pressGap() });
  Object.assign(f8, { released: await release(), before: await rightAt(), eew: await evaluate(parentOf("緊急 0")), again: await pressGap() });
  f8.after = await until(`(${parentOf("見出し")}) === "cards-top"`, 3000);
  check("P4-EFR-T05 (i) F8: 本文だけ替わった snapshot を描く前の押下は右の列を上げず、描いた後の押下は上げる",
    f8.ready && f8.held && f8.received && f8.pressed && f8.released && f8.before === "cards-middle" && f8.eew === "cards-top" && f8.again && f8.after, JSON.stringify(f8));
  // (ii) ヘルツの 2 巡目の ②〜④: 描いた後に止め、本文だけ変えた n を受け、同じ n をもう一度受けてから押す → 描いた後も上げ下げは変わらない
  const hz = { lowered: await lowerRight(), held: await hold(), changed: await deliver(t05(3, "再")), again: await deliver(t05(3, "再")), pressed: await pressGap() };
  Object.assign(hz, { released: await release(), after: await rightAt() });
  check("P4-EFR-T05 (ii) 本文だけ替わった n を受け、描かずに同じ n をもう一度受けた後の押下は何も変えない",
    hz.lowered && hz.held && hz.changed && hz.again && hz.pressed && hz.released && hz.after === "cards-middle", JSON.stringify(hz));
  // (iii) 描いた後の再受信: 今の snapshot と同じ streamId・sequence をもう一度受けてから押す → 描いた後に右の列が上がっている
  const same = { held: await hold(), again: await deliver(t05(3, "再")), pressed: await pressGap() };
  Object.assign(same, { released: await release(), after: await until(`(${parentOf("見出し")}) === "cards-top"`, 3000) });
  check("P4-EFR-T05 (iii) 描いた後に同じ streamId・sequence をもう一度受けた後の押下は効く",
    same.held && same.again && same.pressed && same.released && same.after, JSON.stringify(same));
  check("P4-EFR-T05 終わりに右の列を戻す", await lowerRight(), "#cards-middle");

  // P4-DSC-T05 受入条件（P4-DSC-AC03・AC05）: 読み直さずに表示スケールを替える。カードの矩形・押した相手・「画面の更新が止まっています」の行・件数の箱・窓の縮め
  let dscTurn = 0;
  const HOST = { failure: null, lostFrameAt: null, faults: [] };
  const scaled = (scale, slots, omitted = 0) => { const base = snapshot(++dscTurn, plain(), slots, "smoke-dsc"), { eew } = base.current;
    return { ...base, ...(scale == null ? {} : { host: { ...HOST, scale } }), current: { ...base.current, eew: { ...eew, wire: { ...eew.wire, omitted } } } }; };
  const dscPainted = () => until(`performance.getEntriesByName("fleq:s0:painted:smoke-dsc:${dscTurn}", "mark").length === 1`, 5000);
  const boxOf = (node) => probe(`(() => { const r = (${node})?.getBoundingClientRect(); return r == null ? null : [r.left, r.top, r.width, r.height].map((value) => Math.round(value * 10) / 10); })()`);
  const CLOCK = `document.getElementById("clock")`, FIRST = `[...document.querySelectorAll(".card")].find((c) => c.textContent.startsWith("緊急 0"))`;
  const behind = (x, y) => evaluate(`document.elementsFromPoint(${x}, ${y}).some((node) => node.closest("#cards-middle .card")?.textContent.startsWith("見出し"))`);
  const same80 = (got, want) => JSON.stringify(got) === JSON.stringify(want);
  server.publishWire(scaled(80, 1), true);
  const dsc = { painted: await dscPainted(), clock: await boxOf(CLOCK), eew: await boxOf(FIRST), behind: await behind(1400, 1000) };
  check("P4-DSC-T05 80% の時計とカードの矩形、後ろの層のカードが縮める前の 1080 を越えた所でも切れずに出る", dsc.painted && same80(dsc.clock, [32, 984, 432, 64]) && same80(dsc.eew, [1456, 32, 432, 1016]) && dsc.behind, JSON.stringify(dsc));
  // 張り直しの次の 1 通で行が消える前に、同じ evaluate の中で描いて測る
  await until(`window.__count().frames === 0`, 3000);
  const stopped = await evaluate(`(async () => { const raf = window.requestAnimationFrame; window.requestAnimationFrame = (fn) => { queueMicrotask(() => fn(performance.now())); return -1; };
    window.__skew += 46000; window.__lastTimeout.run(); for (let i = 0; i < 5; i++) await null;
    window.__quiet = true; const node = document.querySelector("#status .row"), r = node?.getBoundingClientRect(); window.__quiet = false; window.requestAnimationFrame = raf;
    return r == null ? null : [node.textContent, ...[r.top, r.height, r.left + r.width / 2].map((value) => Math.round(value * 10) / 10)]; })()`);
  check("P4-DSC-T05 80% の「画面の更新が止まっています」は高さ 38.4・上端 32・左右の中央 960", same80(stopped, ["画面の更新が止まっています", 32, 38.4, 960]), JSON.stringify(stopped));
  await until(`document.getElementById("status") == null && window.__count().frames === 0`, 5000);
  const swap = { held: await hold(), received: await deliver(scaled(90, 1)) };
  await click(1400, 1000);
  Object.assign(swap, { released: await release(), before: await rightAt() });
  server.publishWire(scaled(80, 1), true);
  Object.assign(swap, { painted: await dscPainted(), still: await rightAt() });
  await click(1400, 1000);
  swap.after = await until(`(${parentOf("見出し")}) === "cards-top"`, 3000);
  check("P4-DSC-T05 表示スケールの替わった値を描く前の押下は効かず、描いた後の押下は見えているカードに当たる", swap.held && swap.received && swap.released && swap.before === "cards-middle" && swap.painted && swap.still === "cards-middle" && swap.after, JSON.stringify(swap));
  server.publishWire(scaled(90, 6, 1), true);
  const box90 = { painted: await dscPainted(), more: await boxOf(`document.querySelector(".fx-clock-more")`), clock: await boxOf(CLOCK) };
  check("P4-DSC-T05 90% で 6 件と待ち 1 件の時、件数の箱は時計の右隣", box90.painted && same80(box90.more, [537.3, 972, 315.4, 72]) && same80(box90.clock, [36, 972, 486, 72]), JSON.stringify(box90));
  server.publishWire(scaled(80, 1), true);
  const half = { painted: await dscPainted() };
  await send("Emulation.setDeviceMetricsOverride", { width: 960, height: 540, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  Object.assign(half, { clock: await boxOf(CLOCK), before: await rightAt() });
  await click(700, 500);
  half.after = await until(`(${parentOf("見出し")}) === "cards-top"`, 3000);
  check("P4-DSC-T05 960×540 の窓の 80% で、時計の左上が (16, 492)、押した点は窓の縮めと表示スケールの両方で割る", half.painted && same80(half.clock?.slice(0, 2), [16, 492]) && half.before === "cards-middle" && half.after, JSON.stringify(half));
  await send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  server.publishWire(scaled(null, 0), true);
  const whole = { painted: await dscPainted(), clock: await boxOf(CLOCK) };
  check("P4-DSC-T05 欄の無い値で 100% へ戻る", whole.painted && same80(whole.clock, [40, 960, 540, 80]), JSON.stringify(whole));

  // T04（P4-ST-AC03）: 束の中の字の差し替え、鍵の衝突、束とカードの token の class
  const t04Snapshot = (sequence, groups, collide) => ({ ...snapshot(sequence, []), smokeT04: { groups, collide } });
  const groupCard = `[...document.querySelectorAll(".card")].find((c) => c.textContent.startsWith("束"))`;
  server.publishWire(t04Snapshot(41, ["一", "二", "三", "四"], ["a\u0002\u0001b"]), true);
  await until(`!!(${groupCard})`);
  const groupBefore = await evaluate(`${groupCard}.querySelectorAll("*").length`);
  const hostileGroups = [`<img src=x onerror="window.__y=1">`, `<script>window.__y=2</script>`, `&lt;b&gt;`, `改\n行`];
  server.publishWire(t04Snapshot(42, hostileGroups, ["a\u0002\u0001b"]), true);
  await until(`${groupCard}?.querySelector(".row:nth-child(2) span span")?.textContent === ${JSON.stringify(hostileGroups[0])}`);
  check("T04 束の字の差し替えで要素の数が変わらない", (await evaluate(`${groupCard}.querySelectorAll("*").length`)) === groupBefore, "count");
  check("T04 束の字で実行される要素が 0", await evaluate(`typeof window.__y === "undefined" && document.querySelectorAll(".card img, .card script").length === 0`), "no exec");
  check("T04 束の字面が一致", JSON.stringify(await evaluate(`[...${groupCard}.querySelectorAll(".row:nth-child(2) > span > span")].map((s) => s.textContent)`)) === JSON.stringify(hostileGroups), "textContent");
  const collided = `[...${groupCard}.querySelectorAll(".row:nth-child(3) > span")].map((s) => s.textContent)`;
  const one = await evaluate(collided);
  server.publishWire(t04Snapshot(43, hostileGroups, ["a", "b"]), true);
  await until(`${groupCard}?.querySelectorAll(".row:nth-child(3) > span").length === 2`, 3000);
  const two = await evaluate(collided);
  check("T04 字 1 個 a\\u0002\\u0001b と字 2 個 a・b で描いた span が替わる", JSON.stringify(one) === JSON.stringify(["a\u0002\u0001b"]) && JSON.stringify(two) === JSON.stringify(["a", "b"]), JSON.stringify({ one, two }));
  check("T04 束の token は表の値だけ、表に無い物は class なし", await evaluate(`(() => { const [ink, bogus] = ${groupCard}.querySelectorAll(".row:nth-child(2) > span"); return ink.className === "t-ink" && bogus.className === ""; })()`), "group class");
  check("T04 カードの token は表の値だけ、表に無い物は class なし", await evaluate(`${groupCard}.className === "card t-ink" && [...document.querySelectorAll(".card")].find((c) => c.textContent.startsWith("札"))?.className === "card"`), "card class");
  // P4-DS3-T02: 緊急地震速報 6 件の時計は下の中央 (824, 960, 272, 80) に時分と秒だけ、年月日の要素は表示しない。45 で 0 件へ戻し、(f) が 824 を読まないようにする
  server.publishWire(snapshot(44, ["一"], 6), true);
  check("P4-DS3-T02 6 件の版が描かれる", await until(`performance.getEntriesByName("fleq:s0:painted:smoke:44", "mark").length === 1`), "painted smoke:44");
  // P4-DS4-T04: 6 件の時計を 2 つの時刻で読む（時分の先頭の箱の左端と #clock-time の幅。読みは probe）。読んだ後に実時間へ戻す
  const sixAt = async (ms) => { await fire(ms); const settled = await settle() != null; return { settled, ...await probe(`(() => { const t = document.getElementById("clock-time"); return { left: t.querySelector(".fx-d").getBoundingClientRect().left, width: t.getBoundingClientRect().width, clock: ${clockRead} }; })()`) }; };
  const sixLate = await sixAt(JST(2026, 12, 6, 23, 59, 59, 500)), sixEarly = await sixAt(JST(2026, 12, 6, 11, 11, 11, 500));
  await fire(null);
  const sixBack = await settle(realClock(false)) != null;
  const sixOk = sixLate.settled && sixEarly.settled && sixBack && sixLate.clock.time === "23:59" && sixLate.clock.sec === "59" && sixEarly.clock.time === "11:11" && sixEarly.clock.sec === "11"
    && Math.abs(sixLate.left - sixEarly.left) < 0.5 && sixLate.width <= 268 && sixEarly.width <= 268;
  check("P4-DS3-T02 6 件の時計は下の中央に時分と秒だけ、時刻によらず時分の先頭の左端が同じ", sixOk && await probe(`(() => { const c = document.getElementById("clock"), d = document.getElementById("clock-date"), t = document.getElementById("clock-time");
    const r = t.getBoundingClientRect();
    return c.style.left === "824px" && c.style.top === "960px" && c.style.width === "272px" && c.style.height === "80px" && ${TIME_SHAPE} && /^\\d{2}:\\d{2}$/.test(${clockRead}.time) && /^\\d{2}$/.test(${clockRead}.sec) && d.childNodes.length === 0
      && d.textContent === "" && getComputedStyle(d).display === "none" && Math.abs(r.left + r.width / 2 - 960) < 1; })()`), `clock (824, 960, 272, 80) ${JSON.stringify({ sixLate, sixEarly, sixBack })}`);
  server.publishWire(snapshot(45, ["一"]), true);
  check("P4-DS3-T02 0 件へ戻ると時計は左 40 で年月日つき", await until(`performance.getEntriesByName("fleq:s0:painted:smoke:45", "mark").length === 1 && document.getElementById("clock").style.left === "40px"
    && document.getElementById("clock-date").textContent !== "" && getComputedStyle(document.getElementById("clock-date")).display !== "none"`), "clock (40, 960)");

  // P4-EEW2-AC08（E0 1b）: 製品の緊急地震速報の source の描画。2 件（区域の行に cd を含む）と取消の小さい形で字が行からはみ出さず、行の和がカードの高さ。6 件と待ち 1 件で件数の箱
  const eewCard = (i, extra = {}) => ({ eventId: "2099010100000" + i, operation: "normal", letter: "ABCDEF"[i], warning: i === 0, serial: 3, final: false,
    reportTime: "2099-01-01T09:00:10+09:00", max: { f: 7, t: 10 }, hypo: { text: "熊本県天草・芦北地方", cut: false }, mag: { v: "6.6", desc: null, cut: false },
    depth: { v: "-40000", desc: null, cut: false }, epi: null, assumed: false, detectOnly: false, place: null, lg: { f: null, t: null }, unread: false, marks: [],
    unknownAreas: 0, dupAreas: 0, ref: { id: "x" + i, rev: "y" }, cancel: null, slot: { column: i < 3 ? "right" : "left", row: i % 3 }, mini: [["740", 7]], ...extra });
  const area = (c, f, cd = null, ks = 0) => ({ c, f, t: f, cd: cd == null ? null : { text: cd, cut: false }, ks, at: "2099-01-01T09:00:20+09:00", lg: { f: null, t: null } });
  const cancelled = (i) => eewCard(i, { cancel: { at: "2099-01-01T09:01:00+09:00", text: { text: "先ほどの、緊急地震速報（地震動予報）を取り消します。", cut: false }, form: "small" } });
  const eewSnapshot = (sequence, cards, omitted) => { const base = snapshot(sequence, []);
    return { ...base, current: { ...base.current, eew: { ...base.current.eew, wire: { cards, composites: [], omitted } } }, smokeEew: true }; };
  const fits = `[...document.querySelectorAll(".fx-eew, .fx-eewc")].every((card) => { const c = card.getBoundingClientRect(), rows = [...card.querySelectorAll(".row")];
    return rows.every((r) => r.scrollHeight <= r.clientHeight + 1 && r.scrollWidth <= r.clientWidth + 1) && Math.abs(rows.at(-1).getBoundingClientRect().bottom - c.bottom) < 0.5; })`;
  server.publishWire(eewSnapshot(46, [eewCard(0, { top: [area("740", 9, "既に主要動到達と推測", 1), area("750", 8), area("751", 0), area("752", 5)] }), cancelled(1)], 0), true);
  check("P4-EEW2 2 件と取消の小さい形が描かれる", await until(`document.querySelectorAll(".fx-eewc").length === 2 && !!document.querySelector(".fx-eewc.is-cancel")`), "fx-eewc");
  check("P4-EEW2 緊急地震速報のカードの字が行からはみ出さず、行の和がカードの高さ", await probe(fits), "row overflow");
  server.publishWire(eewSnapshot(47, [0, 1, 2, 3, 4, 5].map((i) => eewCard(i, i === 1 ? { detectOnly: true, place: { text: "千葉県銚子市東方沖合付近", cut: false }, mag: null, depth: null } : {})), 1), true);
  check("P4-EEW2 6 件で待ち 1 件の件数の箱", await until(`document.querySelector(".fx-clock-more")?.textContent === "緊急地震速報 ほか 1 件" && document.querySelector(".fx-clock-more").style.top === "863px"`), "fx-clock-more");
  check("P4-EEW2 6 件の小さいカードの字が行からはみ出さない（最大予測震度のみの報の場所の文 12 字を含む）", await probe(fits), "row overflow 6");
  server.publishWire(snapshot(48, ["一"]), true);
  check("P4-EEW2 0 件へ戻ると件数の箱は無い", await until(`document.querySelector(".fx-clock-more") === null`), "no fx-clock-more");
  server.publishWire(eewSnapshot(49, [eewCard(0, { rows: [area("412", 6), area("740", 9, "震".repeat(12), 1)] })], 0), true);
  // 一覧の 2 行が出て、Condition の字が切られずに出ていることも見る（出ないまま字のはみ出しだけを見ると Pass になった。ヘルツの 3 巡目の P2）
  const listed = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:49", "mark").length === 1`)
    && await evaluate(`document.querySelectorAll(".fx-eew .fx-eew-arearow").length === 2 && document.querySelector(".fx-eew .fx-eew-cd")?.textContent.replaceAll("\\n", "") === ${JSON.stringify("震".repeat(12))}`);
  check("P4-EEW2 長い区域名と 36 byte の Condition の大カードは一覧の 2 行が出て、字が行からはみ出さない", listed && await probe(fits), "list rows big");

  // 固定の字の表（eew-cards.ts の FIXED）の幅が、本物の書体で量った幅以上か。代わりの書体では量らない
  if (FONT_DIR != null) {
    const short = await evaluate(`(async () => { const { FIXED } = await import("/display/eew-cards.js"); const ctx = document.createElement("canvas").getContext("2d");
      const em = (weight, text) => { ctx.font = weight + " 100px 'BIZ UDPGothic'"; return ctx.measureText(text).width / 100; };
      return [...FIXED].flatMap(([text, [w400, w700]]) => [[text, 400, w400, em(400, text)], [text, 700, w700, em(700, text)]]).filter(([, , table, real]) => table < real); })()`);
    check("P4-EEW2 固定の字の表の幅が本物の書体の幅以上（400・700）", Array.isArray(short) && short.length === 0, JSON.stringify(short));
  } else results.push({ id: "P4-EEW2 固定の字の表の幅が本物の書体の幅以上（400・700）", status: "Record", detail: "代わりの書体なので量らない" });

  // P4-EEW2 字の幅の見積もり: 欄ごとの byte の上限いっぱい（display-vocab.ts の WIRE_LIMITS）× 字の種類 × 訓練 × カードの形（1・2・3 件）。
  // 照らすのは 4 つ: 行の DOM の高さ ≤ 宣言の高さ（scrollHeight ≤ clientHeight）、カードの下端 ≤ 置き場（最後の行の下端 ≤ カードの下端）、発表時刻が見える（カードの中で、行からはみ出さない）、
  // 欄の字が出ている（同じ字 5 字が続く所がカードにある。3 件の小さいカードは一覧を出さないので Condition だけ除く）。
  // 置き場に入らない字は行の数に上限を置いて「…」で切る（作者の裁定 2026-12-15 夜、e0-left-clock の問い 2 A）ので、どれが欠けても Fail
  const KINDS = [["数字", "0"], ["英大文字", "W"], ["仮名", "ア"], ["漢字", "震"]];
  const full = (bytes, ch) => ch.repeat(Math.floor(bytes / Buffer.byteLength(ch)));
  const LIMIT = { hypo: 192, place: 192, cond: 36, cancel: 192, mag: 32, desc: 96 };
  const FIELDS = {
    hypo: (t) => ({ hypo: { text: t, cut: true } }),
    place: (t) => ({ detectOnly: true, place: { text: t, cut: true }, mag: null, depth: null }),
    cond: (t, count) => ({ [count === 1 ? "rows" : "top"]: [area("412", 6, t, 1), area("740", 5)] }),
    mag: (t) => ({ mag: { v: t, desc: null, cut: true } }),
    desc: (t) => ({ depth: { v: "x", desc: t, cut: true } }),
    cancel: (t, count) => ({ cancel: { at: "2099-01-01T09:01:00+09:00", text: { text: t, cut: true }, form: count === 1 ? "one" : "small" } }),
  };
  const LONG_TEXTS = ".fx-eew-text > span, .fx-eew-cd, .fx-eew-name, .fx-eew-area, .fx-eewc-area, .fx-eew-place, .fx-eew-hypo, .fx-eew-sub, .fx-eew-line .fx-eewc-b, .fx-eew-cancelrow .fx-eewc-b";
  const limitRead = `[...document.querySelectorAll(".fx-eew, .fx-eewc")].map((card) => { const c = card.getBoundingClientRect(), rows = [...card.querySelectorAll(".row")];
    const at = [...card.querySelectorAll(".fx-eewc-time")].find((t) => /発表$/.test(t.textContent)), a = at?.getBoundingClientRect(), atRow = at?.closest(".row");
    return { over: rows.filter((r) => r.scrollHeight > r.clientHeight + 1).length, below: Math.round((rows.at(-1).getBoundingClientRect().bottom - c.bottom) * 10) / 10,
      at: a != null && a.top >= c.top - 0.5 && a.bottom <= c.bottom + 0.5 && atRow.scrollHeight <= atRow.clientHeight + 1, /* P4-EEWL-T02 (2): white-space が pre なのは長さの変わる字と改行を含む字だけ。違う字の class を返す */
      wrong: [...card.querySelectorAll("span")].filter((t) => t.childElementCount === 0 && (t.matches(${JSON.stringify(LONG_TEXTS)}) || t.textContent.includes("\\n")) !== (getComputedStyle(t).whiteSpace === "pre")).map((t) => t.className || t.parentElement.className) }; })`;
  let sequence = 49;
  for (const [field, make] of Object.entries(FIELDS)) for (const [kindName, ch] of KINDS) for (const training of [false, true]) for (const count of [1, 2, 3]) {
    // 1 件は区域の一覧（412・622 を予測震度 4）を持つ大カード。一覧を出す報で 1 行も出なければ Fail（作者の裁定 2026-12-16 問い 2 A、ヘルツの 4 巡目の P2）
    const cards = Array.from({ length: count }, (_, i) => eewCard(i, { operation: training ? "training" : "normal", ...(count === 1 ? { rows: [area("412", 4), area("622", 4)] } : {}),
      ...(i === 0 ? make(full(LIMIT[field], ch), count) : {}) }));
    // 1 件の取消は、右の列に生きている別の地震が在る間だけ、手前の大きい形で残る（P4-CCD-AC01）
    if (field === "cancel" && count === 1) cards.push(eewCard(1));
    const listed = count === 1 && field !== "place" && field !== "cancel";
    sequence += 1;
    server.publishWire(eewSnapshot(sequence, cards, 0), true);
    const painted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
    const read = painted ? await probe(limitRead) : null;
    const rowsIn = listed ? await evaluate(`(() => { const c = document.querySelector(".fx-eew").getBoundingClientRect(); return [...document.querySelectorAll(".fx-eew .fx-eew-arearow")].filter((r) => r.getBoundingClientRect().bottom <= c.bottom + 0.5).length; })()`) : null;
    const shown = field === "cond" && count === 3 ? true : await evaluate(`[...document.querySelectorAll(".fx-eew, .fx-eewc")].some((card) => card.textContent.includes(${JSON.stringify(ch.repeat(5))}))`);
    const placed = read != null && read.length === cards.length && read.every((card) => card.over === 0 && card.below <= 0.5 && card.at && card.wrong.length === 0) && (!listed || rowsIn >= 1);
    check(`P4-EEW2 上限 ${field} ${kindName}${training ? " 訓練" : ""} ${count} 件`, placed && shown, JSON.stringify({ shown, read, rowsIn }));
  }

  // ヘルツの 5 巡目の P1: 大カードで区域 622・412 の順と逆の順、412 だけ Condition（36 byte）。どちらも 1 ページ目の行がカードの中で、一覧が 1 行以上出る。
  // ここでは時間でページを進めない（window.__paging）ので、2 ページ目の高さは eew-cards.test.ts の試験が見る
  for (const order of [["622", "412"], ["412", "622"]]) {
    sequence += 1;
    server.publishWire(eewSnapshot(sequence, [eewCard(0, { hypo: { text: "W".repeat(192), cut: true }, rows: order.map((c) => area(c, 4, c === "412" ? "W".repeat(36) : null)) })], 0), true);
    const painted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
    const rowsIn = painted ? await evaluate(`(() => { const c = document.querySelector(".fx-eew").getBoundingClientRect(); return [...document.querySelectorAll(".fx-eew .fx-eew-arearow")].filter((r) => r.getBoundingClientRect().bottom <= c.bottom + 0.5).length; })()`) : null;
    check(`P4-EEW2 大カードの区域 ${order.join("・")} の順・412 だけ Condition で、行がカードの中に入り一覧が 1 行以上出る`, painted && rowsIn >= 1 && await probe(fits), JSON.stringify({ rowsIn }));
  }
  // DS-ALL-18・DS-EQ-01〜03・DS-MAP-17: 6 件の札が、カードでも地図の名札でも、描かれた画素で決まりの図形と字になっている（全部が四角で配送された実不具合）。
  // 点は 60×48 の札の中の座標で、字に当たらず、境から 1px 以上離れた所。1 はその図形の面、0 は面の外。図形は左右対称なので、右半分は鏡の点を同じ値と比べる。
  // [3, 44] と [3, 4] は三角と逆三角の丸めた角だけが届く所、[0, 46] と [0, 1] は角を丸めないと塗られる所。6 件目は訓練の報で、札は変わらない
  const EQ_POINTS = [[10, 4], [30, 4], [3, 4], [3, 44], [10, 44], [16, 44], [4, 24], [10, 26], [0, 1], [0, 46]];
  // 図形の名、面の点、面の色、字の画の上の点、DS の見本の字の y（baseline）
  const EQ_SHAPES = { A: ["四角", "1100110100", [255, 255, 255], [30, 27], 35], B: ["丸", "0100000100", [46, 196, 182], [23, 24], 35], C: ["三角", "0101110000", [255, 154, 213], [22, 29], 40],
    D: ["ひし形", "0100001100", [164, 224, 87], [22, 24], 35], E: ["五角形", "0100010100", [166, 152, 255], [24, 26], 36], F: ["逆三角", "1110000000", [192, 138, 90], [25, 20], 30] };
  const EQ_EPI = ["+33.2+132.4", "+37.5+137.3", "+30.5+136.5", "+41.0+137.0", "+35.0+143.0", "+31.0+126.0"];
  sequence += 1;
  server.publishWire(eewSnapshot(sequence, EQ_EPI.map((epi, i) => eewCard(i, { epi: { text: `${epi}-10000/`, cut: false }, hypo: { text: `震源${i + 1}`, cut: false }, operation: i === 5 ? "training" : "normal" })), 0), true);
  const eqPainted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1 && document.querySelectorAll(".map-name.eq").length === 6`);
  await evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
  const eqPicture = (await send("Page.captureScreenshot", { format: "png" })).data;
  for (const [where, parent] of [["カード", ".fx-eewc"], ["地図の名札", ".map-name"]]) {
    // 字の上端と下端は、字の中ほどの行から上下へ、暗い画素のある行が続く所まで。期待は、同じ書体で見本の y に描いた字を同じ数え方で読む
    const read = await probe(`(async () => { const image = new Image(); image.src = "data:image/png;base64,${eqPicture}"; await image.decode();
      const context = (width, height) => Object.assign(document.createElement("canvas"), { width, height }).getContext("2d", { willReadFrequently: true });
      const ctx = context(image.width, image.height), shapes = ${JSON.stringify(EQ_SHAPES)}; ctx.drawImage(image, 0, 0);
      const ink = (c, left, top, [, , face, , y]) => { const dark = (row) => { const { data } = c.getImageData(left + 20, top + row, 20, 1), sum = (face[0] + face[1] + face[2]) / 2;
          for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < sum) return true; return false; };
        let first = y - 11, last = y - 11; if (!dark(first)) return null; while (first > 0 && dark(first - 1)) first--; while (last < 47 && dark(last + 1)) last++; return [first, last]; };
      return [...document.querySelectorAll("${parent} .fx-eq")].map((chip) => { const box = chip.getBoundingClientRect(), letter = chip.textContent, shape = shapes[letter], sample = context(60, 48);
        const at = ([x, y]) => [...ctx.getImageData(Math.floor(box.left + x), Math.floor(box.top + y), 1, 1).data];
        sample.fillStyle = "rgb(" + shape[2] + ")"; sample.fillRect(0, 0, 60, 48); sample.fillStyle = "#000"; sample.font = "700 30px 'BIZ UDPGothic'"; sample.textAlign = "center"; sample.fillText(letter, 30, shape[4]);
        return { letter, left: ${JSON.stringify(EQ_POINTS)}.map(at), right: ${JSON.stringify(EQ_POINTS)}.map(([x, y]) => at([59 - x, y])), stroke: at(shape[3]),
          ink: ink(ctx, Math.round(box.left), Math.round(box.top), shape), want: ink(sample, 0, 0, shape) }; }); })()`);
    const close = (color, want) => want.every((value, i) => Math.abs(value - color[i]) <= 8), seen = (read ?? []).map((chip) => { const face = EQ_SHAPES[chip.letter][2];
      const bits = (colors) => colors.map((color) => (close(color, face) ? 1 : 0)).join(""); return { ...chip, left: bits(chip.left), right: bits(chip.right) }; });
    const six = eqPainted && seen.map((chip) => chip.letter).sort().join("") === "ABCDEF";
    check(`DS-EQ-02 ${where}の札 A〜F が、四角・丸・三角・ひし形・五角形・逆三角で描かれる`, six && seen.every((chip) => chip.left === EQ_SHAPES[chip.letter][1] && chip.right === chip.left), JSON.stringify(seen.map((chip) => [chip.letter, chip.left, chip.right])));
    const shifts = seen.map(({ ink, want }) => (ink?.[1] ?? NaN) - (want?.[1] ?? NaN)); // 6 枚が揃って 1px 上でも、1 枚だけ 2px 動いた物は落とす
    check(`DS-EQ-01・03 ${where}の札の字が、面の前に黒で、見本の高さ（±1px）に描かれる`, six && seen.every(({ stroke, ink, want }) => close(stroke, [0, 0, 0]) && ink != null && want != null && ink.every((row, i) => Math.abs(row - want[i]) <= 1))
      && Math.max(...shifts) - Math.min(...shifts) <= 1, JSON.stringify(seen.map((chip) => [chip.letter, chip.stroke, chip.ink, chip.want])));
  }
  // P4-SCN-T03（P4-SCN-AC01・AC03）: 大カードの中のページが 12 回の時計の処理ごとに 1 つ進む。12 回は 1 回の呼びの中で続けて流す（実の timer を間に入れない）。
  // その間は描かれないので、回ごとに描き直しの予約（rAF）の数を読む。最初の 13 回は、数え始めの 1 回と 1 ページ目の 12 回。最後の 12 回は途中で時計を 1 時間戻す（時分が替わるので予約は見ない）
  sequence += 1;
  server.publishWire(eewSnapshot(sequence, [eewCard(0, { eventId: "20990101000099", rows: Array.from({ length: 24 }, (_, i) => area(String(600 + i), 4)) })], 0), true);
  const scn = { painted: await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`), shown: [], asked: [] };
  const scnAt = (second, hour = 7) => JST(2026, 12, 5, hour, 0, second, 500);
  await fire(scnAt(0));
  await settle();
  for (const times of [Array.from({ length: 13 }, (_, i) => scnAt(1 + i)), Array.from({ length: 12 }, (_, i) => scnAt(14 + i)), Array.from({ length: 12 }, (_, i) => scnAt(26 + i, i < 5 ? 7 : 6))]) {
    scn.asked.push(await evaluate(`(() => { window.__paging = true; const asked = ${JSON.stringify(times)}.map((ms) => { window.__now = ms; window.__lastTimeout.run(); return window.__count().frames; }); window.__paging = false; return asked; })()`));
    await settle();
    scn.shown.push(await evaluate(`(() => { const card = document.querySelector(".fx-eew"), foot = card?.querySelector(".fx-eew-foot"); return foot == null ? null : { text: foot.querySelector(".fx-eewc-time")?.textContent ?? "",
      dot: [...foot.querySelectorAll(".dot")].findIndex((dot) => dot.className === "dot on"), names: [...card.querySelectorAll(".fx-eew-name")].map((name) => name.textContent), timers: window.__count().timers }; })()`));
  }
  await fire(null);
  await settle();
  const scnCount = Number(scn.shown[0]?.text.split("/")[1]), [scnSecond, scnThird, scnBack] = scn.shown;
  check("P4-SCN-T03 緊急地震速報の大カードのページが 12 回の処理で 1 つ進み、描き直しの予約は 12 回目の 1 つだけ、点と区域名が替わり、timer は 1 本。時計が 1 時間戻っても 1 つだけ進む",
    scn.painted && scnCount >= 3 && scnSecond?.text === `2/${scnCount}` && scnSecond.dot === 1 && JSON.stringify(scn.asked[1]) === "[0,0,0,0,0,0,0,0,0,0,0,1]" && scnThird?.text === `3/${scnCount}` && scnThird.dot === 2
      && scnSecond.names.length >= 1 && scnThird.names.length >= 1 && scnThird.names.every((name) => !scnSecond.names.includes(name)) && scn.shown.every((item) => item?.timers === 1) && scnBack?.text === `${(3 % scnCount) + 1}/${scnCount}`, JSON.stringify(scn));

  // P4-SCN-AC03 (1) 実不具合の再発防止: 2 ページ目で 5弱 に下がった続報を描き、6弱 の続報を受けて描く前に 1 秒の処理が 1 回来ても、描いた後の次の処理で 1 ページ目へ戻る。
  // 描く前の処理が、描いていない 6弱 を見た事にすると、上がった事に気づかない
  const raiseCard = (level) => eewSnapshot(sequence, [eewCard(0, { eventId: "20990101000098", max: { f: level, t: level }, rows: Array.from({ length: 24 }, (_, i) => area(String(600 + i), 4)) })], 0);
  const raisePainted = () => until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
  const raiseTick = async (from, count = 1) => { await evaluate(`(() => { window.__paging = true; for (const ms of ${JSON.stringify(Array.from({ length: count }, (_, i) => scnAt(from + i)))}) { window.__now = ms; window.__lastTimeout.run(); } window.__paging = false; })()`); };
  const raiseShown = async () => { await settle(); return evaluate(`(() => { const card = document.querySelector(".fx-eew"); return [card?.querySelector(".fx-int.is-large")?.textContent, card?.querySelector(".fx-eew-foot .fx-eewc-time")?.textContent.split("/")[0]]; })()`); };
  sequence += 1;
  server.publishWire(raiseCard(7), true);
  const raise = { painted: [await raisePainted()], shown: [] };
  await fire(scnAt(0));
  await settle();
  await raiseTick(1, 13);
  raise.shown.push(await raiseShown());
  sequence += 1;
  server.publishWire(raiseCard(5), true);
  raise.painted.push(await raisePainted());
  raise.shown.push(await raiseShown());
  raise.held = await hold();
  sequence += 1;
  raise.received = await deliver(raiseCard(7));
  await raiseTick(14);
  raise.unpainted = await evaluate(`document.querySelector(".fx-eew .fx-int.is-large")?.textContent`);
  raise.released = await release();
  raise.painted.push(await raisePainted());
  raise.shown.push(await raiseShown());
  await raiseTick(15);
  raise.shown.push(await raiseShown());
  await fire(null);
  await settle();
  check("P4-SCN-AC03 (1) 下がった続報を描いた後、上がった続報を描く前に 1 秒の処理が来ても、描いた後の次の処理で 1 ページ目へ戻る",
    raise.painted.every(Boolean) && raise.held && raise.received && raise.unpainted === "5弱" && raise.released
      && JSON.stringify(raise.shown) === JSON.stringify([["6弱", "2"], ["5弱", "2"], ["6弱", "2"], ["6弱", "1"]]), JSON.stringify(raise));

  // e0-fit-r5 の P2-1: 2 件の形で長い震源名（漢字 64 字・英大文字 192 字）、区域 412・622 を同じ予測震度 4、相手はふつうの 1 件。
  // 2 件の形も一覧を 1 行は残す（作者の答え 2026-12-16 12:1x「2 件の形も 1 行は残す」）。震源の字が「…」で切れ、一覧の行が 1 行以上、最後の行の下端がカードの上端から 478px 以下（計測の許し 0.5px）で、発表時刻の字がカードの中で、発表時刻の字を包む行（.row）の上端がカードの上端から 243±1px なら Pass。
  // 243 は行の高さの和（上の内側 16＋見出し 48＋間 8＋最大予測震度の行 80＋間 8＋震源 2 行 75＋間 8、P4-ETL-AC03 (5)）、478 はカードの高さ 492 − 14 で、画面の実測から作らない（P4-R1-TESTS-001）。行の中の字の上下は縛らない
  for (const [kindName, hypo] of [["漢字 64 字", "震".repeat(64)], ["英大文字 192 字", "W".repeat(192)]]) {
    sequence += 1;
    server.publishWire(eewSnapshot(sequence, [eewCard(0, { hypo: { text: hypo, cut: true }, top: [area("412", 4), area("622", 4)] }), eewCard(1)], 0), true);
    const painted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
    const value = painted ? await probe(`(() => { const card = [...document.querySelectorAll(".fx-eewc")].find((k) => k.textContent.includes(${JSON.stringify(hypo.slice(0, 5))}));
      if (card == null) return null; const c = card.getBoundingClientRect(), rows = [...card.querySelectorAll(".fx-eew-arearow")];
      const at = [...card.querySelectorAll(".fx-eewc-time")].find((t) => /発表$/.test(t.textContent)), atRow = at?.closest(".row");
      return { rows: rows.length, bottom: rows.length === 0 ? null : Math.round((rows.at(-1).getBoundingClientRect().bottom - c.top) * 10) / 10,
        atTop: at == null ? null : Math.round((at.getBoundingClientRect().top - c.top) * 10) / 10, atBottom: at == null ? null : Math.round((at.getBoundingClientRect().bottom - c.top) * 10) / 10,
        rowTop: atRow == null ? null : atRow.getBoundingClientRect().top - c.top,
        height: Math.round(c.height * 10) / 10, cut: card.textContent.includes("…") }; })()`) : null;
    check(`P4-EEW2 2 件の形の長い震源名 ${kindName}・区域 412・622 で震源が「…」で切れ、一覧が 1 行以上、478px までに出る`,
      painted && value != null && value.cut && value.rows >= 1 && value.atTop != null && value.atTop >= -0.5 && value.atBottom <= value.height + 0.5 && value.bottom <= 478.5
        && value.rowTop != null && Math.abs(value.rowTop - 243) <= 1, JSON.stringify({ painted, value }));
  }

  // P4-ETL-T02 (b): いちばん広い発表時刻が 170px の欄に入り、M と深さの字と 10px 以上離れて同じ行に並ぶ（本物の書体で見る）
  sequence += 1;
  server.publishWire(eewSnapshot(sequence, [eewCard(0, { mag: { v: "7.4", desc: null, cut: false }, depth: { v: "-110000", desc: null, cut: false }, reportTime: "2099-01-01T00:00:00+09:00", top: [area("412", 4)] }), eewCard(1)], 0), true);
  const besidePainted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
  const beside = !besidePainted ? null : await probe(`(() => { const time = [...document.querySelectorAll(".fx-eewc-time")].find((t) => t.textContent === "00:00:00 発表"), row = time?.closest(".row"), box = row?.getBoundingClientRect();
    const rect = (node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
    if (time == null || row.children.length !== 2) return null; const t = rect(time), md = rect(row.children[0]);
    return { text: row.children[0].textContent, width: t.width, gap: t.left - md.right, end: box.right - parseFloat(getComputedStyle(row).paddingRight) - t.right, inside: [t, md].every((r) => r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5) }; })()`);
  const besideId = "P4-ETL-T02 発表時刻が M と深さの字の右に、170px の欄の中で並ぶ";
  if (FONT_DIR == null) results.push({ id: besideId, status: "Record", detail: `代わりの書体なので確かめにならない ${JSON.stringify(beside)}` });
  else check(besideId, beside != null && beside.text === "M7.4 深さ 110km" && beside.width <= 170 && beside.gap >= 10 && Math.abs(beside.end) <= 0.5 && beside.inside, JSON.stringify(beside));

  // P4-EHR-T01（描いた画面）: 「設定した地域」の欄の行の [字ごとの左右の並び]。字は行からはみ出さず、隣と重ならず、時刻と Condition は行の内側の右端で終わる
  const FAR = "山梨県東部・富士五湖", GUESS = "既に主要動到達と推測", HUGE = { mag: { v: "NaN", desc: "Ｍ８を超える巨大地震", cut: false } }, OPEN = { ...area("631", 5), t: 10, at: "2099-01-01T00:00:00+09:00" }; // 00:00:00 はいちばん広い時刻
  for (const [name, count, home, extra, want] of [
    ["1 件・長い名前と時刻", 1, { ...area("412", 8), at: "2099-01-01T00:00:00+09:00" }, {}, [["設定した地域", "00:00:00"], ["6強", FAR]]],
    ["1 件・Condition", 1, { ...area("631", 4, GUESS), at: null }, {}, [["設定した地域", GUESS], ["4", "高知県中部"]]],
    ["2 件・「以上」と M の説明の字", 2, OPEN, HUGE, [["設定した地域"], ["5弱以上", "高知県中部", "00:00:00"]]],
    ["2 件・時刻の無い長い名前", 2, { ...area("412", 4), at: null }, {}, [["設定した地域", "4", "山梨県東部・富…"]]],
    ["3 件・「以上」と M の説明の字", 3, OPEN, HUGE, [["設定した地域", "5弱以上", "高知県中部"]]],
  ]) {
    sequence += 1;
    const first = eewCard(0, { ...extra, ...(count === 1 ? { rows: [area("740", 9), home] } : { home, ...(count === 2 ? { top: [area("740", 9, GUESS, 1)] } : {}) }) });
    server.publishWire({ ...eewSnapshot(sequence, [first, ...[1, 2].slice(0, count - 1).map((i) => eewCard(i))], 0), host: { failure: null, lostFrameAt: null, faults: [], home: { pref: "39", city: "3920100", weather: null, eew: home.c, tsunami: [] } } }, true);
    const painted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
    const seen = !painted ? null : await probe(`(() => { const rect = (node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
      return { fits: ${fits}, rows: [...document.querySelectorAll(".fx-eew-home")].map((row) => { const box = row.getBoundingClientRect(), end = box.right - parseFloat(getComputedStyle(row).paddingRight), parts = [...row.children], rects = parts.map((part) => part.matches(".fx-int") ? part.getBoundingClientRect() : rect(part)), last = parts.at(-1);
        return { texts: parts.map((part) => part.textContent), apart: rects.every((r, i) => r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5 && r.right <= end + 0.5 && (i === 0 || r.left - rects[i - 1].right >= 9.5)), end: !last.matches(".fx-eewc-time, .fx-eew-cd") || Math.abs(end - rects.at(-1).right) <= 1.5 }; }) }; })()`);
    const id = `P4-EHR-T01 設定した地域の欄（${name}）が、行の中に重ならずに並ぶ`;
    if (FONT_DIR == null) results.push({ id, status: "Record", detail: `代わりの書体なので確かめにならない ${JSON.stringify(seen)}` });
    else check(id, seen != null && seen.fits && JSON.stringify(seen.rows.map((row) => row.texts)) === JSON.stringify(want) && seen.rows.every((row) => row.apart && row.end), JSON.stringify(seen));
  }

  // P4-EEWL-T02: 計算で決めた行が、そのまま画面の行になる。期待の行は字で書く（計算や描いた結果から取らない）。
  // 行ごとに字の矩形の上端が 1 つで、前の行より下にあり、欄（box）の内側の右端と行の箱の下端を越えない
  const lineRead = (selector, box) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el == null) return null;
    const boxEl = el.closest(${JSON.stringify(box)}), right = boxEl.getBoundingClientRect().right - parseFloat(getComputedStyle(boxEl).paddingRight), bottom = el.closest(".row").getBoundingClientRect().bottom;
    let at = 0, above = -Infinity;
    return el.textContent.split("\\n").map((line) => { const range = document.createRange(); range.setStart(el.firstChild, at); range.setEnd(el.firstChild, at + line.length); at += line.length + 1;
      const rects = [...range.getClientRects()], top = rects[0]?.top, ok = rects.length > 0 && top > above + 1 && rects.every((r) => Math.abs(r.top - top) < 0.5 && r.right <= right + 0.5 && r.bottom <= bottom + 0.5);
      above = top; return { line, ok }; }); })()`;
  const cancelText = (text) => [eewCard(0, { cancel: { at: "2099-01-01T09:01:00+09:00", text: { text, cut: false }, form: "one" } }), eewCard(1)]; // 右の列に生きている別の地震が在る間は、大きい形のまま手前に残る（P4-CCD-AC01）
  const BODY = ".fx-eew-text > span";
  for (const [name, cards, reads] of [
    ["取消の本文（句点と読点と括弧）", cancelText("誤報のため、緊急地震速報（警報）を取り消します。強い揺れは来ません。"), [[BODY, ".row", ["誤報のため、緊急地震速報（警報）", "を取り消します。", "強い揺れは来ません。"]]]],
    // 実の幅が計算の幅よりずっと狭い字。画面が折る形（normal）では行の区切りが消えて 1 行になる
    ["取消の本文（半角の i 40 字）", cancelText("i".repeat(40)), [[BODY, ".row", ["iiiiiiiiiiiiiiiii", "iiiiiiiiiiiiiiiii", "iiiiii"]]]],
    // P4-LS-T02 (2): 計算か CSS の片方だけが字の間を足すと落ちる（描いた行が欄を越えるか、2 行になる）
    ["取消の本文（漢字 16 字と句点）", cancelText("震震震震震震震震震震震震震震震震。"), [[BODY, ".row", ["震震震震震震震震震震震震震震震震。"]]]],
    ["小さい形の取消の震源", [{ ...cancelled(0), hypo: { text: "山梨県東部・富士五湖東方沖", cut: false } }, eewCard(1)], [[".fx-eewc.is-cancel .fx-eew-cancelrow .fx-eewc-b", ".fx-eew-stack", ["震源 山梨県東部・", "富士五湖東方沖"]]]],
    // P4-EEWC-T02: 到達予想時刻の無い行は空いた時刻の列まで 1 行で出て、いちばん広い時刻は行の右端を越えない
    ["2 件の形の、時刻の無い区域と 00:00:00 の区域", [eewCard(0, { top: [{ ...area("412", 6, "既に主要動到達と推測"), at: null }, { ...area("622", 6), at: "2099-01-02T00:00:00+09:00" }] }), eewCard(1)],
      [[".fx-eew-arearow .fx-eew-cd", ".fx-eew-col", ["既に主要動到達と推測"]], [".fx-eew-arearow .fx-eew-name", ".fx-eew-col", ["山梨県東部・富士五湖"]], [".fx-eew-arearow + .fx-eew-arearow .fx-eewc-time", ".row", ["00:00:00"]]]],
    ["大カードの Condition と 40px の区域名", [eewCard(0, { rows: [area("412", 6), area("740", 5, "震震、震震震震震震震震震")] })],
      [[".fx-eew .fx-eew-cd", ".fx-eew-col", ["震震、", "震震震震震震震震", "震"]], [".fx-eew-maxrow .fx-eew-area", ".fx-eew-maxrow", ["山梨県東部・", "富士五湖"]], [".fx-eew .fx-eew-name", ".fx-eew-col", ["山梨県東部・", "富士五湖"]]]],
  ]) {
    sequence += 1;
    server.publishWire(eewSnapshot(sequence, cards, 0), true);
    const painted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
    const read = painted ? await probe(limitRead) : null;
    const drawnLines = [];
    for (const [selector, box, expected] of reads) drawnLines.push({ expected, drawn: painted ? await probe(lineRead(selector, box)) : null });
    check(`P4-EEWL-T02 ${name}: 計算の行がそのまま画面の行で、欄と行の箱を越えない`,
      drawnLines.every(({ expected, drawn }) => drawn != null && JSON.stringify(drawn.map(({ line }) => line)) === JSON.stringify(expected) && drawn.every(({ ok }) => ok)), JSON.stringify(drawnLines));
    check(`P4-EEWL-T02 ${name}: 長さの変わる字だけが white-space: pre`, read != null && read.length === cards.length && read.every((card) => card.wrong.length === 0), JSON.stringify(read));
  }

  // P4-LS-T02 (1)・T03 (1): 大カードを描き、字の間がその字の大きさの割合で掛かり、時計の数字の箱が字の間 0 の「0」の幅より同じ量だけ狭い。期待の数は字で書く
  // P4-EEWC-T02: 到達予想時刻は、短い字でも広い字でも、右端が行の内側の右端にそろう
  sequence += 1;
  server.publishWire(eewSnapshot(sequence, [eewCard(0, { rows: [["412", "11:11:11"], ["622", "00:00:00"]].map(([code, at]) => ({ ...area(code, 6), at: `2099-01-02T${at}+09:00` })) })], 0), true);
  const bigPainted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
  const spacing = !bigPainted ? null : await probe(`(() => { const of = (selector) => { const s = getComputedStyle(document.querySelector(selector)); return [parseFloat(s.fontSize), parseFloat(s.letterSpacing)]; };
    const box = document.querySelector("#clock-time > .fx-d"), zero = document.createElement("span");
    zero.style.display = "inline-block"; zero.style.letterSpacing = "0"; zero.textContent = "0"; box.parentNode.append(zero);
    const narrower = zero.getBoundingClientRect().width - box.getBoundingClientRect().width; zero.remove();
    return { read: [of(".fx-eew .fx-eew-name"), of("#clock-time > .fx-d"), of(".fx-eew .fx-int.is-large .fx-int-top")], narrower,
      times: [...document.querySelectorAll(".fx-eew-arearow .fx-eewc-time")].map((time) => { const range = document.createRange(), row = time.closest(".row"); range.selectNodeContents(time);
        return [time.textContent, row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight) - range.getBoundingClientRect().right]; }) }; })()`);
  check("P4-EEWC-T02 到達予想時刻の右端が、行の内側の右端にそろう", spacing != null && JSON.stringify(spacing.times.map(([text]) => text)) === JSON.stringify(["11:11:11", "00:00:00"])
    && spacing.times.every(([, gap]) => Math.abs(gap) <= 0.5), JSON.stringify(spacing));
  check("P4-LS-T02 30px・56px・84px の字の letter-spacing が −1.2px・−2.24px・−3.36px", spacing != null
    && [[30, -1.2], [56, -2.24], [84, -3.36]].every(([size, want], i) => spacing.read[i][0] === size && Math.abs(spacing.read[i][1] - want) < 0.005), JSON.stringify(spacing));
  check("P4-LS-T03 時計の時分の数字の箱が、字の間 0 の「0」の幅より 2.24px 狭い", spacing != null && Math.abs(spacing.narrower - 2.24) <= 0.1, JSON.stringify(spacing));
  // P4-LS-T03 (2)（P4-LS-AC04 (2) の例）: 左の列の取消 D・E。E の震源名が 1 行に入ってカードが時計の矩形に掛からず、時計は左下の年月日つき
  sequence += 1;
  server.publishWire(eewSnapshot(sequence, [cancelled(3), eewCard(4, { hypo: { text: "震".repeat(13), cut: false }, cancel: { at: "2099-01-01T09:01:00+09:00", text: { text: "震".repeat(64), cut: false }, form: "small" } })], 0), true);
  const leftPainted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
  const left = leftPainted ? await probe(`(() => { const e = [...document.querySelectorAll(".fx-eewc.is-cancel")].find((card) => card.textContent.startsWith("E")), clock = document.getElementById("clock");
    return { height: e?.getBoundingClientRect().height ?? null, left: e?.getBoundingClientRect().left ?? null, bottom: e?.getBoundingClientRect().bottom ?? null, clockLeft: clock.getBoundingClientRect().left, date: document.getElementById("clock-date").textContent }; })()`) : null;
  check("P4-LS-T03 左の列の取消 E が左 40px・高さ 409px・下端 957px で、時計は左 40px の年月日つき", left != null && left.height != null && Math.abs(left.height - 409) < 0.5 && Math.abs(left.left - 40) < 0.5 && Math.abs(left.bottom - 957) < 0.5 && Math.abs(left.clockLeft - 40) < 0.5 && left.date !== "", JSON.stringify(left));

  // P4-EUA-T03（P4-EUA-AC03）: 区域不明の印が「最大予測震度」の字の行に収まる。余りの少ない組だけを描く。地域名はどれも空なので、小さいカードは空の欄が 1 行分の 42.5px を取ることも見る（P4-EUA-AC02）
  for (const [name, count, operation, unknownAreas, text] of [["1 枚の訓練の 200", 1, "training", 200, "区域不明200"], ["2 枚の通常の 2", 2, "normal", 2, "区域不明 2"],
    ["2 枚の通常の 20", 2, "normal", 20, "区域不明20"], ["3 枚の訓練の 1", 3, "training", 1, "不明"]]) {
    sequence += 1;
    server.publishWire(eewSnapshot(sequence, Array.from({ length: count }, (_, i) => eewCard(i, i === 0 ? { operation, unknownAreas, ...(count === 1 ? { rows: [area("740", 5)] } : {}) } : {})), 0), true);
    const painted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
    const value = painted ? await probe(`(() => { const mark = document.querySelector(".fx-eew-unknown"); if (mark == null) return null;
      const label = mark.previousElementSibling, next = mark.nextElementSibling, train = next?.matches(".fx-eew-train") ? next : null, row = mark.closest(".row"), range = document.createRange();
      range.selectNodeContents(label);
      const m = mark.getBoundingClientRect(), l = range.getBoundingClientRect(), t = train?.getBoundingClientRect(), right = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
      return { text: mark.textContent, label: label.textContent, middle: (m.top + m.bottom - l.top - l.bottom) / 2, before: m.left - l.right, after: t == null ? null : t.left - m.right, end: (t ?? m).right - right,
        height: m.height, border: getComputedStyle(mark).borderTopStyle, area: row.querySelector(".fx-eewc-area")?.getBoundingClientRect().height ?? null }; })()`) : null;
    const id = `P4-EUA-T03 ${name}: 印が「最大予測震度」の字と同じ行に収まり、右端がそろう`;
    if (FONT_DIR == null) { results.push({ id, status: "Record", detail: `代わりの書体なので確かめにならない ${JSON.stringify(value)}` }); continue; }
    check(id, value != null && value.text === text && value.label === "最大予測震度" && Math.abs(value.middle) <= 1 && value.before >= 10 && (operation === "training" ? value.after != null && Math.abs(value.after - 10) <= 0.5 : value.after == null)
      && Math.abs(value.end) <= 0.5 && Math.abs(value.height - 37.5) < 0.1 && value.border === "dashed" && (count === 1 ? value.area == null : Math.abs(value.area - 42.5) < 0.1) && await probe(fits), JSON.stringify(value));
  }

  // P4-CCD-T04（P4-CCD-AC02）: 訓練の取消 1 枚の低い形。震源 1 行と文 2 行で 238（表の計算。画面の実測から作らない）
  sequence += 1;
  server.publishWire(eewSnapshot(sequence, [{ ...cancelled(0), operation: "training" }], 0), true);
  const lowPainted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
  const low = lowPainted ? await probe(`(() => { const card = document.querySelector("#cards-middle .fx-eewc.is-cancel"), chip = card?.querySelector(".fx-int.is-low"); if (chip == null) return null;
    const row = chip.closest(".row"), c = card.getBoundingClientRect(), k = chip.getBoundingClientRect(), t = row.querySelector(".fx-eew-train").getBoundingClientRect(), range = document.createRange();
    range.selectNodeContents(row.querySelector(".fx-eew-title")); const title = range.getBoundingClientRect(), right = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
    return { card: [c.left, c.top, c.width, c.height], sum: [...card.querySelectorAll(".row")].reduce((total, r) => total + r.getBoundingClientRect().height, 0), chip: [k.width, k.height], gap: title.left - k.right, before: t.left - title.right, end: t.right - right,
      middles: [title, t].map((r) => (r.top + r.bottom - k.top - k.bottom) / 2), inside: [...card.querySelectorAll(".row span")].every((s) => { const r = s.getBoundingClientRect(); return r.left >= c.left && r.right <= right + 0.5; }) }; })()`) : null;
  const lowId = "P4-CCD-T04 訓練の取消 1 枚の低い形: 行の高さの和がカードの高さで、「取消」・見出し・「訓練」が 1 行に収まり、字が箱からはみ出さない";
  if (FONT_DIR == null) results.push({ id: lowId, status: "Record", detail: `代わりの書体なので確かめにならない ${JSON.stringify(low)}` });
  else check(lowId, low != null && JSON.stringify(low.card) === "[1340,40,540,238]" && Math.abs(low.sum - 238) < 0.1 && Math.abs(low.chip[0] - 81.6) <= 0.5 && Math.abs(low.chip[1] - 37.5) < 0.1 && Math.abs(low.gap - 10) <= 0.5
    && low.before >= 10 && Math.abs(low.end) <= 0.5 && low.middles.every((value) => Math.abs(value) <= 1) && low.inside && await probe(fits), JSON.stringify(low));

  // P4-CCD-RES-01: 低い形のいちばん高い 1 枚（震源 2 行・文 3 行で 313）。震源と文は「…」で切れ、2 つの時刻の行が残る
  sequence += 1;
  server.publishWire(eewSnapshot(sequence, [eewCard(0, { ...FIELDS.hypo(full(LIMIT.hypo, "震")), ...FIELDS.cancel(full(LIMIT.cancel, "取"), 1) })], 0), true);
  const tallPainted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
  const tall = tallPainted ? { read: await probe(limitRead), ...await probe(`(() => { const card = document.querySelector("#cards-middle .fx-eewc.is-cancel"); if (card == null) return null;
    return { height: card.getBoundingClientRect().height, lines: [".fx-eew-line .fx-eewc-b", ".fx-eew-text > span"].map((name) => { const value = card.querySelector(name).textContent; return [value.split("\\n").length, value.endsWith("…")]; }), times: card.querySelector(".fx-eew-times").textContent }; })()`) } : null;
  check("P4-CCD-RES-01 低い形の上限（震源 64 字・文 64 字）: 高さ 313、震源 2 行と文 3 行が「…」で切れ、字が行に収まり、時刻の行が残る", tall != null && tall.height === 313 && JSON.stringify(tall.lines) === "[[2,true],[3,true]]"
    && tall.times === "09:00:10 発表　09:01 取消" && tall.read.length === 1 && tall.read.every((card) => card.over === 0 && Math.abs(card.below) <= 0.5 && card.at && card.wrong.length === 0), JSON.stringify(tall));

  // P4-WCD-T05（P4-WCD-AC02・AC07）: 福井の合成の電文の、市町村等の一覧から作った値。smokeWarning の公開だけ製品の警報のカードを出す（先頭の差し替えの module）。表示スケール 100% と 80% で全部のページを描き、字ごとの矩形と、種別の字の箱の色を読む
  const warnXml = readFileSync(join(repo, "test/fixtures/synthetic_VPWS50_fukui_base.xml"), "utf8"), warnAreas = new Map(), warnNames = new Map(), warnFrom = warnXml.indexOf('<Information type="気象警報・注意報（市町村等）">');
  for (const [item] of warnXml.slice(warnFrom, warnXml.indexOf("</Information>", warnFrom)).matchAll(/<Item>[\s\S]*?<\/Item>/g)) {
    const kinds = [...item.matchAll(/<Kind>\s*<Name>([^<]*)<\/Name>\s*<Code>(\d+)</g)].map(([, name, code]) => { warnNames.set(code, name); return code; }).join(" ");
    for (const [, code] of item.matchAll(/<Area>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)</g)) warnAreas.set(code.slice(0, 2), [...warnAreas.get(code.slice(0, 2)) ?? [], [code, null, kinds]]);
  }
  const warnItems = [...warnAreas].map(([pref, rows]) => ({ k: "weatherCurrent.area", op: "normal", time: "2026-08-30T06:50:00+09:00", facts: [["prefecture", pref]],
    lists: [{ role: "areas", sys: "municipality", rows }, { role: "phenomena", rows: [...warnNames].map(([code, text]) => [code, { text, cut: false }, 1]) }] }));
  const warnRead = `(() => { const wrong = [], tags = {}, cards = [...document.querySelectorAll(".fx-warns")], k = (cards[0]?.getBoundingClientRect().width ?? 540) / 540;
    const box = (of) => { const r = of.getBoundingClientRect(); return { left: r.left / k, right: r.right / k, top: r.top / k, bottom: r.bottom / k }; }, ink = (el) => { const range = document.createRange(); range.selectNodeContents(el); return box(range); };
    for (const card of cards) { const c = box(card), right = c.right - 26;
      const [title, time] = card.querySelector(".fx-warn-head").children; if (ink(time).left - box(title).right < 15.5) wrong.push("見出し " + title.textContent + time.textContent);
      for (const el of card.querySelectorAll(".fx-warn-title > *, .t-sub, .fx-warn-pref, .fx-warn-line > *")) { const r = ink(el), own = box(el), next = el.nextElementSibling;
        if (Math.max(r.right, own.right) > right + 0.5 || r.left < c.left + 25.5) wrong.push("右の余白 " + el.textContent); if (next != null && el.parentElement.matches(".fx-warn-line") && ink(next).left < own.right + 5.5) wrong.push("重なり " + el.textContent + next.textContent); }
      for (const el of card.querySelectorAll(".fx-warn-tag, .fx-warn-level")) { const s = getComputedStyle(el); (tags[el.className] ??= {})[[s.backgroundColor, s.color, s.boxShadow, s.borderRadius, Math.round((box(el).bottom - box(el).top) * 10) / 10].join(" / ")] = true; }
      const mark = card.querySelector(".mark"), rows = [...card.querySelectorAll(".fx-warn-line, .fx-warn-pref")].map((el) => box(el).bottom); if (Math.max(...rows) > (mark == null ? c.bottom - 19.5 : ink(mark).top + 0.5)) wrong.push("ページの字 " + card.textContent.slice(0, 20)); }
    return { k, cards: cards.length, mark: [...(document.querySelector(".fx-warns .mark")?.children ?? [])].map((node) => node.textContent).join(" ").replace("新着あり ", ""), wrong, tags: Object.fromEntries(Object.entries(tags).map(([name, seen]) => [name, Object.keys(seen)])) }; })()`;
  const warnPages = [];
  const putWarn = (scale, items) => { sequence += 1; const base = eewSnapshot(sequence, [], 0), full = (list) => ({ delivery: "full", wire: { items: list } });
    server.publishWire({ ...base, host: { ...HOST, scale }, smokeWarning: true, current: { ...base.current, weatherCurrent: { ...base.current.weatherCurrent, ...full(items) }, landslide: { ...base.current.landslide, ...full([]) } } }, true);
    return until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`); };
  for (const scale of [100, 80]) for (let page = 0, total = 1; page < total; page++) {
    await evaluate(`window.__page.right = ${page}; true`);
    const read = await putWarn(scale, warnItems) ? await probe(warnRead) : null;
    if (page === 0) total = Number(read?.mark?.split("/")[1] ?? 1);
    warnPages.push({ ...read, scale, ok: read != null && read.mark === `${page + 1}/${total}` && read.cards >= 2 && Math.abs(read.k * 100 - scale) < 0.1 });
  }
  await putWarn(100, []); // 出ていない新着の組は、解除の値で外す。残すと、ほかの場面の右の列にも「新着あり」が出る（P4-WNA-AC03 (2)(4)）
  await evaluate(`window.__page.right = 0; true`);
  const warnTags = {}, warnCounts = [100, 80].map((scale) => warnPages.filter((page) => page.scale === scale).length), warnDrawn = warnPages.every((page) => page.ok) && warnCounts[0] === 27 && warnCounts[1] > 1 && warnCounts[1] < 27;
  for (const page of warnPages) for (const [name, seen] of Object.entries(page.tags ?? {})) warnTags[name] = [...new Set([...warnTags[name] ?? [], ...seen])];
  const warnWrong = warnPages.flatMap((page) => (page.wrong ?? []).map((text) => `${page.scale}% ${page.mark} ${text}`)), warnFit = "P4-WCD-T05 100% と 80% の全部のページで、種別の字の箱と名前が重ならず、右の余白に掛からず、見出し・時刻・ページの字が重ならない";
  if (FONT_DIR == null) results.push({ id: warnFit, status: "Record", detail: `代わりの書体なので確かめにならない ${JSON.stringify(warnWrong)}` }); else check(warnFit, warnDrawn && warnWrong.length === 0, JSON.stringify([warnDrawn, warnCounts, warnWrong.slice(0, 12)]));
  // 色は DS の値（lv5 #0c000c・lv2 #fbc629、lv4 #ac2bc4・ink #e9ebf1・line #b1b7c8、lv3 #f54635、ink-muted #acb2c0・ink-dark #000000）。縁は内側の影なので、高さは 37.5 のまま
  const WARN_TAGS = { "fx-warn-level": ["rgb(172, 43, 196) / rgb(233, 235, 241) / none / 3px / 48"], "fx-warn-tag": ["rgb(172, 178, 192) / rgb(0, 0, 0) / none / 3px / 37.5"], "fx-warn-tag lv3": ["rgb(245, 70, 53) / rgb(0, 0, 0) / none / 3px / 37.5"],
    "fx-warn-tag lv4": ["rgb(172, 43, 196) / rgb(233, 235, 241) / rgb(177, 183, 200) 0px 0px 0px 2px inset / 3px / 37.5"], "fx-warn-tag lv5": ["rgb(12, 0, 12) / rgb(251, 198, 41) / rgb(251, 198, 41) 0px 0px 0px 2px inset / 3px / 37.5"] };
  check("P4-WCD-T05 種別の字の箱と「レベル4」の色・縁・角が DS の値で、縁が箱の高さを変えない", JSON.stringify(Object.entries(warnTags).sort()) === JSON.stringify(Object.entries(WARN_TAGS).sort()), JSON.stringify(warnTags));
  // AC07 (3): 折りの関数 lines が、実の幅より狭い置き場に 1 行で入ると見積もる名前が無い（0.05px は画面の丸め）
  const nameTables = readFileSync(join(modules, "area-names.js"), "utf8"), cityNames = [...new Set(["weatherCity", "floodCity"].flatMap((table) => [...new RegExp(`\\b${table}: \\{([^}]*)\\}`).exec(nameTables)[1].matchAll(/: ?"([^"]+)"/g)].map(([, name]) => name)))];
  const warnWidths = await evaluate(`(async () => { const { lines } = await import("/display/eew-cards.js"), { areaName } = await import("/display/area-names.js"), { LAYOUT } = await import("/display/tokens.js"), ctx = document.createElement("canvas").getContext("2d");
    const width = (text, size, weight) => { ctx.font = weight + " 100px 'BIZ UDPGothic'"; return (ctx.measureText(text).width + [...text].length * LAYOUT.letterSpacing * 100) * size / 100; };
    const names = ${JSON.stringify(cityNames)};
    const tags = ["レベル5大雨", "レベル5高潮", "レベル5土砂災害", "レベル4大雨", "レベル4高潮", "レベル4土砂災害", "レベル3大雨", "レベル3高潮", "レベル3土砂災害", "暴風雪", "暴風", "大雪", "波浪", "大雨", "種別不明"];
    const read = [...names.map((text) => [text, 400]), ...tags.map((text) => [text, 700])].map(([text, weight]) => ({ text, weight, real: width(text, 30, weight) }));
    const W = LAYOUT.warningCard, head = (level, title, time) => (level ? W.level.w + W.level.gap : 0) + width(title, 40, 700) + 16 + width(time, 30, 400);
    return { names: names.length, short: read.filter((item) => lines(item.text, 30, item.real - 0.05, item.weight).length === 1), widest: Math.max(...read.map((item) => item.real)), heads: [head(true, "危険警報", "23:59"), head(true, "危険警報", "再取得中"), head(false, "訓練\\u3000危険警報", "23:59"), width("神奈川県（続き）", W.prefText, 700)] }; })()`);
  results.push({ id: "P4-WCD-AC07 (3) 量った幅（px）", status: "Record", detail: JSON.stringify(warnWidths) });
  if (FONT_DIR != null) check("P4-WCD-AC07 (3) 市町村の名前と種別の字の見積もりが実の幅より小さくなく、見出しの行と「（続き）」が 488px に入る", warnWidths != null && warnWidths.names > 1700 && warnWidths.short.length === 0 && warnWidths.widest <= 488 && warnWidths.heads.every((value) => value <= 488), "上の行の値");

  // P4-RVC-T06（P4-RVC-AC07 (4)）: 実配信の最長の名前の川を、見出しのいちばん幅の広い組（時刻 00:00・再取得中・時刻不明・訓練）で出す。smokeRiver の公開だけ製品の川のカードを出す
  const riverItem = (op, level, time) => ({ id: `${op}${level}`, op, title: null, time, k: "flood.event", facts: [["areaName", "笹ヶ瀬川水系笹ヶ瀬川・足守川"]], special: { kind: "floodSeries", overflow: true },
    lists: [{ role: "kinds", label: null, facts: [["level", level]], rows: [] }, { role: "inundation", cols: ["prefecture", "city"], rows: ["岡山市北区", "岡山市南区", "倉敷市", "総社市", "早島町"].map((city) => ["1", "", "岡山県", { text: city, cut: false }]), omitted: 2 }] });
  const putRiver = (scale, time, state, levels = [5, 4, 3]) => { sequence += 1; const base = eewSnapshot(sequence, [], 0), full = (items) => ({ delivery: "full", wire: { items } }), running = state === "running";
    server.publishWire({ ...base, host: { ...HOST, scale }, smokeWarning: true, smokeRiver: true, ...(running ? { recovery: { progress: [{ unit: "U-R", state }] } } : {}), current: { ...base.current, weatherCurrent: { ...base.current.weatherCurrent, ...full([]) }, landslide: { ...base.current.landslide, ...full([]) },
      flood: { ...base.current.flood, items: [{ confirmation: { state: running ? "partial" : "confirmed" } }], ...full([...levels.map((level) => riverItem("normal", level, time)), riverItem("training", 5, time)]) } } }, true);
    return until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`); };
  // 高さ: どの字も 1 行に収まり、行の中身が宣言した高さを越えない。府県の名前と市町村は間を空けずに続くので、「重なり」は見ない
  const riverRead = `(() => { const read = ${warnRead}, wrong = read.wrong.filter((text) => !text.startsWith("重なり")), high = [...document.querySelectorAll(".fx-warns .fx-warn-title > *, .fx-warns .t-sub, .fx-warns .fx-warn-pref, .fx-warns .fx-warn-line > *")].filter((el) => { const range = document.createRange(); range.selectNodeContents(el); return range.getClientRects().length !== 1; }).map((el) => el.textContent);
    const over = [...document.querySelectorAll(".fx-warns .row")].filter((row) => row.scrollHeight > row.clientHeight + 1).map((row) => row.textContent), boxes = [...document.querySelectorAll(".fx-warn-level")].map((el) => Math.round(el.getBoundingClientRect().width / read.k));
    return { ...read, wrong, high, over, boxes, heads: [...document.querySelectorAll(".fx-warn-head")].map((el) => el.textContent), names: [...document.querySelectorAll(".fx-warn-pref")].map((el) => el.textContent), small: [...document.querySelectorAll(".fx-warn-line > *")].map((el) => el.textContent.trim()) }; })()`;
  const riverPages = [];
  for (const scale of [100, 80]) for (const [word, time, state] of [["00:00", "2026-06-03T00:00:00+09:00", ""], ["再取得中", "2026-06-03T00:00:00+09:00", "running"], ["時刻不明", null, ""]]) for (let page = 0, total = 1; page < total; page++) {
    await evaluate(`window.__page.right = ${page}; true`);
    const read = await putRiver(scale, time, state) ? await probe(riverRead) : null;
    if (page === 0) total = Number(read?.mark?.split("/")[1] ?? 1);
    riverPages.push({ ...read, scale, word });
  }
  // 訓練のカードは、通常のカードが 1 ページに収まる列にはページを足して出さない（P4-RYD-D-DRILL-PAGE）ので、訓練だけの場面で見る
  const riverDrills = [];
  for (const scale of [100, 80]) { await evaluate(`window.__page.right = 0; true`); riverDrills.push({ ...(await putRiver(scale, "2026-06-03T00:00:00+09:00", "", []) ? await probe(riverRead) : null), scale, word: "訓練" }); }
  await evaluate(`window.__page.right = 0; true`);
  // P4-RVA-AC03 (1)(2): main.ts が川の判定を通し、右の列の並びへ渡す所。1 ページ目を出している列に、後ろのページのレベル3の川が後から届く。替わる前のページの川がまだ明るいと順番待ちへ戻るので、番号の前に「新着あり」が付く事が在る。late はレベル3のカードの字の行ごとの、明るいか
  const lateRead = `[[...document.querySelectorAll(".mark.last > *")].map((node) => node.textContent).join(" "), [...document.querySelectorAll(".fx-warns")].filter((card) => card.querySelector(".fx-warn-head")?.textContent.startsWith("レベル3")).flatMap((card) => [...card.querySelectorAll(".fx-warn-line")].map((node) => node.closest(".fx-warn-row.is-lit") != null))]`;
  const lateRiver = []; for (const levels of [[5, 4], [5, 4, 3]]) lateRiver.push(await putRiver(100, "2026-06-03T00:00:00+09:00", "", levels) ? await evaluate(lateRead) : null);
  check("P4-RVA-AC03 後から届いたレベル3の川のページへ、描いた最初の画面で替わり、その川の行が明るい", /^$|(?:^| )1\/\d+$/.test(lateRiver[0]?.[0]) && lateRiver[0][1].length === 0 && /(?:^| )[2-9]\/\d+$/.test(lateRiver[1]?.[0]) && lateRiver[1][1].length > 0 && lateRiver[1][1].every(Boolean), JSON.stringify(lateRiver));
  // 出ていない川の新着は、川の無い値で外す。この先の場面の洪水は全体を読めない値なので、外さないと、右の列に「新着あり」が残る（P4-RVA-AC02 (2)(3)）
  sequence += 1; { const base = eewSnapshot(sequence, [], 0); server.publishWire({ ...base, current: { ...base.current, flood: { ...base.current.flood, delivery: "full", wire: { items: [] } } } }, true); } await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`);
  // 先に、最長の名前が大きいカード（川の名前）と小さいカード（字の行）の両方に縮まずに在る事と、訓練の見出しが在る事を、倍率ごとに見る
  const RIVER_NAME = "笹ヶ瀬川水系笹ヶ瀬川・足守川", riverNamed = [100, 80].every((scale) => { const own = riverPages.filter((page) => page.scale === scale);
    return own.every((page) => Math.abs(page.k * 100 - scale) < 0.1 && page.small?.includes(RIVER_NAME)) && ["00:00", "再取得中", "時刻不明"].every((word) => own.some((page) => page.word === word && page.names?.includes(RIVER_NAME))) && riverDrills.some((page) => page.scale === scale && Math.abs(page.k * 100 - scale) < 0.1 && page.names?.includes(RIVER_NAME) && page.heads?.some((title) => title.startsWith("訓練"))); });
  const riverHeads = (scale, word) => new Set(riverPages.filter((page) => page.scale === scale && page.word === word).flatMap((page) => page.heads ?? [])), riverWrong = [...riverPages, ...riverDrills].flatMap((page) => [...page.wrong ?? ["描けない"], ...page.high ?? [], ...page.over ?? []].map((text) => `${page.scale}% ${page.word} ${text}`));
  const riverShown = riverNamed && [100, 80].every((scale) => ["00:00", "再取得中", "時刻不明"].every((word) => ["特別警報", "レベル5氾濫特別警報", "レベル4氾濫危険警報", "レベル3氾濫警報"].every((title) => riverHeads(scale, word).has(title + word))))
    && riverPages.every((page) => page.boxes?.every((width) => width === 118) && page.names?.every((name) => name === RIVER_NAME || name.endsWith("（続き）"))), riverFit = "P4-RVC-T06 100% と 80% で、川の見出しと最長の名前が 1 行に入り、行が宣言した高さに収まる";
  if (FONT_DIR == null) results.push({ id: riverFit, status: "Record", detail: `代わりの書体なので確かめにならない ${JSON.stringify(riverWrong)}` }); else check(riverFit, riverShown && riverWrong.length === 0, JSON.stringify([riverShown, riverWrong.slice(0, 12)]));
  // P4-HRC-T04（P4-HRC-AC02）: 2025-09-05 の静岡県の 5 通の字（実配信）に、折れる場所・折れる雨量・幅の広い時刻の 1 通（合成）と、読めない 1 通（合成）、訓練の 1 枚の場面を足す。smokeRain の公開だけ製品の大雨のカードを出す
  const RAIN_TEXTS = [["13:46", "１３時３０分静岡県で記録的短時間大雨\n牧之原市付近で１２０ミリ以上"], ["13:28", "１３時２０分静岡県で記録的短時間大雨\n島田市付近で１２０ミリ以上\n焼津市付近で約１１０ミリ\n藤枝市付近で約１１０ミリ"], ["13:18", "１３時１０分静岡県で記録的短時間大雨\n吉田町付近で約１１０ミリ"],
    ["13:09", "１３時静岡県で記録的短時間大雨\n掛川市付近で約１２０ミリ\n牧之原市付近で約１２０ミリ\n掛川市粟ヶ岳で１１２ミリ\n島田市付近で約１１０ミリ"], ["13:05", "１３時静岡県で記録的短時間大雨\n菊川牧之原で１１４ミリ"], ["00:00", "００時静岡県で記録的短時間大雨\nいちき串木野市付近で約２００ミリ以上"], ["00:00", "２２時静岡県で記録的短時間大雨\n菊池市付近で１２０ミリ以上\n長洲町から和水町にかけて約１１０ミリ"]];
  const rainItem = (op, [at, headline], n) => ({ id: `${op}${n}`, op, time: `2025-09-05T${at}:00+09:00`, k: "briefing.current", facts: [["headType", "VPOA50"]], lists: [{ role: "areas", facts: [], rows: [["220000", "静岡県"]] }], texts: [["headline", headline]] });
  const putRain = (scale, items, running) => { sequence += 1; const base = eewSnapshot(sequence, [], 0), { briefing } = base.current;
    server.publishWire({ ...base, host: { ...HOST, scale }, smokeRain: true, ...(running ? { recovery: { progress: [{ unit: briefing.unit, state: "running" }] } } : {}), current: { ...base.current, briefing: { ...briefing, items: [{ confirmation: { state: running ? "partial" : "confirmed" } }], delivery: "full", wire: { items } } } }, true);
    return until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`); };
  // 空の欄（折れた 2 行目の左右）は見ない。3 つの欄は、字の左右の端で重なりを見る
  const rainRead = `(() => { const read = ${warnRead}, ink = (el) => { const range = document.createRange(); range.selectNodeContents(el); return [...range.getClientRects()].filter((rect) => rect.width > 0); }, wrong = read.wrong.filter((text) => !text.startsWith("重なり") && text !== "右の余白 ");
    const high = [...document.querySelectorAll(".fx-warns .fx-warn-title > *, .fx-warns .t-sub, .fx-warns .fx-warn-pref, .fx-warns .fx-warn-line > *")].filter((el) => el.textContent !== "" && ink(el).length !== 1).map((el) => el.textContent), over = [...document.querySelectorAll(".fx-warns .row")].filter((row) => row.scrollHeight > row.clientHeight + 1).map((row) => row.textContent);
    const lines = [...document.querySelectorAll(".fx-warn-line.is-rain")], close = lines.filter((line) => { const own = [...line.children].filter((el) => el.textContent !== "").map((el) => ink(el)[0]); return own.some((rect, i) => i > 0 && rect.left < own[i - 1].right + 1); }).map((line) => line.textContent);
    return { ...read, wrong: [...wrong, ...high, ...over, ...close], heads: [...document.querySelectorAll(".fx-warn-head")].map((el) => el.textContent), rows: lines.map((line) => [...line.children].map((el) => el.textContent).join("|")) }; })()`;
  const rainPages = [], RAIN_ITEMS = RAIN_TEXTS.map((item, n) => rainItem("normal", item, n));
  // 訓練は、川と同じ理由で、訓練だけの場面で見る
  for (const scale of [100, 80]) for (const running of [false, true]) for (const items of [RAIN_ITEMS, [rainItem("training", ["00:00", RAIN_TEXTS[0][1]], 0)]]) for (let page = 0, total = 1; page < total; page++) {
    await evaluate(`window.__page.right = ${page}; true`);
    const read = await putRain(scale, items, running) ? await probe(rainRead) : null;
    if (page === 0) total = Number(read?.mark?.split("/")[1] ?? 1);
    rainPages.push({ ...read, scale, running });
  }
  await putRain(100, [], false); // 出ていない新着の組を外す。残すと、ほかの場面の右の列にも「新着あり」が出る
  await evaluate(`window.__page.right = 0; true`);
  const rainShown = [100, 80].every((scale) => [false, true].every((running) => { const own = rainPages.filter((page) => page.scale === scale && page.running === running), heads = own.flatMap((page) => page.heads ?? []), rows = own.flatMap((page) => page.rows ?? []);
    return own.every((page) => Math.abs(page.k * 100 - scale) < 0.1) && heads.includes(`記録的短時間大雨${running ? "再取得中" : "13:46"}`) && heads.includes("訓練\u3000記録的短時間大雨00:00") && ["120ミリ以上|牧之原市付近|13:30", "112ミリ|掛川市粟ヶ岳|13:00", "114ミリ|菊川牧之原|13:00", "約200ミリ|いちき串木野|00:00"].every((row) => rows.includes(row)); }));
  const rainWrong = rainPages.flatMap((page) => (page.wrong ?? ["描けない"]).map((text) => `${page.scale}% ${text}`)), rainFit = "P4-HRC-T04 100% と 80% で、大雨の雨量・場所・時刻の欄が重ならず、見出しと時刻が並び、行が宣言した高さに収まる";
  if (FONT_DIR == null) results.push({ id: rainFit, status: "Record", detail: `代わりの書体なので確かめにならない ${JSON.stringify(rainWrong)}` }); else check(rainFit, rainShown && rainWrong.length === 0, JSON.stringify([rainShown, rainWrong.slice(0, 12)]));
  // P4-VCC-T05（P4-VCC-AC02・AC03・AC04）: 24 時間の境、日本時間の 0 時、長い名前と日付。前の場面までの火山の値は読めない値なので、初めて読めた火山は新しい（P4-VCC-AC06 (3)）。境の場面は、明るさが消えてから読む
  const volcanoItem = (id, name, code, kind, time, words = null) => ({ id, op: "normal", k: "volcano.alert", title: null, time, marks: [], unread: false, warned: { land: [Date.parse(time), Date.parse(time)] }, texts: words == null ? [] : [["prevention", words]],
    facts: Object.entries({ volcanoCode: id, volcanoName: name, "landKind.code": code, "landKind.name": kind, "landKind.condition": "発表", "marineKind.code": null, "marineKind.name": null, "marineKind.condition": null, marineUnconfirmed: false, marineUnread: false, truncated: false }),
    lists: words == null ? [] : [{ role: "municipalities", omitted: 0, rows: [["1042500", null]] }] });
  const putVolcano = (scale, items, warned = [], running = false) => { sequence += 1; const base = eewSnapshot(sequence, [], 0), full = (list) => ({ delivery: "full", wire: { items: list } });
    server.publishWire({ ...base, host: { ...HOST, scale }, smokeWarning: true, smokeVolcano: true, ...(running ? { recovery: { progress: [{ unit: "U-V", state: "running" }] } } : {}), current: { ...base.current, weatherCurrent: { ...base.current.weatherCurrent, ...full(warned) }, landslide: { ...base.current.landslide, ...full([]) }, volcano: { ...base.current.volcano, ...(running ? { items: [{ confirmation: { state: "partial", confirmedAt: null } }] } : {}), ...full(items) } } }, true);
    return until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`); };
  const volcanoNow = (ms) => evaluate(`window.__now = ${ms}; true`), volcanoTick = async (ms) => { await evaluate(`window.__now = ${ms}; window.__lastTimeout.run(); true`); await sleep(200); };
  const volcanoFade = async () => { await evaluate(`(() => { window.__paging = true; for (let i = 0; i < 20; i++) window.__lastTimeout.run(); window.__paging = false; })()`); await sleep(200); }, volcanoFirst = [];
  const volcanoCardsNow = () => probe(`({ cards: [...document.querySelectorAll(".fx-warns")].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((card) => [card.querySelector(".fx-warn-title").textContent, [...card.querySelectorAll(".fx-warn-line, .fx-warn-head .t-sub")].map((el) => el.textContent.trim())]), lit: [...document.querySelectorAll(".fx-warns")].filter((card) => card.querySelector(".fx-volcano-name") != null).flatMap((card) => [...card.querySelectorAll(".is-lit")]).length })`);
  const STORM = { k: "weatherCurrent.area", op: "normal", time: "2026-06-02T08:00:00+09:00", facts: [["prefecture", "13"]], lists: [{ role: "areas", sys: "municipality", rows: [["1336100", null, "05"]] }, { role: "phenomena", rows: [["05", { text: "暴風警報", cut: false }, 1]] }] }, volcanoEdge = Date.parse("2026-06-03T08:29:31+09:00"), volcanoSteps = [];
  for (const scale of [100, 80]) {
    await volcanoNow(volcanoEdge - 500); const drawn = await putVolcano(scale, [volcanoItem("306", "浅間山", "13", "レベル３（入山規制）", "2026-06-02T08:29:31+09:00", "火口の近くでは、警戒してください。")], [STORM]); volcanoFirst.push((await volcanoCardsNow()).lit); await volcanoFade(); const before = await volcanoCardsNow(); await volcanoTick(volcanoEdge + 20); const past = await volcanoCardsNow(); await volcanoTick(volcanoEdge - 400); volcanoSteps.push([drawn, before, past, JSON.stringify(await volcanoCardsNow()) === JSON.stringify(before)]); // 時計が戻ると元の形
  }
  const AGED = [true, { cards: [["火口周辺警報", ["浅間山6/2", "火口の近くでは、警戒してください。", "群馬県　嬬恋村"]], ["警報", ["08:00", "暴風　大島町"]]], lit: 0 }, { cards: [["警報", ["08:00", "暴風　大島町"]], ["火口周辺警報", ["浅間山6/2"]]], lit: 0 }, true];
  check("P4-VCC-T05 24 時間の境を過ぎた 1 秒の処理で、電文も分の変わり目も無しに 1 行になり、「警報」の後ろへ移り、明るくならない。時計が戻ると元の形に戻る", JSON.stringify(volcanoSteps) === JSON.stringify([AGED, AGED]), JSON.stringify(volcanoSteps));
  const midnight = Date.parse("2026-05-15T00:00:00+09:00"), volcanoDays = [], volcanoLit = [], DAYS = (word) => [["特別警報", [word, "噴火警報　箱根山"]], ["噴火警報（居住地域）", [`箱根山${word}`]], ["火口周辺警報", [`阿蘇山${word}`]]];
  for (const scale of [100, 80]) {
    await volcanoNow(midnight - 500); await putVolcano(scale, [volcanoItem("315", "箱根山", "15", "レベル５（避難）", "2026-05-14T17:30:00+09:00"), volcanoItem("503", "阿蘇山", "12", "レベル２（火口周辺規制）", "2026-05-14T17:30:00+09:00")]);
    const before = await volcanoCardsNow(); await volcanoTick(midnight + 20); volcanoDays.push(before.cards, (await volcanoCardsNow()).cards); volcanoLit.push(before.lit);
  }
  check("P4-VCC-T05 同じ値のまま日本時間の 0 時を越えると、火山の行と小さいカードの両方が「5/14」になる", JSON.stringify(volcanoDays) === JSON.stringify([DAYS("17:30"), DAYS("5/14"), DAYS("17:30"), DAYS("5/14")]), JSON.stringify(volcanoDays));
  check("P4-VCC-T05 後から来た 2 つの火山の行だけが明るい。読めない値の後に初めて読めた火山は、字の 3 行が全部明るい", volcanoLit[0] === 2 && volcanoFirst[0] === 3, JSON.stringify([volcanoLit, volcanoFirst]));
  // 名前・日付・範囲の文・小見出しの箱が、それぞれ 1 行で、重ならず、カードと行の外に出ない。見出しは、続きのページの見出し（ほかのカードと同じ行）と同じ場所に在る
  const volcanoRead = `(() => { const card = [...document.querySelectorAll(".fx-warns")].find((item) => item.textContent.includes("火口周辺警報")); if (card == null) return null; const c = card.getBoundingClientRect(), k = c.width / 540, wrong = [], ink = (el) => { const range = document.createRange(); range.selectNodeContents(el); return range; };
    for (const el of card.querySelectorAll(".fx-warn-title:not(:has(*)), .fx-warn-title > *, .t-sub, .fx-volcano-sub > *, .fx-warn-line > *")) { const range = ink(el), r = range.getBoundingClientRect(), next = el.nextElementSibling; if (range.getClientRects().length !== 1) wrong.push("折れ " + el.textContent); if (r.left < c.left + 25.5 * k || r.right > c.right - 25.5 * k) wrong.push("外 " + el.textContent);
      if (next != null && ink(next).getBoundingClientRect().left < r.right + 7.5 * k) wrong.push("重なり " + el.textContent + next.textContent); }
    for (const row of card.querySelectorAll(".row")) if (row.scrollHeight > row.clientHeight + 1) wrong.push("高さ " + row.textContent);
    const title = ink(card.querySelector(".fx-warn-title > *") ?? card.querySelector(".fx-warn-title")).getBoundingClientRect(), sub = card.querySelector(".fx-volcano-sub").getBoundingClientRect();
    return { k: Math.round(k * 100), wrong, head: [title.left - c.left, title.top - c.top, sub.top - c.top, sub.height].map((n) => Math.round(n / k * 10) / 10), title: card.querySelector(".fx-warn-title").textContent, again: card.querySelector(".fx-warn-head, .fx-volcano-head").textContent.endsWith("再取得中"), names: [...card.querySelectorAll(".fx-volcano-name")].map((el) => el.textContent), levels: [...card.querySelectorAll(".fx-volcano-level")].map((el) => [el.textContent, getComputedStyle(el).backgroundColor, getComputedStyle(el).color].join(" ")) }; })()`;
  const LONG_NAMES = [["801", "草津白根山（白根山（湯釜付近））", "12-30T12:30"], ["802", "霧島山（えびの高原（硫黄山）周辺）", "12-31T23:59"], ["803", "薩摩硫黄島", "12-30T10:10"]], volcanoPages = [];
  await volcanoNow(Date.parse("2026-12-31T23:59:30+09:00"));
  for (const scale of [100, 80]) for (const page of [0, 1]) {
    await evaluate(`window.__page.right = ${page}; true`);
    const drawn = await putVolcano(scale, [...LONG_NAMES.map(([id, name, time]) => volcanoItem(id, name, "13", "レベル３（入山規制）", `2026-${time}:00+09:00`, "山頂火口から概ね４ｋｍの範囲では、弾道を描いて飛散する大きな噴石や火砕流に警戒してください。")), ...Array.from({ length: 24 }, (_, i) => volcanoItem(String(900 + i), `火山${i}`, "12", "レベル２（火口周辺規制）", "2026-12-20T10:00:00+09:00"))], [], page === 1); // 続きのページは「再取得中」と一緒に読む
    await evaluate(`window.__page.right = ${page}; window.__requestFrame(); true`); await sleep(200); // 新着が替えたページを戻す
    volcanoPages.push(drawn ? await probe(volcanoRead) : null);
  }
  const volcanoWrong = volcanoPages.flatMap((page) => page?.wrong ?? ["描けない"]), volcanoFit = "P4-VCC-T05 100% と 80% で、長い名前と「12/30」「23:59」が重ならず、どの字も 1 行で枠から出ず、行が宣言した高さに収まる";
  const volcanoHeads = volcanoPages.every((page, i) => page?.k === [100, 100, 80, 80][i] && page.title === ["火口周辺警報", "火口周辺警報（続き）"][i % 2] && page.again === (i % 2 === 1) && page.head.every((value, at) => Math.abs(value - volcanoPages[i - i % 2].head[at]) < 0.3));
  const volcanoNames = [0, 2].every((i) => ["23:59", "12/30"].every((word) => volcanoPages[i]?.names.some((name) => name.endsWith(word))) && volcanoPages[i].levels[0] === "レベル3 rgb(255, 165, 31) rgb(0, 0, 0)");
  if (FONT_DIR == null) results.push({ id: volcanoFit, status: "Record", detail: `代わりの書体なので確かめにならない ${JSON.stringify(volcanoWrong)}` }); else check(volcanoFit, volcanoNames && volcanoWrong.length === 0, JSON.stringify([volcanoNames, volcanoWrong.slice(0, 12), volcanoPages.map((page) => page?.names)]));
  check("P4-VCC-T05 1 ページ目の見出しと小見出しが、続きのページと同じ場所に在り、「再取得中」と一緒でも「（続き）」が残る", volcanoHeads, JSON.stringify(volcanoPages.map((page) => [page?.k, page?.title, page?.again, page?.head])));
  await putVolcano(100, []); await evaluate(`delete window.__now; window.__page.right = 0; true`); // 出ていない新着の火山は、無くなった値で外す（上の P4-WCD-T05 と同じ）
  // P4-HAC-T05（P4-HAC-AC01・AC04）: 沼津市（15_18_01_250630_VPWS50 の 6 種）だけの場面、津波注意報（32-39_11_11_250206_VTSE41 の静岡県の字）が同時の場面、「レベル5」と「レベルなし」と折れた注意報の場面。宣言した高さと、字の収まりと、札の色を読む
  const homeRead = `(() => { const card = document.querySelector(".fx-home"); if (card == null) return null; const c = card.getBoundingClientRect(), k = c.width / 540, wrong = [], tags = {};
    const ink = (el) => { const range = document.createRange(); range.selectNodeContents(el); return range.getBoundingClientRect(); };
    for (const row of card.querySelectorAll(".row")) { const box = row.getBoundingClientRect(), inks = [...row.querySelectorAll("span")].filter((el) => el.children.length === 0 && el.textContent !== "").map((el) => [el, ink(el)]);
      for (const [i, [el, r]] of inks.entries()) { if (r.left < c.left + 25.5 * k || r.right > c.right - 25.5 * k || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5) wrong.push("外 " + el.textContent);
        const next = inks[i + 1]; if (next != null && next[1].top < r.bottom - 1 && next[1].left < r.right + 5.5 * k) wrong.push("重なり " + el.textContent + next[0].textContent); } }
    for (const el of card.querySelectorAll(".fx-home-tag, .fx-home-sea")) { const s = getComputedStyle(el), b = el.getBoundingClientRect(); tags[el.className] = [s.backgroundColor, s.color, s.borderTopWidth + " " + (s.borderTopWidth === "0px" ? "" : s.borderTopColor), s.borderRadius, s.fontSize, el.matches(".fx-home-sea") ? "" : Math.round(b.width / k), Math.round(b.height / k * 10) / 10].join(" / "); }
    return { k: Math.round(k * 100), height: Math.round(c.height / k * 10) / 10, top: Math.round(c.top / k), wrong, tags, text: [...card.querySelectorAll(".row")].map((row) => row.textContent).filter((text) => text !== "") }; })()`;
  const homeNames = { "03": "レベル３大雨警報", "05": "暴風警報", "07": "波浪警報", "08": "レベル３高潮警報", "10": "レベル２大雨注意報", "14": "雷注意報", "16": "波浪注意報", "20": "濃霧注意報", "29": "レベル２土砂災害注意報", "33": "レベル５大雨特別警報", "49": "レベル４土砂災害危険警報" };
  const putHome = async (scale, codes, sea) => { sequence += 1; const base = eewSnapshot(sequence, [], 0), full = (items) => ({ delivery: "full", wire: { items, facts: [] } }), today = await evaluate(`new Date(Date.now() + 32400000).toISOString().slice(0, 10)`);
    const item = { k: "weatherCurrent.area", op: "normal", time: "2025-06-30T09:09:00+09:00", facts: [["prefecture", "22"]], lists: [{ role: "areas", sys: "municipality", rows: [["2220300", null, codes]] }, { role: "phenomena", rows: codes.split(" ").map((code) => [code, { text: homeNames[code], cut: false }, 1]) }] };
    const row = (c) => ({ c, k: "advisory", first: { raw: `${today}T15:30:00+09:00`, cond: null }, h: { v: "1", desc: "１ｍ", cut: false } }), forecast = { eventId: "A", operation: "normal", serial: 0, reportTime: `${today}T15:12:00+09:00`, comment: null, unread: false, marks: [], omittedUnkeyed: 0, unknownAreas: 0, dupAreas: 0, ref: { id: "a", rev: "b" }, rows: ["380", "210", "220", "250", "300", "320", "330", "400", "530", "560"].map(row), unkeyed: [] };
    server.publishWire({ ...base, host: { ...HOST, scale, home: { pref: "22", city: "2220300", weather: "2220300", eew: "442", tsunami: ["380"] } }, smokeHome: true, smokeTsunami: sea, current: { ...base.current, weatherCurrent: { ...base.current.weatherCurrent, ...full([item]) }, landslide: { ...base.current.landslide, ...full([]) },
      earthquake: { ...base.current.earthquake, wire: { rows: [], heldRows: 0, daily: [] } }, // 津波も出す場面は、地震のカードも値を読む
      tsunami: { ...base.current.tsunami, wire: { forecasts: sea ? [forecast] : [], omittedEvents: 0, observations: [], omittedObservations: 0, composites: [], closed: [] } } } }, true);
    return await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`) ? await probe(homeRead) : null; };
  const homes = []; for (const [codes, sea] of [["03 05 07 08 14 49", false], ["03 05 07 08 14 49", true], ["33 03 05 10 14 16 20 29", false]]) for (const scale of [100, 80]) homes.push(await putHome(scale, codes, sea));
  await putWarn(100, []); // 出ていない新着の組は、解除の値で外す（上の P4-WCD-T05 と同じ）
  const HOME_TAGS = { "fx-home-tag": "rgb(172, 178, 192) / rgb(0, 0, 0) / 0px  / 3px / 26px / 130 / 48", "fx-home-tag lv2": "rgb(251, 198, 41) / rgb(0, 0, 0) / 0px  / 3px / 30px / 130 / 48", "fx-home-tag lv3": "rgb(245, 70, 53) / rgb(0, 0, 0) / 0px  / 3px / 30px / 130 / 48",
    "fx-home-tag lv4": "rgb(172, 43, 196) / rgb(233, 235, 241) / 2px rgb(177, 183, 200) / 3px / 30px / 130 / 48", "fx-home-tag lv5": "rgb(12, 0, 12) / rgb(251, 198, 41) / 2px rgb(251, 198, 41) / 3px / 30px / 130 / 48", "fx-home-sea is-tsunami-advisory": "rgb(249, 219, 56) / rgb(0, 0, 0) / 0px  / 3px / 30px /  / 47.5" };
  const homeTags = Object.assign({}, ...homes.map((one) => one?.tags));
  check("P4-HAC-T05 「設定した地域」のカードの高さが、宣言した値（沼津市 482.5、津波と同時は 100% で 472・80% で 584、レベル5 の場面 400.5）で、列の上の端に在る", JSON.stringify(homes.map((one) => [one?.k, one?.height, one?.top])) === JSON.stringify([[100, 482.5, 40], [80, 482.5, 40], [100, 472, 40], [80, 584, 40], [100, 400.5, 40], [80, 400.5, 40]]), JSON.stringify(homes.map((one) => one && { ...one, tags: 0 })));
  check("P4-HAC-T05 札の色・枠・角・字・大きさが、決めた値", JSON.stringify(Object.entries(homeTags).sort()) === JSON.stringify(Object.entries(HOME_TAGS).sort()), JSON.stringify(homeTags));
  const homeWrong = homes.flatMap((one) => one?.wrong ?? ["描けていない"]), homeFit = "P4-HAC-T05 字がカードと行の外に出ず、隣の字と重ならない";
  if (FONT_DIR == null) results.push({ id: homeFit, status: "Record", detail: `代わりの書体なので確かめにならない ${JSON.stringify(homeWrong)}` }); else check(homeFit, homeWrong.length === 0, JSON.stringify(homeWrong));

  // P4-QCD-T04（P4-QCD-AC01・AC07）: 能登の 2024-01-01 20:30 の先頭 55 行に当たる手製の値。ふつうの形と、残りが 344.5px の圧縮の形。津波の予報は区域の first が欠けていて津波のカードを作れないので、「津波情報あり」が残り、その字の幅も見る（P4-CHT-AC03）
  const QUAKES = [["石川県能登地方", "3.5", "+0", 2, "0211"], [null, null, null, 3, null], ["佐渡付近", "4.1", "-10000", 3, "0211"], ["能登半島沖", "3.6", "-10000", 4, "0211", 1], ["石川県能登地方", "7.6", "+0", 9, "0211", 4], ["石川県能登地方", "6.1", "-10000", 6, "0211", 2]];
  const quakeRows = Array.from({ length: 55 }, (_, i) => { const [hypo, mag, depth, maxInt, code, maxLg = null] = QUAKES[i % QUAKES.length], origin = new Date(Date.UTC(2024, 0, 1, 20, 25 - 3 * i)).toISOString().replace("Z", "+09:00");
    const value = (v) => (v == null ? null : { v, desc: null, cut: false });
    return { eventId: `q${i}`, operation: "normal", origin, reportTime: origin, hypo: hypo == null ? null : { text: hypo, cut: false }, mag: value(mag), depth: value(depth), depthBound: null, maxInt, cancelled: false, overseas: false, maxLg, tsunami: null,
      strongest: hypo == null ? ["390"] : [], omittedStrongest: 0, tsunamiCodes: code == null ? [] : [code], omittedTsunamiCodes: 0, marks: [], unknownAreas: 0, ref: { id: `q${i}`, rev: null } }; });
  const quakeSnapshot = (beside) => { const base = snapshot(sequence, []), { tsunami, earthquake } = base.current;
    return { ...base, recovery: { progress: null }, smokeQuake: { now: Date.parse("2024-01-01T20:30:30+09:00"), beside }, current: { ...base.current,
      tsunami: { ...tsunami, items: [{ confirmation: { state: "confirmed", confirmedAt: null } }], wire: { forecasts: [{ operation: "normal", unknownAreas: 0, rows: [{ c: "360", k: "warning" }], unkeyed: [] }], omittedEvents: 0 } },
      earthquake: { ...earthquake, wire: { rows: quakeRows, heldRows: 58, daily: [{ operation: "normal", count: 58, droppedOld: 0 }] } } } }; };
  // 字ごとの矩形（箱でなく描いた字）。right はカードの枠と右の余白の内側。同じ高さに並ぶ字の間は 12px（見出し）か 16px（行）
  const quakeRead = `(() => { const card = document.querySelector(".fx-quakes"); if (card == null) return null; const c = card.getBoundingClientRect(), right = c.right - 26;
    const ink = (el) => { const range = document.createRange(); range.selectNodeContents(el); return range.getBoundingClientRect(); };
    const rows = [...card.querySelectorAll(".row")].map((row) => { const box = row.getBoundingClientRect(), leaves = [...row.querySelectorAll("span")].filter((el) => el.childElementCount === 0 && el.textContent !== "").map((el) => ({ text: el.textContent, ...ink(el).toJSON() }));
      const wrong = leaves.filter((r) => r.left < c.left + 25.5 || r.right > right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5).map((r) => r.text);
      const close = leaves.slice(1).filter((r, i) => r.top < leaves[i].bottom - 1 && r.left - leaves[i].right < 11.5).map((r) => r.text);
      return { texts: leaves.map((r) => r.text), wrong, close }; });
    return { height: c.height, bottom: Math.max(...[...card.querySelectorAll(".row")].map((r) => r.getBoundingClientRect().bottom)) - c.bottom, small: card.querySelectorAll(".fx-int.is-xs").length, head: rows[0].texts, bad: rows.filter((r) => r.wrong.length + r.close.length > 0), rows: rows.length - 1 }; })()`;
  for (const [name, beside, small] of [["ふつうの形", 0, false], ["圧縮の形", 541.5, true]]) {
    sequence += 1;
    server.publishWire(quakeSnapshot(beside), true);
    const painted = await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`), read = painted ? await probe(quakeRead) : null;
    const id = `P4-QCD-T04 ${name}: 見出しの字・「1/5」・件数がこの順に並び、字が自分の行とカードの右の余白に掛からず、隣の字と重ならない`;
    if (FONT_DIR == null) results.push({ id, status: "Record", detail: `代わりの書体なので確かめにならない ${JSON.stringify(read)}` });
    else check(id, read != null && JSON.stringify(read.head) === JSON.stringify(["地震 24時間", "1/5", "58 件"]) && read.bad.length === 0 && read.rows >= 2 && read.small === (small ? read.rows : 0) && read.bottom <= -19.5, JSON.stringify(read));
  }
  // P4-QCD-AC07 (4)(5): 字の幅。震央地名はコード表（シート 41）の全部
  process.env.FLEQ_JMA_CODES = join(repo, JSON.parse(readFileSync(join(repo, "reconstruction/assets/gis/manifest.json"), "utf8")).knownCodes.source.inputPath);
  const placeNames = (await import("../../tools/telegram-gen/telegram-gen.mjs")).choices("VXSE53").places.map(({ name }) => name);
  // 折った行の数は、製品のカードの行から読む（折りの決まりを smoke に写さない）。幅はどれも字の間を足した値（canvas の measureText は CSS の字の間を含まない）
  const nameBase = quakeSnapshot(0), nameSnapshot = { ...nameBase, current: { ...nameBase.current, earthquake: { ...nameBase.current.earthquake, wire: { ...nameBase.current.earthquake.wire, rows: [...placeNames, "震源は調査中です"].map((name, i) => ({ ...quakeRows[0], eventId: `n${i}`, hypo: { text: name, cut: false } })) } } } };
  const quakeWidths = await evaluate(`(async () => { const { quakeCards } = await import("/display/quake-cards.js"), { LAYOUT } = await import("/display/tokens.js"), ctx = document.createElement("canvas").getContext("2d");
    const width = (text, size, weight) => { ctx.font = weight + " 100px 'BIZ UDPGothic'"; return Math.round((ctx.measureText(text).width + [...text].length * LAYOUT.letterSpacing * 100) * size) / 100; };
    const declared = LAYOUT.quakeCard.time + 5 * LAYOUT.letterSpacing * 30, time = Math.max(...Array.from({ length: 1440 }, (_, i) => width(String(Math.floor(i / 60)).padStart(2, "0") + ":" + String(i % 60).padStart(2, "0"), 30, 400)));
    // 名前ごとに、実の幅が入るのに折った物と、入らないのに 1 行にした物
    const made = quakeCards(${JSON.stringify(nameSnapshot)}, 0)[0]();
    const names = [["ふつう", 32, 376], ["圧縮", 30, 392 - declared]].map(([form, size, room], k) => { const read = made.forms[k].body.map((row) => { const drawn = row.texts.at(-1).texts[0].text, name = drawn.replaceAll("\\n", ""); return { name, real: width(name, size, 700), rows: drawn.split("\\n").length }; });
      return { form, room, widest: Math.max(...read.map((item) => item.real)), over: read.filter((item) => item.real > room), folded: read.filter((item) => item.rows > 1 && item.real <= room), missed: read.filter((item) => item.rows === 1 && item.real > room) }; });
    const asked = Object.fromEntries(["山梨県東部・富士五湖", "熊本県天草・芦北地方", "カムチャツカ半島付近", "ニュージーランド付近", "震源は調査中です"].map((name) => [name, [width(name, 32, 700), width(name, 30, 700)]]));
    const sub = { "20:02": width("20:02", 30, 400), "M7.4 深さ 50km": width("M7.4 深さ 50km", 30, 400), "M9.9 深さ 700km 以上": width("M9.9 深さ 700km 以上", 30, 400), "津波の心配はありません": width("津波の心配はありません", 30, 400) };
    const head = { "地震 24時間": width("地震 24時間", 40, 700), "5/5": width("5/5", 30, 400), "2048 件": width("2048 件", 30, 400) };
    const chips = Object.fromEntries([["まだ", 30, 58], ["不明", 30, 58], ["遠地", 30, 58], ["取消", 32, 64]].map(([text, size, room]) => [text, { real: width(text, size, 700), room }]));
    return { places: ${placeNames.length}, time, declared, names, asked, sub, head, chips }; })()`);
  const quakeSum = (values) => Object.values(values).reduce((total, value) => total + value, 0);
  results.push({ id: "P4-QCD-AC07 (4)(5) 量った幅（px）。chips は小さい震度の箱の字と、枠の線の内側の幅", status: "Record", detail: JSON.stringify(quakeWidths) });
  if (FONT_DIR != null) check("P4-QCD-AC07 (3)(4) 実の幅が入る震央地名は折らず、入らない名前は折る。時刻・2 行目・見出しの字が置き場に入る", quakeWidths != null && quakeWidths.places === 343 && quakeWidths.time <= quakeWidths.declared && quakeWidths.names.every((item) => item.folded.length + item.missed.length === 0)
    && quakeWidths.sub["M7.4 深さ 50km"] + 16 + quakeWidths.time <= 376 && quakeWidths.sub["M9.9 深さ 700km 以上"] <= 376 && quakeWidths.sub["津波の心配はありません"] <= 376 && quakeSum(quakeWidths.head) + 24 <= 488, "上の行の値");

  // P4-SCF-T05（P4-SCF-AC04・AC05）: 作れないカードと緊急地震速報のカードがある公開を 3 回。緊急地震速報は続報に替わり、上の中央に 1 行、console の診断は 1 回、外へ出た例外は 0 件
  const warned = [], thrown = [];
  socket.on("message", (raw) => { const { method, params } = JSON.parse(raw.toString());
    if (method === "Runtime.consoleAPICalled" && String(params.args[0]?.value).startsWith("card")) warned.push(params.args[0].value);
    if (method === "Runtime.exceptionThrown") thrown.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text); });
  await send("Runtime.enable");
  const faulty = [];
  for (const serial of [4, 5, 6]) {
    sequence += 1;
    server.publishWire({ ...eewSnapshot(sequence, [eewCard(0, { serial })], 0), smokeFault: true }, true);
    faulty.push(await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`) && await probe(`(() => { const s = document.getElementById("status"); if (s == null) return null; const r = s.getBoundingClientRect();
      return { eew: [...document.querySelectorAll(".fx-eew")].map((c) => /第\\d+報/.exec(c.textContent)?.[0]), text: [...s.children].map((c) => c.textContent), center: Math.abs(r.left + r.width / 2 - 960) < 1, top: r.top, seen: s.contains(document.elementFromPoint(960, r.top + r.height / 2)) }; })()`));
  }
  await send("Runtime.disable");
  check("P4-SCF-T05 作れないカードがあっても緊急地震速報は続報に替わり、上の中央に 1 行、console の診断は 1 回、外へ出た例外は 0 件",
    JSON.stringify(faulty) === JSON.stringify([4, 5, 6].map((serial) => ({ eew: [`第${serial}報`], text: ["表示できない情報があります（試験の情報）"], center: true, top: 40, seen: true })))
      && JSON.stringify(warned) === JSON.stringify(["cardThrew"]) && thrown.length === 0, JSON.stringify({ faulty, warned, thrown }));

  // P4-SN-T05（P4-SN-AC04）: 状態の行の箱。色の期待は DS の値（ink #e9ebf1・ink-dark #000000・surface #141723・ink-muted #acb2c0）を字で書く
  const statusRows = async (values, fault = false) => {
    sequence += 1;
    server.publishWire({ ...snapshot(sequence, ["状態の行"]), ...values, ...(fault ? { smokeFault: true } : {}) }, true);
    if (!await until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`)) return null;
    return probe(`[...document.querySelectorAll("#status > *")].map((node) => { const r = node.getBoundingClientRect(), s = getComputedStyle(node), spans = [...node.children].map((span) => span.getBoundingClientRect());
      return { lines: [...node.children].map((span) => span.textContent), top: r.top, bottom: r.bottom, height: r.height, width: Math.round(r.width * 10) / 10, center: Math.abs(r.left + r.width / 2 - 960) < 0.6,
        inside: spans.every((b, i) => b.left >= r.left && b.right <= r.right && b.top >= r.top && b.bottom <= r.bottom && (i === 0 || b.top >= spans[i - 1].bottom - 0.5)), look: [s.backgroundColor, s.color, s.fontSize, s.fontWeight].join(" ") }; })`);
  };
  const WHITE = "rgb(233, 235, 241) rgb(0, 0, 0) 30px 700", GRAY = "rgb(20, 23, 35) rgb(172, 178, 192) 30px 400";
  const DOWN = { state: "reconnecting", disconnectedAt: 0, lastInputAt: 0 }, UP = { ...DOWN, state: "connected" };
  const hostOf = (failure, lostFrameAt, faults = []) => ({ failure, lostFrameAt, faults }), restartLines = ["緊急地震速報などの処理が止まっています。", "FlEq を起動し直してください"];
  const four = await statusRows({ host: hostOf("network", Date.now(), [{ place: "urgent", kind: "stopped" }]), connection: DOWN, recovery: { eewUnverified: { fromWallMs: Date.now() - 600_000, toWallMs: Date.now() - 300_000 } } }, true);
  check("P4-SN-T05 白 3 行（1 つは 2 行の字）と灰色 1 行は箱が 4 つ、高さ 88・48・48・48、間 16、中央 960、字は箱の中、面と字の色は token のとおり", four != null && four.length === 4 && four[0].top === 40
    && JSON.stringify(four.map((row) => row.height)) === "[88,48,48,48]" && four.every((row, i) => row.center && row.inside && row.look === (i === 3 ? GRAY : WHITE) && (i === 0 || Math.abs(row.top - four[i - 1].bottom - 16) < 0.1))
    && JSON.stringify(four[0].lines) === JSON.stringify(restartLines) && four.slice(1).every((row) => row.lines.length === 1), JSON.stringify(four));
  // ほかの行を順に出し、字が箱の中に入ることを見て、幅を記録に残す（左右の列のカードの間は 760px、P4-SN-AC06 (21)）
  const widths = [];
  for (const [name, values, height] of [
    ["音", { channels: { sound: "unavailable", desktop: "available" } }, 48], ["通知", { channels: { sound: "available", desktop: "failing" } }, 48],
    ["日付の付いた切断", { host: hostOf("network", Date.parse("2025-12-26T23:08:00+09:00")), connection: DOWN }, 48], ["上限", { host: hostOf("capacity", null), connection: DOWN }, 88],
    ["契約", { host: hostOf("noContract", null), connection: DOWN }, 88], ["キー", { host: hostOf("authRejected", null), connection: DOWN }, 88],
  ]) {
    const rows = await statusRows({ connection: UP, ...values });
    widths.push({ name, ok: rows != null && rows.length === 1 && rows[0].height === height && rows[0].center && rows[0].inside, width: rows?.[0]?.width ?? null, lines: rows?.[0]?.lines ?? null });
  }
  check("P4-SN-T05 音・通知・日付の付いた切断・上限・契約・キーの行は 1 つずつ出て、字が箱の中に入る", widths.every((row) => row.ok), JSON.stringify(widths));
  // 赤い 1 行（P4-SN-AC05）: 白・灰色の行の下に 16px 空けて高さ 80。枠と字は alert #f33820（訓練は ink-muted）、時刻は ink
  const redNotice = (operation) => ({ id: operation, targetId: operation, unit: "U-E", kind: "eewWarning", operation, text: "緊急地震速報が警報に変わりました",
    source: { id: "s", family: "VXSE45", office: null, officeTruncated: false, reportTime: Date.parse("2099-01-01T03:12:05+09:00") }, expiresAt: 0 });
  const reds = await statusRows({ host: hostOf("network", Date.now()), connection: DOWN, recovery: { eewUnverified: { fromWallMs: 0, toWallMs: 0 } }, notices: [redNotice("normal"), redNotice("training")] });
  const redLook = await evaluate(`[...document.querySelectorAll("#status > *")].slice(2).map((node) => [getComputedStyle(node).borderTopWidth, getComputedStyle(node).borderTopColor, ...[...node.querySelectorAll("span > span")].map((span) => span.textContent + " " + getComputedStyle(span).color)])`);
  const ALERT = "rgb(243, 56, 32)", MUTED = "rgb(172, 178, 192)", RED_TEXT = "緊急地震速報が警報に変わりました";
  check("P4-SN-T05 赤い 1 行と訓練の 1 行は、白・灰色の行の下に高さ 80 で出て、枠と字の色は token のとおり、字は箱の中", reds != null && JSON.stringify(reds.map((row) => row.height)) === "[48,48,80,80]"
    && reds.every((row, i) => row.center && row.inside && (i === 0 || Math.abs(row.top - reds[i - 1].bottom - 16) < 0.1)) && reds.slice(2).every((row) => row.look.startsWith("rgb(20, 23, 35) "))
    && JSON.stringify(redLook) === JSON.stringify([["2px", ALERT, `${RED_TEXT} ${ALERT}`, "　03:12:05 rgb(233, 235, 241)"], ["2px", MUTED, "訓練 rgb(0, 0, 0)", `${RED_TEXT} ${MUTED}`, `　03:12:05 ${MUTED}`]]), JSON.stringify({ reds, redLook }));
  widths.push({ name: "赤い 1 行", width: reds?.[2]?.width ?? null }, { name: "訓練の 1 行", width: reds?.[3]?.width ?? null });
  results.push({ id: "P4-SN-T05 行の幅（px）", status: "Record", detail: JSON.stringify(Object.fromEntries(widths.map(({ name, width }) => [name, width]))) });

  // P4-DR-T02（P4-DR-AC03）: 分野の行の箱と、状態の字・名前の段の並び。字の矩形は、箱の幅でなく描いた字を量る
  const TEN_KEYS = Object.keys(UNITS).filter((key) => key !== "eew" && key !== "weatherTimeseries");
  const domainsOf = (state, eewLost) => {
    const item = (confirmation, unconfirmed = {}) => ({ confirmation: { state: confirmation, confirmedAt: null }, unconfirmed });
    const { current } = snapshot(sequence + 1, []);
    return { connection: UP, recovery: { progress: TEN_KEYS.map((key) => ({ unit: UNITS[key], state })) },
      current: Object.fromEntries(Object.entries(current).map(([key, domain]) => [key, { ...domain, items: [item("unconfirmed", key === "eew" && eewLost ? { unreadableReport: 1 } : {}), item("confirmed"), item("confirmed")] }])) };
  };
  const domainRead = `[...document.querySelectorAll("#status > *")].map((node) => { const box = node.getBoundingClientRect(), [label, names] = node.children;
    const ink = (el) => { const range = document.createRange(); range.selectNodeContents(el); const r = range.getBoundingClientRect(), s = getComputedStyle(el);
      return { text: el.textContent, left: r.left, right: r.right, top: r.top, look: [s.color, s.fontSize, s.fontWeight].join(" "), inside: r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom }; };
    return { label: ink(label), names: [...names.children].map(ink) }; })`;
  const TEN_LINES = ["津波・火山・地震・南海トラフ・", "気象警報・土砂災害・洪水・", "気象防災速報・地方の情報・台風"];
  const DIM_BOLD = "rgb(172, 178, 192) 30px 700", DIM = "rgb(172, 178, 192) 30px 400", domainWidths = [];
  for (const [name, state, eewLost, want] of [
    ["再取得失敗 10 分野と緊急地震速報", "unsatisfied", true, [[128, "再取得失敗", TEN_LINES], [48, "情報が未確認", ["緊急地震速報"]]]],
    ["情報が未確認 10 分野", "recovered", false, [[128, "情報が未確認", TEN_LINES]]],
    ["再取得中 10 分野", "running", false, [[128, "再取得中", TEN_LINES]]],
    ["情報が未確認 11 個", "recovered", true, [[168, "情報が未確認", ["緊急地震速報・津波・火山・地震・", "南海トラフ・気象警報・土砂災害・", "洪水・気象防災速報・地方の情報・", "台風"]]]],
  ]) {
    const boxes = await statusRows(domainsOf(state, eewLost)), inks = boxes == null ? null : await probe(domainRead);
    check(`P4-DR-T02 ${name}: 高さと段の字、間 16、中央 960、状態の字だけ太字で 1 段目、名前の左の端はそろい間 18、面と字の色は token のとおり、字は箱の中`, boxes != null && boxes.length === want.length
      && boxes[0].top === 40 && boxes.every((row, i) => row.center && row.height === want[i][0] && row.look === GRAY && (i === 0 || Math.abs(row.top - boxes[i - 1].bottom - 16) < 0.1))
      && inks.every(({ label, names }, i) => label.text === want[i][1] && JSON.stringify(names.map((line) => line.text)) === JSON.stringify(want[i][2]) && label.inside && label.look === DIM_BOLD && Math.abs(label.top - names[0].top) < 2
        && names.every((line, k) => line.inside && line.look === DIM && Math.abs(line.left - label.right - 18) < 0.1 && Math.abs(line.top - names[0].top - 40 * k) < 0.1)), JSON.stringify({ boxes, inks }));
    domainWidths.push([name, boxes?.map((row) => row.width) ?? null]);
  }
  results.push({ id: "P4-DR-T02 分野の行の幅（px）", status: "Record", detail: JSON.stringify(Object.fromEntries(domainWidths)) });

  // P4-SC2-T04（P4-SC2-AC01・AC03〜AC06）: ページの操作を実際に押す。時計は fire で 1 つの時刻に止め、1 秒の処理は turns で続けて流す（__paging が真の間だけ数える）
  {
  const show = async (wire) => { sequence += 1; server.publishWire({ ...wire(), sequence }, true); return until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`); };
  const mouse = (type, x, y, button = "left") => send("Input.dispatchMouseEvent", { type, x, y, button, clickCount: 1 });
  const tap = async (x, y, button) => { for (const type of ["mousePressed", "mouseReleased"]) await mouse(type, x, y, button); await settle(); };
  // 押したまま描画を待って読み、離した後にもう 1 度読む（効くのは押した時で、離しても 2 度は送らない。P4-SC2-AC05 (3)）
  const slowTap = async (x, y, read) => { await mouse("mousePressed", x, y); await settle(); const pressed = await read(); await mouse("mouseReleased", x, y); await settle(); return [pressed, await read()]; };
  const key = async (name, code, text) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, ...(type === "keyDown" && text != null ? { text } : {}) }); await settle(); };
  const turns = async (count) => { const asked = await evaluate(`(() => { window.__paging = true; let asked = 0; for (let i = 0; i < ${count}; i++) { window.__lastTimeout.run(); asked = Math.max(asked, window.__count().frames); } window.__paging = false; return asked; })()`); await settle(); return asked; };
  const boxOf = (selector, index = 0) => probe(`(() => { const r = [...document.querySelectorAll(${JSON.stringify(selector)})].at(${index})?.getBoundingClientRect(); return r == null ? null : { l: r.left, r: r.right, t: r.top, b: r.bottom, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }; })()`);
  const lastMark = () => evaluate(`[...(document.querySelector(".mark.last")?.children ?? [])].map((node) => node.textContent).join(" ")`);
  const NUMBER = ".mark.last > :last-child > span", chosen = () => evaluate(`document.querySelector("button:focus-visible")?.id ?? null`);
  await fire(scnAt(0));
  await settle();
  const sc = { shown: await show(() => snapshot(sequence, plain())) };
  await evaluate(`window.__page.right = 0; window.__requestFrame()`);
  await settle();
  const total = (await lastMark()).split("/")[1], sheet = await boxOf(".card"), held = (page) => `停止中 再開 ${page}/${total}`;
  let mark = await boxOf(NUMBER);
  await tap(mark.x, mark.y); sc.first = [await lastMark(), await evaluate(parentOf("見出し")), await turns(12)];
  mark = await boxOf(NUMBER); await tap(mark.l - 5, sheet.b - 44.5); sc.corner = await lastMark();
  mark = await boxOf(NUMBER); await tap(sheet.r - 1, sheet.b - 20); sc.edge = await lastMark();
  mark = await boxOf(NUMBER); await tap(mark.l - 8, mark.y); sc.outside = await lastMark();
  await tap(mark.x, mark.y, "right"); sc.right = await lastMark();
  const back = await boxOf(".mark.last .is-resume"); await tap(back.x, back.y); sc.resumed = await lastMark();
  check("P4-SC2-T04 (a)(g) 右の「1/N」を押すと 2/N で止まり、上げた状態は変わらず、12 回の処理で描き直しの予約は 0。押せる所の端の内側で送り、外と右ボタンでは変わらず、「再開」で消える",
    sc.shown && Number(total) >= 4 && JSON.stringify(sc.first) === JSON.stringify([held(2), "cards-middle", 0]) && sc.corner === held(3) && sc.edge === held(4) && sc.outside === held(4) && sc.right === held(4) && sc.resumed === `4/${total}`, JSON.stringify(sc));
  await evaluate(`window.__page.right = 0; window.__requestFrame()`); await settle();
  mark = await boxOf(NUMBER); await tap(mark.x, mark.y);
  const wait = [await turns(300), await show(() => snapshot(sequence, plain(" 続報"))), await turns(300), await lastMark(), await turns(1), await lastMark()]; // 途中の受信は数えを変えない（P4-SC2-AC01 (5)）。自動に戻った列はその場で描くので、予約は 0（P4-WNA-AC06 (6)）
  check("P4-SC2-T04 (a) 途中で 1 通受けても、数え始めの 1 回と 599 回は止まったままで描き直さず、600 回目の後に「停止中」と「再開」が消えて番号は同じ", JSON.stringify(wait) === JSON.stringify([0, true, 0, held(2), 0, `2/${total}`]), JSON.stringify(wait));
  const calm = await evaluate(`window.__count()`);
  const cycles = [], expected = [];
  for (let i = 0; i < 10; i++) { const page = ((i + 2) % Number(total)) + 1; expected.push(held(page), `${page}/${total}`);
    mark = await boxOf(NUMBER); await tap(mark.x, mark.y); cycles.push(await lastMark()); const button = await boxOf(".mark.last .is-resume"); if (button != null) await tap(button.x, button.y); cycles.push(await lastMark()); }
  const busy = await evaluate(`window.__count()`);
  check("P4-SC2-T04 (a) 止める・戻すを 10 回繰り返し、毎回成り立ち、後の listener と timer の数が同じ", JSON.stringify(cycles) === JSON.stringify(expected) && busy.listeners === calm.listeners && busy.timers === calm.timers, JSON.stringify({ calm, busy, cycles }));
  mark = await boxOf(NUMBER); const slow = [...await slowTap(mark.x, mark.y, lastMark)], again = await boxOf(".mark.last .is-resume"); slow.push(...(again == null ? [] : await slowTap(again.x, again.y, lastMark)));
  const slowPage = (12 % Number(total)) + 1;
  check("P4-SC2-T04 (a) 送りと「再開」は押した時に効き、離しても番号は同じ", JSON.stringify(slow) === JSON.stringify([held(slowPage), held(slowPage), `${slowPage}/${total}`, `${slowPage}/${total}`]), JSON.stringify(slow));
  // 受けてから描くまでの間の押下は効かない（P4-SC2-AC05 (5)）
  const early = { before: await lastMark(), held: await hold() };
  sequence += 1; early.received = await deliver(snapshot(sequence, plain(" 次の報"))); mark = await boxOf(NUMBER); await tap(mark.x, mark.y); early.released = await release();
  await settle(); early.after = await lastMark(); mark = await boxOf(NUMBER); await tap(mark.x, mark.y); early.drawn = await lastMark();
  const again2 = await boxOf(".mark.last .is-resume"); if (again2 != null) await tap(again2.x, again2.y);
  check("P4-SC2-T04 (a) 新しい値を受けてから描くまでの間に番号を押しても変わらず、描いた後の押下で送る", early.held && early.received && early.released && early.before === `${slowPage}/${total}` && early.after === early.before && early.drawn === held((slowPage % Number(total)) + 1), JSON.stringify(early));
  // (e) キー
  await evaluate(`window.__page.right = 0; window.__requestFrame()`); await settle();
  const keys = [await chosen()];
  const choose = async (id) => { for (let i = 0; i < 20 && (await chosen()) !== id; i++) await key("Tab", 9); return chosen(); };
  await choose("press-next-right");
  keys.push(await chosen()); await key("Enter", 13, "\r"); keys.push(await lastMark(), await chosen()); await key("Enter", 13, "\r"); keys.push(await lastMark(), await chosen());
  mark = await boxOf(NUMBER); await tap(mark.x, mark.y); keys.push(await lastMark(), await chosen());
  check("P4-SC2-T04 (e) Tab で選んで Enter を押すと送って止まり、替わった後も同じ操作が選ばれたまま。マウスで押した時は枠が付かない",
    JSON.stringify(keys) === JSON.stringify([null, "press-next-right", held(2), "press-next-right", held(3), "press-next-right", held(4), null]), JSON.stringify(keys));
  // (f) いちばん長い番号で 1 行に入り、「停止中」は左端から 24px。残りの幅は 3 本目の「新着あり」の材料
  await show(() => snapshot(sequence, Array.from({ length: 175 }, (_, i) => `行 ${i + 1}`)));
  await evaluate(`window.__page.right = 20; window.__requestFrame()`); await settle();
  mark = await boxOf(NUMBER); await tap(mark.x, mark.y);
  const wide = { text: await lastMark(), sheet: await boxOf(".card"), stopped: await boxOf(".mark.last > span"), resume: await boxOf(".mark.last .is-resume"), number: await boxOf(NUMBER) };
  check("P4-SC2-T04 (f) 「停止中」「再開」「22/22」が 1 行に入り、「停止中」はカードの左端から 24px、「再開」との間は 12px、番号はカードの右端から 24px", wide.text === "停止中 再開 22/22" && Math.abs(wide.stopped.l - wide.sheet.l - 24) < 0.1
    && Math.abs(wide.resume.l - wide.stopped.r - 12) < 0.1 && Math.abs(wide.sheet.r - wide.number.r - 24) < 0.1 && wide.number.l - wide.resume.r >= 12 && Math.abs(wide.resume.b - wide.resume.t - 37.5) < 0.1 && wide.resume.b <= wide.sheet.b + 0.1, JSON.stringify(wide));
  results.push({ id: "P4-SC2-T04 (f) 「再開」と「22/22」の間（px）", status: "Record", detail: String(wide.number.l - wide.resume.r) });
  // 止めた列が 1 ページに減ると、受信の描画で「停止中」が消え、次の処理では描き直さない。また増えた時は自動で 1 ページ目から（P4-SC2-AC02 (4)・AC06 (2)）
  const shrunk = [await show(() => snapshot(sequence, ["一"])), await lastMark(), await turns(1), await show(() => snapshot(sequence, plain())), await lastMark()];
  check("P4-SC2-T04 (a) 止めた列が 1 ページに減った後の 1 秒の処理で描き直さず、止めた事を忘れる", JSON.stringify(shrunk) === JSON.stringify([true, "", 0, true, `1/${total}`]), JSON.stringify(shrunk));
  // (g) 右ボタンで暗い右の列を押しても上がらず、字をなぞっても選ばれない
  await show(() => snapshot(sequence, plain(), 3));
  const dark = { before: await rightAt() };
  await tap(1500, 370, "right"); dark.after = await rightAt();
  for (const [type, x] of [["mousePressed", 1360], ["mouseMoved", 1700], ["mouseReleased", 1700]]) await send("Input.dispatchMouseEvent", { type, x, y: 85, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  dark.selected = await evaluate(`getSelection().toString()`);
  check("P4-SC2-T04 (g) 右ボタンではカードが上がらず、字をなぞっても選ばれない", JSON.stringify(dark) === JSON.stringify({ before: "cards-middle", after: "cards-middle", selected: "" }), JSON.stringify(dark));
  // (b) 製品の「地震 24時間」。上の中央の行は、いちばん長い字の「上限」
  await show(() => ({ ...quakeSnapshot(0), host: hostOf("capacity", null), connection: DOWN }));
  const LEFT = ".mark.head span", headTexts = async () => (await probe(quakeRead))?.head.join(" ");
  const home = { before: await headTexts() };
  mark = await boxOf(LEFT); await tap(mark.x, mark.y); home.pressed = await headTexts(); home.bad = (await probe(quakeRead)).bad;
  mark = await boxOf(LEFT); await tap(mark.l - 10, mark.y); await tap(mark.r + 10, mark.y); home.outside = await headTexts();
  await tap(mark.l - 7, mark.y); home.side = await headTexts();
  const top = (await boxOf(".fx-quakes")).t;
  // ブラウザは選んだ操作を見える所へ送る。押せる所は見出しの行からはみ出しているので、行の中が動かない事を見る
  const inHead = async () => [(await boxOf(LEFT)).t, await probe(`document.querySelector(".fx-quake-head").scrollTop`)], still = [await inHead(), await choose("press-next-left"), await inHead()]; await key("Enter", 13, "\r"); still.push(await headTexts(), await chosen(), await inHead());
  check("P4-SC2-T04 (b) Tab で左の番号を選んでも、Enter で送って選び直しても、見出しの行の中と字の上端が動かない", still[1] === "press-next-left" && still[2][1] === 0 && JSON.stringify(still[0]) === JSON.stringify(still[2]) && still[3] === "地震 24時間 4/5 停止中" && still[4] === "press-next-left" && JSON.stringify(still[5]) === JSON.stringify(still[0]), JSON.stringify(still));
  mark = await boxOf(LEFT); await tap(mark.x, top + 69); home.low = await headTexts(); await tap(mark.x, top + 70.5); home.below = await headTexts();
  home.button = await boxOf(".is-resume"); home.words = await boxOf(".is-resume > span"); home.status = await boxOf("#status");
  if (home.button != null) await tap(home.button.x, home.button.y); home.resumed = await headTexts();
  check("P4-SC2-T04 (b) 左の「1/5」を押すと件数が「停止中」に替わり、左右 8px・上から 70px の中だけで送る。「地震の送りを再開」で件数に戻る",
    JSON.stringify([home.before, home.pressed, home.outside, home.side, home.low, home.below, home.resumed]) === JSON.stringify(["1/5 58 件", "2/5 停止中", "2/5 停止中", "3/5 停止中", "5/5 停止中", "5/5 停止中", "5/5 58 件"].map((text) => `地震 24時間 ${text}`))
      && (FONT_DIR == null || home.bad.length === 0), JSON.stringify(home));
  check("P4-SC2-T04 (b)(f) 「地震の送りを再開」は左端 247.4・上端 1.25・高さ 37.5 で、上の中央の行に掛からない", home.button != null && Math.abs(home.button.l - 247.4) < 0.1 && Math.abs(home.button.t - 1.25) < 0.1 && Math.abs(home.button.b - 38.75) < 0.1
    && home.status != null && home.button.b < home.status.t, JSON.stringify(home));
  if (FONT_DIR != null) check("P4-SC2-T04 (f) 「地震の送りを再開」の字の左右の空きは 24px", home.button != null && Math.abs(home.words.l - home.button.l - 24) < 1 && Math.abs(home.button.r - home.words.r - 24) < 1, JSON.stringify([home.button, home.words]));
  // (c) 緊急地震速報 4 件で暗い左の列。上に 293px の箱を置くと、地震のカードは上の 12px だけが覆われ、見出しの字は見える
  await show(() => ({ ...quakeSnapshot(293), smokeSlots: 4 }));
  const quakeAt = `document.querySelector(".fx-quakes")?.parentElement.id`, dim = { before: [await headTexts(), await evaluate(quakeAt), await evaluate(`document.querySelectorAll(".mark.head button").length`)] };
  mark = await boxOf(LEFT); await tap(mark.x, mark.y); dim.raised = [await headTexts(), await evaluate(quakeAt)];
  mark = await boxOf(LEFT); await tap(mark.x, mark.y); dim.pressed = [await headTexts(), await evaluate(quakeAt)];
  const next = (text) => { const [page, all] = text.split(" ")[2].split("/").map(Number); return `地震 24時間 ${(page % all) + 1}/${all} 停止中`; };
  check("P4-SC2-T04 (c) 暗いカードの番号を押すとカードが手前へ上がるだけで、もう 1 度押すと次のページで止まる", dim.before[1] === "cards-middle" && dim.before[2] === 0 && JSON.stringify(dim.raised) === JSON.stringify([dim.before[0], "cards-top"])
    && JSON.stringify(dim.pressed) === JSON.stringify([next(dim.before[0]), "cards-top"]), JSON.stringify(dim));
  // P4-CVN-T02（P4-CVN-AC01〜AC03）: 緊急地震速報 4 件で暗い左の列の、縦書きの名前の箱。箱は押下の相手なので、手前に見えるかはブラウザの当たりで見る
  const named = (beside, name, slots = 4, scale = 100) => () => { const base = quakeSnapshot(beside); return { ...base, host: { ...HOST, scale }, smokeSlots: slots, smokeQuake: { ...base.smokeQuake, name } }; };
  const nameRead = () => probe(`[...document.querySelectorAll(".fx-namebox")].map((node) => { const r = node.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(node); const ink = range.getBoundingClientRect(), digits = node.querySelector(".fx-namebox-digits")?.getBoundingClientRect();
    const front = [r.top + 20, r.bottom - 5].every((y) => node.contains(document.elementFromPoint(r.left + r.width / 2, y)));
    let dark = false; for (let at = node; at != null; at = at.parentElement) dark ||= getComputedStyle(at).filter !== "none";
    const near = (value) => Math.round(value * 10) / 10;
    return { text: node.textContent, box: [r.left, r.top, r.width, r.height].map(near), pad: [ink.top - r.top, r.bottom - ink.bottom].map(near), inside: ink.left >= r.left && ink.right <= r.right, digits: digits == null ? null : [digits.width, digits.height].map(near), front, dark }; })`);
  // 字は、枠と内側の 14px を空けて、宣言した高さに入る（本物の書体の時だけ見る。「設定した地域」は 0.6px 短く描かれるので、1px までの差は許す）
  const fitted = (item, k = 1) => FONT_DIR == null || (item.inside && item.pad.every((value) => Math.abs(value - 14 * k) <= k));
  const besideAt = parentOf("ほかのカード"), firstEew = parentOf("緊急 3"), QUAKE_BOX = [596, 56, 64, 180.8];
  await show(named(0, undefined, 0)); // 上の場面で上げたカードを戻す
  const none = await nameRead(); await show(named(0));
  const box1 = await nameRead(), redrawn = await show(named(0));
  const box2 = await nameRead(); await show(named(0, undefined, 4, 80));
  const box80 = await nameRead(), quake80 = await boxOf(".fx-quakes"); await show(named(0));
  check("P4-CVN-T02 4 件で「地震 24時間」の箱が 1 つ出て、同じ中身の続報の後も在り、字が縦に並んで収まり、「24」は 1 字分の高さに横に並ぶ", redrawn && none.length === 0 && box1.length === 1 && box1[0].text === "地震 24時間" && same80(box1[0].box, QUAKE_BOX) && same80(box1, box2) && fitted(box1[0])
    && box1[0].digits != null && box1[0].digits[1] > 25 && box1[0].digits[1] < 31, JSON.stringify([none, box1, box2]));
  check("P4-CVN-T02 箱に暗さが掛からない", box1.length === 1 && !box1[0].dark, JSON.stringify(box1));
  check("P4-CVN-T02 80% で、箱の場所と字がカードと一緒に縮む", box80.length === 1 && same80(box80[0].box, [476.8, 44.8, 51.2, 144.6]) && fitted(box80[0], 0.8) && Math.abs(quake80.l - 108.8) < 0.1 && Math.abs(quake80.t - 32) < 0.1, JSON.stringify([box80, quake80]));
  const pressed = [];
  for (let i = 0; i < 2; i += 1) { await tap(628, 146); pressed.push((await nameRead()).length, await evaluate(quakeAt), await evaluate(firstEew)); }
  await tap(60, 100); pressed.push((await nameRead()).length, await evaluate(quakeAt), await evaluate(firstEew));
  check("P4-CVN-T02 箱の上を押すとカードが手前へ出て箱が消え、「地震 24時間」はもう 1 回押しても手前のままで（P4-RAG-AC02 (1)）、下がった緊急地震速報のカードを押すと箱が戻る", JSON.stringify(pressed) === JSON.stringify([0, "cards-top", "cards-middle", 0, "cards-top", "cards-middle", 1, "cards-middle", "cards-top"]), JSON.stringify(pressed));
  // 低い「津波注意報」（40〜160）の箱は 56〜228 で、下の端が「地震 24時間」のカード（177 から）の上に在る。下の箱は 16 空けて 244 から
  await show(named(120, "津波注意報"));
  const low = await nameRead();
  check("P4-CVN-T02 低いカードの箱の下の端が、下の暗いカードより手前に見える", same80(low.map((item) => [item.text, item.box[1], item.front]), [["津波注意報", 56, true], ["地震 24時間", 244, true]]) && low.every((item) => fitted(item)), JSON.stringify(low));
  await tap(628, 215);
  const lower = [await evaluate(quakeAt), await evaluate(besideAt)];
  await tap(60, 100);
  check("P4-CVN-T02 箱がカードの外へ出た所を押すと、箱のカードが手前へ出て、下のカードは奥のまま（P4-RNB-AC03）", JSON.stringify(lower) === JSON.stringify(["cards-middle", "cards-top"]), JSON.stringify(lower));
  const words = [];
  for (const [beside, name] of [[120, "大津波警報"], [120, "設定した地域"], [0, undefined]]) { await show(named(beside, name)); words.push(await nameRead()); }
  check("P4-CVN-T02 同じカードの名前が替わると新しい字の箱だけになり、字は宣言した高さに収まり、カードが無くなると箱も無くなる", same80(words.map((list) => list.map((item) => [item.text, item.box[3]])), [[["大津波警報", 172], ["地震 24時間", 180.8]], [["設定した地域", 200.8], ["地震 24時間", 180.8]], [["地震 24時間", 180.8]]])
    && words.flat().every((item) => fitted(item)), JSON.stringify(words));
  // P4-RNB-T05（P4-RNB-AC01〜AC03・AC05）: 特別警報 1 府県の製品の警報のカードと、緊急地震速報 6 件とほか 1 件。小さい「特別警報」（40〜175.5）の箱は 56〜199.2 で、次のカードは 192.5 から
  const oneSpecial = [{ k: "weatherCurrent.area", op: "normal", time: "2026-08-30T06:50:00+09:00", facts: [["prefecture", "13"]],
    lists: [{ role: "areas", sys: "municipality", rows: [["1336100", null, "33 43"]] }, { role: "phenomena", rows: [["33", "レベル５大雨特別警報"], ["43", "レベル４大雨危険警報"]].map(([code, text]) => [code, { text, cut: false }, 1]) }] }];
  const warned = (scale, notices = [], items = oneSpecial) => () => { const base = eewSnapshot(sequence, [0, 1, 2, 3, 4, 5].map((i) => eewCard(i)), 1), full = (list) => ({ delivery: "full", wire: { items: list } });
    return { ...base, host: { ...HOST, scale }, notices, smokeWarning: true, current: { ...base.current, weatherCurrent: { ...base.current.weatherCurrent, ...full(items) }, landslide: { ...base.current.landslide, ...full([]) } } }; };
  const warnState = async () => [(await nameRead()).length, await evaluate(`document.querySelector(".fx-warns")?.parentElement.id`)], DARK = [2, "cards-middle"], RAISED = [0, "cards-top"];
  const statusRead = () => probe(`[...document.querySelectorAll("#status > *")].map((node) => { const r = node.getBoundingClientRect(); return [r.height, r.right]; })`), redsOf = (count, operation) => Array.from({ length: count }, (_, i) => ({ ...redNotice(operation), id: `${operation}${i}`, targetId: `${operation}${i}` }));
  const onRight = [];
  for (const scale of [100, 80, 50]) {
    const k = scale / 100; await show(warned(scale)); const list = await nameRead();
    onRight.push({ list, ok: same80(list.map((item) => item.text), ["特別警報", "危険警報"]) && Math.abs(list[0].box[0] - [1260, 1392, 1590][[100, 80, 50].indexOf(scale)]) < 0.1 && list.every((item) => !item.dark && item.front && fitted(item, k))
      && await evaluate(`document.elementFromPoint(${(list[0]?.box[0] ?? 0) + 32 * k}, ${195.85 * k})?.closest(".fx-namebox")?.textContent`) === "特別警報" });
  }
  check("P4-RNB-T05 (a) 100%・80%・50% で、右の列の「特別警報」「危険警報」の箱が暗くなく、字が収まり、次のカードと重なる所で手前に見える", onRight.every((item) => item.ok), JSON.stringify(onRight));
  await show(warned(100)); const turned = [await warnState()]; await tap(1290, 185); turned.push(await warnState()); await tap(1500, 60); turned.push(await warnState());
  check("P4-RNB-T05 (b) カードの間の箱を押すと右の列が手前へ出て箱が消え、上げたカードの面を押すと戻る", same80(turned, [DARK, RAISED, DARK]), JSON.stringify(turned));
  await show(warned(100, redsOf(1, "training"))); const drillRow = await statusRead();
  check("P4-RNB-T05 (c) 訓練の赤い行は 2 行に折れ、右の端が箱の左の端より左に在る", drillRow.length === 1 && drillRow[0][0] === 88 && drillRow[0][1] < 1260, JSON.stringify(drillRow));
  await show(warned(100, redsOf(9, "normal"))); const crowd = { rows: await statusRead(), states: [await warnState()] };
  crowd.between = await evaluate(`document.elementFromPoint(1266, 128)?.closest(".fx-namebox")?.textContent`);
  await tap(1266, 185); crowd.states.push(await warnState()); await tap(1266, 128); crowd.states.push(await warnState()); // 後ろは、行と行の間に見えている箱
  check("P4-RNB-T05 (d) 折ると件数の箱を越える 9 行は折れず、赤い行に隠れた箱の所を押しても何も起きず、行の間に見えている箱は押せる", crowd.rows.length === 9 && crowd.rows.every(([height, right]) => height === 80 && right > 1266) && crowd.between === "特別警報" && same80(crowd.states, [DARK, DARK, RAISED]), JSON.stringify(crowd));
  await show(warned(100, [], [])); // 出ていない新着の組を、ほかの場面に残さない
  // P4-RAG-T03（P4-RAG-AC01 (2)・AC02 (2)）: 2 ページの右の列を上げた後の、ページの番号と、番号の外の面の押下
  await show(() => snapshot(sequence, plain().slice(0, 12), 3));
  const rag = [await rightAt()];
  await tap(1260, 300); rag.push(await rightAt(), await lastMark());
  mark = await boxOf(NUMBER); await tap(mark.x, mark.y); const paged = [await rightAt(), await lastMark()];
  await tap(1500, 300); const again3 = [await rightAt(), await evaluate(parentOf("緊急 0"))];
  check("P4-RAG-T03 上げた右の列のページの番号を押すと、番号だけが進んで列は上がったまま", JSON.stringify([rag, paged]) === JSON.stringify([["cards-middle", "cards-top", "1/2"], ["cards-top", "停止中 再開 2/2"]]), JSON.stringify([rag, paged]));
  check("P4-RAG-T03 上げた右の列の、番号の外の面を押すと、緊急地震速報のカードが手前へ戻る", JSON.stringify(again3) === JSON.stringify(["cards-middle", "cards-top"]), JSON.stringify(again3));
  // (d) 大きいカードの点
  const bigCard = (eventId, serial) => () => eewSnapshot(sequence, [eewCard(0, { eventId, serial, rows: Array.from({ length: 24 }, (_, i) => area(String(600 + i), 4)) })], 0);
  await show(bigCard("20990101000097", 3));
  const big = async () => evaluate(`(() => { const foot = document.querySelector(".fx-eew-foot"); return [foot.querySelector(".fx-eewc-time").textContent.split("/")[0], [...foot.querySelectorAll(".dot")].findIndex((dot) => dot.className === "dot on")]; })()`);
  const dots = [];
  let dot = await boxOf(".fx-eew-dots .dot", 2); await tap(dot.x, dot.y); dots.push(await big());
  dot = await boxOf(".fx-eew-dots .dot", 0); dots.push(...await slowTap(dot.x, dot.y, big));
  dot = await boxOf(".fx-eew-dots .dot", 2); await tap(dot.l - 5, (await boxOf(".fx-eew-foot")).b - 6); dots.push(await big());
  check("P4-SC2-T04 (d) 大きいカードの 3 つ目の点と、その左の間を行の下の端で押すと 3 ページ目", JSON.stringify(dots) === JSON.stringify([["3", 2], ["1", 0], ["1", 0], ["3", 2]]), JSON.stringify(dots));
  // 右の列を手前へ上げると、大きいカードは暗くなり、点は押せない。点の上を押すと、カードが戻るだけ（P4-SC2-AC04 (4)）
  await show(() => ({ ...bigCard("20990101000095", 1)(), smokeUnder: true }));
  const bigAt = `document.querySelector(".fx-eew")?.parentElement.id`;
  await tap(1260, 85); const under = [await evaluate(bigAt), await evaluate(`document.querySelectorAll(".fx-eew-dots .dot").length > 2 && document.querySelectorAll(".fx-eew-dots button").length`), await big()];
  dot = await boxOf(".fx-eew-dots .dot", -2); await tap(dot.x, dot.y); under.push(await evaluate(bigAt), await big());
  dot = await boxOf(".fx-eew-dots .dot", 1); await tap(dot.x, dot.y); under.push(await big());
  check("P4-SC2-T04 (d) 暗い大きいカードの点を押すと、カードが手前へ戻るだけでページは替わらず、戻った後は押せる", JSON.stringify(under) === JSON.stringify(["cards-middle", 0, ["1", 0], "cards-top", ["1", 0], ["2", 1]]), JSON.stringify(under));
  await show(bigCard("20990101000097", 3));
  // (e) 点の選択は、同じ地震の続報では残り、別の地震のカードに替わったら残さない（Enter で、読んでいない地震のページを替えないため）
  const third = `[...document.querySelectorAll(".fx-eew-dots button")].indexOf(document.activeElement)`, swap = [];
  for (let i = 0; i < 20 && (await evaluate(third)) !== 2; i++) await key("Tab", 9);
  const drawn = `document.querySelectorAll(".fx-eew-dots .dot").length > 2 && document.querySelector(".fx-eew").textContent.match(/第\\d+報/)?.[0]`; // 描き替わらないまま選択だけが合う誤りを通さない
  swap.push(await evaluate(third)); swap.push(await show(bigCard("20990101000097", 4)), await evaluate(drawn), await evaluate(third)); swap.push(await show(bigCard("20990101000096", 1)), await evaluate(drawn), await evaluate(`document.activeElement?.tagName`));
  check("P4-SC2-T04 (e) Tab で選んだ 3 つ目の点は、続報の後も選ばれたままで、別の地震のカードに替わると選ばれていない", JSON.stringify(swap) === JSON.stringify([2, true, "第4報", 2, true, "第1報", "BODY"]), JSON.stringify(swap));

  // P4-TCD-T05（P4-TCD-AC05・AC07）: 能登の 20:30 の値と、押下・日付の替わり・覆い・字の幅
  {
  const cut = (text) => ({ text, cut: false }), metres = (desc) => ({ v: desc.replace(/[^0-9.]/g, "") || "NaN", desc, cut: false }), REACHED = "第１波の到達を確認";
  const areaRow = (c, k, h, cond = null, raw = null) => ({ c, k, first: { raw, cond: cond == null ? null : cut(cond) }, h: metres(h) });
  const common = { eventId: "A", operation: "normal", reportTime: "2024-01-01T20:30:00+09:00", unread: false, marks: [], unknownAreas: 0, ref: { id: "a".repeat(64), rev: "b".repeat(64) } };
  const forecast = (rows, extra = {}) => ({ ...common, serial: 0, comment: null, omittedUnkeyed: 0, dupAreas: 0, rows, unkeyed: [], ...extra });
  const top = (extra = {}) => ({ name: cut("輪島港"), h: metres("1.2m以上"), hCond: null, cond: null, at: "2024-01-01T16:21:00+09:00", ...extra }), seen = (value) => ({ ...common, family: "VTSE51", stations: 0, top: value, estimations: [] });
  const NIGHT = forecast([...["240", "340", "341", "350", "360", "361", "370", "520"].map((c) => areaRow(c, "warning", "3m", REACHED)), ...["102", "110", "111", "200", "230", "500", "540", "550", "551", "700", "711", "720", "731"].map((c) => areaRow(c, "advisory", "1m", REACHED)), ...["101", "120", "201", "202", "730"].map((c) => areaRow(c, "forecast", "0.2m未満"))]);
  const sea = (forecasts, observations = [], cards = [], notices = []) => () => { const { smokeQuake: _, ...base } = quakeSnapshot(0), { tsunami, eew } = base.current;
    return { ...base, notices, smokeTsunami: true, current: { ...base.current, eew: { ...eew, wire: { cards, composites: [], omitted: 0 } }, tsunami: { ...tsunami, wire: { forecasts, omittedEvents: 0, observations, omittedObservations: 0, composites: [], closed: [] } } } }; };
  const eews = (count, fifth = {}) => Array.from({ length: count }, (_, i) => eewCard(i, { warning: false, ...(i === 4 ? fifth : {}) }));
  const CARD = ".fx-tsunami-card", layerOf = () => evaluate(`document.querySelector("${CARD}")?.parentElement.id ?? null`), pageOf = () => evaluate(`document.querySelector(".fx-tsunami-page")?.textContent ?? null`), words = () => evaluate(`document.querySelector("${CARD}")?.textContent ?? ""`);
  const layerOfF = () => evaluate(`[...document.querySelectorAll(".fx-eewc")].find((node) => node.textContent.startsWith("F"))?.closest("#cards-top, #cards-middle")?.id ?? null`);
  const layerOfE = () => evaluate(`[...document.querySelectorAll(".fx-eewc")].find((node) => node.textContent.startsWith("E"))?.closest("#cards-top, #cards-middle")?.id ?? null`);
  const heightOf = async () => { const box = await boxOf(CARD); return box == null ? null : Math.round((box.b - box.t) * 10) / 10; }, same = (got, want) => JSON.stringify(got) === JSON.stringify(want);
  const LATE = JST(2024, 1, 1, 23, 59, 55, 500), NEXT = JST(2024, 1, 2, 0, 0, 0, 500);

  // 12 回でページが替わり、地震のカードは動かない
  await fire(JST(2024, 1, 1, 20, 31, 0, 500)); await settle();
  const paged = { shown: await show(sea([NIGHT], [seen(top())])), quake: await boxOf(".fx-quakes"), heights: [await heightOf()], pages: [] };
  for (const count of [1, 11, 1]) { await turns(count); paged.pages.push(await pageOf()); }
  paged.heights.push(await heightOf()); paged.after = await boxOf(".fx-quakes");
  check("P4-TCD-T05 (a) 津波のカードの中のページが 12 回の処理で替わり、高さ 651.5px のままで、地震のカードは動かない", paged.shown && same(paged.pages, ["1/5", "1/5", "2/5"]) && same(paged.heights, [651.5, 651.5]) && paged.quake?.t > 702 && same(paged.quake, paged.after), JSON.stringify(paged));
  // 大津波警報へ上がった石川県能登は 2 ページ目に在り、カード全体の区分も上がるが、描いた最初の画面からそのページで、次の処理でも戻らない（P4-TSA-AC04・AC05 (1)）。上がった区域が途中のページに在るように、330px のカードを上に置いて、上限を 402.5px にする
  const litNames = () => evaluate(`[...document.querySelectorAll("${CARD} .fx-tsunami-name.is-lit")].map((node) => node.textContent)`);
  const RAISED = forecast(NIGHT.rows.map((row) => (row.c === "360" ? areaRow("360", "majorWarning", "5m", REACHED) : row))), capped = (...values) => () => ({ ...sea(...values)(), smokeAbove: 330 }), raisedTo = [];
  await show(sea([])); await turns(1); raisedTo.push(await show(capped([NIGHT], [seen(top())])), await pageOf(), await show(capped([RAISED], [seen(top())])), await pageOf(), await litNames());
  await turns(1); raisedTo.push(await pageOf());
  check("P4-TCD-T05 (a) 大津波警報へ上がると、描いた最初の画面から上がった区域のページで、次の処理でも戻らない", same(raisedTo, [true, "1/11", true, "2/12", ["石川県能登"], "2/12"]), JSON.stringify(raisedTo));
  await show(sea([RAISED], [seen(top())])); // 上のカードを外し、地震のカードを 2 ページ以上に戻す

  // 左の列を押して止めても、津波のカードのページだけは進む（AC05 (2)）
  const quakeHead = () => evaluate(`document.querySelector(".fx-quakes")?.textContent.slice(0, 20) ?? null`), stopped = [];
  const next = await boxOf("#press-next-left"); await tap(next.x, next.y); stopped.push(await quakeHead(), await pageOf());
  await turns(12); stopped.push(await quakeHead(), await pageOf());
  check("P4-TCD-T05 (a) 地震の列を押して止めている間も、津波のカードのページは進む", /停止中/.test(stopped[0]) && stopped[2] === stopped[0] && /^2\//.test(stopped[1]) && /^3\//.test(stopped[3]), JSON.stringify(stopped));

  // P4-TSA-T05: 明るい区域の無い 2 ページ目で最初の海岸の観測が届くと、次の 1 秒の処理で 1 ページ目へ戻る（main.ts が最初の観測の印を渡している事。P4-TSA-AC05 (2)）
  await show(sea([])); await turns(1); const coast = [await show(sea([NIGHT]))]; await turns(13); coast.push(await pageOf(), await litNames(), await show(sea([NIGHT], [seen(top())])), await pageOf()); await turns(1); coast.push(await pageOf());
  check("P4-TSA-T05 明るい区域の無い 2 ページ目で、最初の海岸の観測が届くと、次の処理で 1 ページ目へ戻る", coast[0] && /^2\//.test(coast[1] ?? "") && same(coast[2], []) && coast[3] && /^2\//.test(coast[4] ?? "") && /^1\//.test(coast[5] ?? ""), JSON.stringify(coast));
  // 同じ 2 ページ目で、石川県能登の引き上げと最初の海岸の観測が同じ値で届く。区域のページへは替えず、次の処理で 1 ページ目、その 12 回後に 2 ページ目で石川県能登が明るい（P4-TSA-D-COAST-FIRST）
  await show(sea([])); await turns(1); await show(capped([NIGHT])); await turns(13); const first = [await show(capped([RAISED], [seen(top())])), await pageOf(), await litNames()];
  for (const count of [1, 12]) { await turns(count); first.push(await pageOf(), await litNames()); }
  check("P4-TSA-T05 区分の引き上げと最初の海岸の観測が同じ値で届くと、次の処理で 1 ページ目へ戻り、上がった区域は順番の 2 ページ目で明るい", same(first, [true, "2/12", [], "1/12", [], "2/12", ["石川県能登"]]), JSON.stringify(first));
  // P4-TSA-T05（P4-TSA-AC06・AC07 (3)）: 同じ箱の 2 つ目の区域（石川県加賀）と、到達が折れた区域（福井県）が上がる。背景と、到達の字が背景に隠れない事を、描いた DOM で見る
  const LONG = "第１波の到達を確認した後も高い波が続いている", before = ["360", "361", "370", "350"].map((c) => areaRow(c, "warning", "3m", null, "2024-01-01T20:40:00+09:00")), after = forecast([...before.filter(({ c }) => c === "360" || c === "350"), areaRow("361", "majorWarning", "5m", null, "2024-01-01T20:40:00+09:00"), areaRow("370", "majorWarning", "5m", LONG)]);
  const scaled = (scale, rows) => () => ({ ...sea([rows])(), host: { failure: null, lostFrameAt: null, faults: [], scale } }), bright = [];
  const lookLit = () => evaluate(`(() => { const probe = document.body.appendChild(document.createElement("i")); probe.style.background = "var(--c-surface-edge)"; const edge = getComputedStyle(probe).backgroundColor; probe.remove();
    const nodes = [...document.querySelectorAll("${CARD} .fx-tsunami-areas > *")], own = (node) => node.classList.contains("is-lit"), filled = (node) => getComputedStyle(node).backgroundColor === edge;
    const hidden = nodes.filter((node) => { const range = document.createRange(); range.selectNodeContents(node); const box = range.getBoundingClientRect(); return [box.left + 3, box.right - 3].some((x) => { const over = document.elementsFromPoint(x, (box.top + box.bottom) / 2), at = over.indexOf(node); return at < 0 || over.slice(0, at).some(filled); }); });
    return { lit: nodes.filter((node) => own(node) && node.classList.contains("fx-tsunami-name")).map((node) => node.textContent), wrong: nodes.filter((node) => filled(node) !== (own(node) && !node.classList.contains("fx-tsunami-beside"))).length, folded: nodes.some((node) => own(node) && node.classList.contains("fx-tsunami-at")), beside: nodes.some((node) => own(node) && node.classList.contains("fx-tsunami-beside")), next: nodes.some((node) => own(node) && node.classList.contains("is-next")), hidden: hidden.map((node) => node.textContent) }; })()`);
  for (const scale of [100, 80, 50]) {
    await show(sea([])); await turns(1); await show(scaled(scale, forecast(before))); await show(scaled(scale, after));
    const got = [scale, await lookLit(), await heightOf()]; let gear = await boxOf("#set-gear"); await tap(gear.x, gear.y); const panel = await boxOf("#settings"), card = await boxOf(CARD); got.push(panel != null && panel.l >= card.r);
    gear = await boxOf("#set-gear"); await tap(gear.x, gear.y); await turns(7); got.push((await litNames()).length, (await heightOf()) === got[2]); bright.push(got);
  }
  check("P4-TSA-T05 新着の区域の名前と到達の行だけが surface-edge で、到達の字は隠れず、明るい間も後も高さが同じで、設定の画面は津波のカードに重ならない", bright.every(([, look, , apart, rest, kept]) => look.lit.length === 2 && look.wrong === 0 && look.folded && look.beside && look.next && look.hidden.length === 0 && apart && rest === 0 && kept), JSON.stringify(bright));

  // 描いた DOM の字の大きさ・太さと、行からのはみ出し（AC07 (6)）。表示スケール 80%・50% でも、覆われても同じ形のまま縮む（AC07 (7)）
  const scaledSea = (scale, cards) => () => ({ ...sea([NIGHT], [seen(top())], cards)(), host: { failure: null, lostFrameAt: null, faults: [], scale } }), forms = [];
  for (const scale of [100, 80, 50]) for (const count of [0, 4]) {
    const painted = await show(scaledSea(scale, eews(count))); if (count === 0) { await show(sea([])); await turns(1); await show(scaledSea(scale, [])); }
    forms.push([scale, count, painted, await layerOf(), await evaluate(`(async () => { const card = document.querySelector("${CARD}"), k = ${scale / 100}, { num, boxText } = (await import("/display/tokens.js")).LAYOUT.tsunamiCard, style = (name) => { const node = card.querySelector(name); if (node == null) return null; const { fontSize, fontWeight } = getComputedStyle(node); return fontSize + " " + fontWeight; };
      return [Math.round(card.getBoundingClientRect().height / k * 10) / 10, [...card.querySelectorAll(".row")].filter((row) => row.scrollWidth > row.clientWidth).length, style(".fx-tsunami-num.is-m") === num.m + "px 700", style(".fx-tsunami-box-l") === boxText + "px 700", style(".fx-tsunami-strong") === "30px 700", style(".fx-tsunami-name") === "30px 700"]; })()`), await nameRead()]);
  }
  results.push({ id: "P4-TCD-AC07 描いた字の大きさと、80%・50% の形", status: "Record", detail: JSON.stringify(forms) });
  check("P4-TCD-T05 (f) 100%・80%・50% で、覆われた時も、津波のカードの高さ（倍率で割った値）は 651.5px・896.5px・1734.5px、行のはみ出し 0、字の大きさと太さは token のとおりで、覆われた時だけ縦書きの「津波警報」が出る",
    forms.every(([scale, count, painted, layer, read, covered]) => painted && Math.abs(read[0] - { 100: 651.5, 80: 896.5, 50: 1734.5 }[scale]) <= 0.3 && read[1] === 0 && same(read.slice(2), [true, true, true, true]) && layer === "cards-middle" && same(covered.map((item) => [item.text, item.inside || FONT_DIR == null, item.front]), count === 0 ? [] : [["津波警報", true, true]])), JSON.stringify(forms));

  // 同じページのまま 0 時を過ぎると、日が付く。先にカードの無い画面で 1 回処理し、番号を 1 ページ目へ戻す
  const night = { first: [] };
  await fire(LATE); await settle(); await show(sea([])); await turns(1); night.shown = await show(sea([NIGHT], [seen(top())]));
  for (const ms of [LATE, NEXT]) { await fire(ms); await settle(); night.first.push([await pageOf(), await heightOf(), /最大 (1日 )?16:21/.exec(await words())?.[0]]); }
  check("P4-TCD-T05 (b) 0 時を過ぎると、同じページのまま観測の時刻に「1日」が付き、地震の日付の行の分だけ津波のカードが低くなる", night.shown && same(night.first, [["1/5", 651.5, "最大 16:21"], ["1/5", 606, "最大 1日 16:21"]]), JSON.stringify(night));

  // 日付が替わってから描くまでの押下は効かない。描いた後は前へ出て、もう 1 回で戻る
  const press = { at: [], names: [] };
  await fire(LATE); await settle(); press.shown = await show(sea([NIGHT], [seen(top())], eews(4)));
  const dark = await boxOf(CARD), spot = [dark.r - 12, dark.b - 60];
  press.at.push(await layerOf()); await tap(...spot, "right"); press.at.push(await layerOf());
  press.held = await hold(); await fire(NEXT); for (const type of ["mousePressed", "mouseReleased"]) await mouse(type, ...spot); press.released = await release(); await settle(); press.at.push(await layerOf());
  for (let i = 0; i < 2; i++) { const now = await boxOf(CARD); await tap(now.r - 12, now.b - 60); press.at.push(await layerOf()); press.names.push((await nameRead()).map((item) => item.text)); }
  check("P4-TCD-T05 (c) 右ボタンと、日付が替わってから描くまでの押下では津波のカードは前へ出ず、描いた後は前へ出て、もう 1 回で「津波警報」の箱へ戻る", press.shown && press.held && press.released
    && same(press.at, ["cards-middle", "cards-middle", "cards-middle", "cards-top", "cards-middle"]) && same(press.names, [[], ["津波警報"]]), JSON.stringify(press));

  // 訓練・試験は、覆われても、下の行の右の端の字の全部が見える
  await fire(JST(2024, 1, 1, 20, 31, 0, 500)); await settle();
  const drills = [];
  for (const operation of ["training", "test"]) for (const count of [4, 5]) {
    const rows = ["340", "341", "350"].map((c) => areaRow(c, "warning", "3m", null, "2024-01-01T20:50:00+09:00"));
    const painted = await show(sea([forecast(rows, { operation })], [], eews(count), [redNotice("training"), { ...redNotice("training"), id: "training2" }]));
    drills.push([painted, await heightOf(), await layerOf(), await evaluate(`document.getElementById("status")?.children.length ?? 0`), await probe(`(() => { const node = document.querySelector(".fx-tsunami-foot .fx-tsunami-strong"), card = node?.closest(".card"); if (node == null) return null;
      const r = node.getBoundingClientRect(), front = []; for (let x = r.left + 1; x < r.right; x += 6) for (let y = r.top + 2; y < r.bottom; y += 6) front.push(card.contains(document.elementFromPoint(x, y)));
      return [node.textContent, front.every(Boolean), Math.round(card.getBoundingClientRect().right - r.right)]; })()`)]);
  }
  check("P4-TCD-T05 (d) 訓練・試験のカードが、緊急地震速報 4 件・5 件とお知らせの行 2 つに覆われても、下の行の「訓練」「試験」の全部が見える", same(drills, ["訓練", "訓練", "試験", "試験"].map((word) => [true, 398.5, "cards-middle", 2, [word, true, 24]])), JSON.stringify(drills));

  // 前に出した津波のカードが低くなって F から離れ、F が警報に上がり、0 時の日付で高くなってまた F に重なる。低い時に離れるように、設定した地域のカードの代わりの 330px を上に置く（上限は下の限りの 402.5px）
  const LOW = [[forecast([areaRow("360", "warning", "3m", REACHED)])], [seen(top({ name: cut("とても長い名前の観測点一"), cond: cut("重要"), hCond: cut("上昇中") }))]], over = { heights: [], at: [] }, six = (values, warning = false) => () => ({ ...sea(...values, eews(6).map((card, i) => (i === 5 ? { ...card, warning } : card)))(), smokeAbove: 330 });
  const note = async () => { await settle(); over.heights.push(await heightOf()); over.at.push([await layerOf(), await layerOfF()]); };
  await fire(LATE); await settle(); await show(six([[NIGHT], [seen(top())]]));
  const covered = await boxOf(CARD); await tap(covered.r - 12, covered.t + 300); await note();
  await show(six(LOW)); await note(); await show(six(LOW, true)); await note();
  await fire(NEXT); await note();
  check("P4-TCD-T05 (e) 低くなった間に警報へ上がった F に、0 時の日付で高くなった津波のカードがまた重なると、次の受信を待たずに津波のカードが下がる", same(over.heights, [402.5, 315.5, 315.5, 357]) && same(over.at, [["cards-top", "cards-middle"], ["cards-top", "cards-top"], ["cards-top", "cards-top"], ["cards-middle", "cards-top"]]), JSON.stringify(over));

  // AC07 (7): 製品のカードの行の字を、本物の書体と字の間で量り、置き場と比べる
  const widths = await evaluate(`(async () => { const { tsunamiCards, wide } = await import("/display/tsunami-cards.js"), { areaName } = await import("/display/area-names.js"), { LAYOUT } = await import("/display/tokens.js"), T = LAYOUT.tsunamiCard, ctx = document.createElement("canvas").getContext("2d");
    const base = ${JSON.stringify(sea([])())}, common = ${JSON.stringify(common)}, metres = ${metres}, cut = ${cut}, areaRow = ${areaRow}, forecast = ${forecast};
    const obs = (extra) => ({ ...common, family: "VTSE51", stations: 0, top: null, estimations: [], ...extra }), station = (name, h, extra = {}) => ({ name: cut(name), h: metres(h), hCond: null, cond: null, at: null, ...extra });
    const make = (forecasts, observations, now, state = "confirmed", progress = null) => { const { tsunami } = base.current; return tsunamiCards({ ...base, recovery: { progress }, current: { ...base.current, tsunami: { ...tsunami, items: [{ confirmation: { state, confirmedAt: null } }], wire: { ...tsunami.wire, forecasts, observations } } } }, Date.parse(now + ":00+09:00"))[0](); };
    const width = (text, size, bold) => { ctx.font = (bold ? 700 : 400) + " 100px 'BIZ UDPGothic'"; return (ctx.measureText(text).width + [...text].length * LAYOUT.letterSpacing * 100) * size / 100; };
    const sizeOf = (token) => { const num = /num-(xl|l|m|s)/.exec(token); return num != null ? T.num[num[1]] : token === "tsunami-box-l" ? T.boxText : token === "tsunami-open-m" ? T.num.m : 30; };
    const real = ({ text, token }) => width(text, sizeOf(token ?? ""), /strong|name|beside|-at$|num|box|open|train/.test(token ?? "")), INNER = 492, over = [], seen = new Map(), need = (label, used, room) => { seen.set(label, Math.round((room - used) * 10) / 10); if (used > room) over.push([label, used, room]); };
    const total = (items, gap) => items.reduce((sum, item, i) => sum + (item.token === "tsunami-split" ? T.edge : real(item)) + (i > 0 ? gap : 0), 0);
    const measure = (card) => { for (const row of card.inner.flat()) { const token = row.token ?? "", words = row.texts.flatMap((part) => part.kind === "text" ? [part] : part.texts), label = words.map((item) => item.text).join("|");
      if (/head/.test(token)) { const [title, when] = row.texts; need(label, title.texts.reduce((sum, item) => sum + width(item.text, 40, true) + (item.token === "tsunami-train" ? 2 * T.gap + T.train : 0), T.gap) + when.texts.reduce((sum, item) => sum + width(item.text, 30, false) + (item.token === "tsunami-page" ? T.wide : 0), 0), INNER); }
      else if (/sub-/.test(token)) need(label, total(words, T.wide), INNER);
      else if (/fixed/.test(token)) { const names = row.texts.find((part) => part.kind === "group"), rest = row.texts.filter((part) => part.kind === "text"); if (names == null) need(label, total(rest, T.gap), INNER); else for (const item of names.texts) need(label + " > " + item.text, total([...rest, item], T.gap), INNER); }
      else if (token === "tsunami-group") { const [side, areas] = row.texts, bar = /bar/.test(side.token), room = INNER - (bar ? T.bar : T.box) - T.gap; for (const item of side.texts) need("箱 " + item.text, real(item), T.box - (/open/.test(side.token) ? 2 * T.edge : 0));
        areas.texts.forEach((item, i) => item.token === "tsunami-beside" ? need(areas.texts[i - 1].text + "|" + item.text, total([areas.texts[i - 1], item], T.gap), room) : need(item.text, real(item), room)); }
      else for (const item of words) need(item.text, real(item), INNER); } return card; };
    const line = (row) => row.texts.flatMap((part) => part.kind === "text" ? [part.text] : part.texts.map((item) => item.text)).filter((text) => text !== "").join("|"), rowsOf = (card) => card.inner.flat().map(line);
    const codes = Array.from({ length: 1000 }, (_, i) => String(i)).filter((code) => areaName("tsunamiArea", code) != null), NOW = "2024-01-01T20:50", asked = {};
    for (const h of ["10m超", "3.2m", "巨大"]) for (const arrive of [[null, "2024-01-01T20:44:00+09:00"], [null, "2024-01-02T06:30:00+09:00"], [null, "2024-01-28T20:44:00+09:00"], ["津波到達中と推測"], ["第１波の到達を確認"], ["ただちに津波来襲と予測", "2024-01-01T20:44:00+09:00"]])
      for (const kind of ["majorWarning", "advisory", "forecast"]) for (const found of [[], [obs({ top: station("輪島港", "8.5m以上") })]]) measure(make([forecast([areaRow("360", "warning", "3m"), ...codes.map((c) => areaRow(c, kind, h, ...arrive))])], found, NOW));
    asked.beside = [areaRow("360", "warning", "3m", "津波到達中と推測"), areaRow("750", "warning", "3m", null, "2024-01-02T06:30:00+09:00")].map((row) => { const card = measure(make([forecast([row])], [], NOW)); return [rowsOf(card).at(-1), card.forms[0].head[0].height]; });
    asked.fixed = rowsOf(measure(make([forecast(["100", ...Array.from({ length: 28 }, () => "360")].map((c) => areaRow(c, "warning", "10m超")))], [obs({ top: station("輪島港", "8.5m以上") })], NOW))).slice(1, 3);
    const paged = (count, kind, reportTime, ...state) => { for (let n = 1; n < 1000; n++) { const card = make([forecast(Array.from({ length: n }, () => areaRow("360", kind, "3m", null, "2024-01-01T20:44:00+09:00")), { reportTime })], [], NOW, ...state); if (card.inner.length === count) return measure(card); } return null; };
    asked.heads = [[24, 24, "advisory", "2024-01-01T07:30:00+09:00"], [33, 24, "majorWarning", common.reportTime, "partial"], [33, 24, "majorWarning", common.reportTime, "confirmed", [{ unit: "U-T", state: "unsatisfied" }]], [120, 100, "majorWarning", "2024-01-01T20:44:00+09:00"]].map(([count, page, ...rest]) => line(paged(count, ...rest).inner[page - 1][0]));
    asked.heads.push(line(measure(make([forecast([areaRow("360", "majorWarning", "3m")], { operation: "training", reportTime: "2024-01-01T07:13:00+09:00" })], [], NOW)).inner[0][0]));
    asked.sea = rowsOf(measure(make([forecast([areaRow("360", "majorWarning", "3m")])], [obs({ family: "VTSE52", reportTime: "2024-01-28T20:44:00+09:00", top: station("岩手沖90kmA", "0.5m", { cond: cut("重要"), hCond: cut("上昇中"), at: "2024-01-28T20:44:00+09:00" }), estimations: [{ c: "360", first: { raw: null, cond: null }, h: metres("8.5m以上"), hCond: null, cond: null }] })], "2024-01-29T10:00"))).filter((row) => /推定|岩手沖|最大/.test(row));
    // 折る所を決める見積もりは、どの字でも実の幅より小さくない（AC07 (7)）
    const small = [...new Set([...codes.map((code) => areaName("tsunamiArea", code)).join(""), ..."0123456789mkA./: 　・／…超以上巨大高い推定中観測点不明最大重要上昇中津波到達第波確認"])].filter((ch) => wide(ch, 100) + 0.001 < width(ch, 100, true));
    return { small, codes: codes.length, measured: seen.size, over: over.slice(0, 10), least: [...seen].sort((a, b) => a[1] - b[1]).slice(0, 10), asked }; })()`);
  results.push({ id: "P4-TCD-AC07 (7) 量った余り（px）の少ない順と、決めた組の字", status: "Record", detail: JSON.stringify(widths) });
  if (FONT_DIR != null) check("P4-TCD-AC07 (7) 予報区の名前の全部と決めた組で、製品のカードの行の字が、本物の書体で置き場に入る", widths != null && widths.codes >= 66 && widths.measured > 300 && widths.over.length === 0 && widths.small.length === 0
    && same(widths.asked, { beside: [["3m|石川県能登|津波到達中と推測", 274], ["3m|大分県瀬戸内海沿岸|2日 06:30", 315.5]], fixed: ["予想|10m超|北海道太平洋沿岸東部", "ほか28区域|観測|8.5m以上|輪島港"],
      heads: ["津波注意報|07:30 発表|24/24", "大津波警報|情報が未確認|24/33", "大津波警報|再取得失敗|24/33", "大津波警報|20:44 発表", "訓練|大津波警報|07:13|訓練"], sea: ["推定　8.5m以上|28日 20:44", "岩手沖90kmA　0.5m　重要　上昇中", "最大 28日 20:44"] }), "上の行の値");

  // P4-TSS-T04（P4-TSS-AC02・AC03）: 観測点の表を、製品の配る側の詳細の経路から取る。main.ts の要求・打ち切り・描き直しは、ここだけが見る
  {
  const hex = (n) => n.toString(16).padStart(64, "0"), report = (id, rev, stations, value = top(), family = "VTSE51") => ({ ...seen(value), family, stations, ref: { id: hex(id), rev: hex(rev) } });
  // 能登 20:30 の 26 地点の名前と高さの字（表 §1）。時刻は作り物
  const NOTO = [...["小樽市忍路 微弱", "岩内港 0.2m", "奥尻島松江 微弱", "奥尻島奥尻港 0.5m", "瀬棚港 0.6m", "江差 0.3m", "深浦 0.3m", "酒田 0.8m", "飛島 0.4m", "新潟 0.3m", "柏崎市鯨波 0.4m", "佐渡市鷲崎 0.3m", "富山 0.8m", "七尾港 観測中", "輪島港 1.2m以上", "金沢 0.9m",
    "敦賀港 0.4m", "舞鶴 0.3m", "豊岡市津居山 0.4m", "隠岐西郷 0.3m", "利尻島沓形港 0.2m", "秋田 0.2m", "岩美町田後 0.2m", "境港市境 0.2m", "対馬比田勝 0.1m", "浜田 0.2m"]].map((words) => words.split(" "));
  const station = ([name, height], i) => ({ code: String(i), name, areaCode: null, areaName: null, sensor: null, firstHeight: { arrivalTimeRaw: "2024-01-01T16:20:00+09:00", initial: "押し", condition: null },
    maxHeight: { dateTimeRaw: "2024-01-01T16:40:00+09:00", condition: /m/.test(height) ? null : height, height: /m/.test(height) ? { value: { kind: "number", value: parseFloat(height), raw: String(parseFloat(height)) }, condition: null, description: height } : null } });
  const pageOk = (list) => ({ id, revision, page }) => ({ kind: "ok", part: "stations", id, revision, page, pageCount: Math.max(1, Math.ceil(list.length / 100)), itemCount: list.length, items: list.slice(page * 100, page * 100 + 100).map((item, i) => ({ index: page * 100 + i, item })), omitted: [] });
  const noto = pageOk(NOTO.map(station));
  // 画面の側の要求の記録。open は止めた要求を送り、drop は送らないまま、次に出る要求から止めるのをやめる
  const asks = (from) => evaluate(`window.__asks.slice(${from})`), count = () => evaluate(`window.__asks.length`), asked = async (from) => (await asks(from)).map(({ id, revision, page, dropped }) => [Number(`0x${id}`), Number(`0x${revision}`), page, dropped]);
  const arrives = (total) => until(`window.__asks.length >= ${total}`), open = () => evaluate(`(window.__open(), window.__shut = null, true)`), drop = () => evaluate(`(window.__shut = null, true)`);
  const pageIs = (text) => until(`document.querySelector(".fx-tsunami-page")?.textContent === ${JSON.stringify(text)}`), pagesAre = (count) => until(`document.querySelector(".fx-tsunami-page")?.textContent.endsWith("/${count}") === true`), faultWords = "観測点の一覧を表示できません";
  const later = async (ms) => { server.heartbeat(); await evaluate(`(window.__still += ${ms}, true)`); await turns(1); }, noDetailFault = () => evaluate(`!document.body.textContent.includes("詳細を表示できません")`), wave = {};
  await fire(JST(2024, 1, 1, 20, 31, 0, 500)); await settle(); await show(sea([])); await turns(1);

  // (a) 一覧がそろうとページが増える。見出しを採ってから増えたページが描かれるまでの長さも 1 回量る
  let from = await count(); detailAnswer = noto;
  await evaluate(`(() => { new MutationObserver((_, watch) => { if (document.querySelector(".fx-tsunami-page")?.textContent === "1/10") { window.__listed = performance.now(); watch.disconnect(); } }).observe(document.body, { subtree: true, childList: true, characterData: true }); return true; })()`);
  wave.first = [await show(sea([NIGHT], [report(1, 1, 26)])), await pageIs("1/10"), await asked(from)];
  results.push({ id: "P4-TSS-AC05 (1) 見出しを採ってから、一覧の在るページが描かれるまで（26 地点、手元の smoke、ms）", status: "Record", detail: String(await evaluate(`window.__listed - performance.getEntriesByName("fleq:s0:received:smoke:${sequence}", "mark")[0].startTime`)) });
  // 観測点のページの時に次の版。遅い答えの間は一覧が無く、次の処理で 1 ページ目へ戻り、届くとその場で描き直す
  await turns(5 * 12 + 1); from = await count(); await evaluate(SHUT_ASKS);
  wave.next = [await pageOf(), await show(sea([NIGHT], [report(1, 2, 26)])), await pageOf()]; await turns(1); wave.next.push(await pageOf()); await open(); wave.next.push(await pageIs("1/10"), await asked(from));
  // 版の替わりと同時の 503。30 秒の前は要求せず、後の 1 秒の処理で取り直す。画面の時計は、止めて手で進める
  from = await count(); detailAnswer = refuse("unavailable"); await evaluate(`(window.__still = performance.now(), true)`);
  wave.fault = [await show(sea([NIGHT], [report(1, 3, 26)])), await pageIs("1/6"), await noDetailFault()]; await turns(5 * 12); wave.fault.push(await pageOf(), (await words()).includes(faultWords));
  detailAnswer = noto; await later(29_900); wave.fault.push((await asked(from)).length); await later(200); wave.fault.push(await pageIs("6/10"), (await words()).includes(faultWords), await asked(from), await noDetailFault(), (await asks(from)).map(({ streamId }) => streamId)); await evaluate(`(window.__skew += 31_000, window.__still = null, true)`);
  check("P4-TSS-T04 (a) 一覧がそろうとページが増え、次の版で 1 ページ目へ戻り、503 で 1 行に替わり、30 秒の後の取り直しで一覧が出る", same(wave, {
    first: [true, true, [[1, 1, 0, false]]], next: ["6/10", true, "5/5", "1/5", true, [[1, 2, 0, false]]], fault: [true, true, true, "6/6", true, 1, true, false, [[1, 3, 0, false], [1, 3, 0, false]], true, ["smoke", "smoke"]] }), JSON.stringify(wave));

  // P4-SET-T05 (p): 版が字でない見出しをはさんでも、次の正しい版で 1 ページ目へ戻る
  const mend = [await show(sea([NIGHT], [report(1, 4, 26)])), await pagesAre(10)]; await turns(1); await turns(5 * 12); mend.push(await pageOf(), await show(sea([NIGHT], [{ ...report(1, 5, 26), ref: { id: hex(1), rev: { toString: null } } }])), (await words()).includes("輪島港"), await show(sea([NIGHT], [report(1, 6, 26)])), await pagesAre(10)); await turns(1); mend.push(await pageOf());
  check("P4-SET-T05 (p) 観測点の一覧を見ている時に、版が壊れた見出しと正しい新しい版が続いても、一覧がそろい、1 ページ目へ戻る。壊れた見出しの間も輪島港の観測は出ている", same(mend, [true, true, "6/10", true, true, true, true, "1/10"]), JSON.stringify(mend));

  // 要求の順と打ち切り: 250 地点は 3 回、見出し 2 つは 1 つずつ、途中の版の替わりは前の要求をその場で切る、409 の後の版の替わりはすぐ
  const many = pageOk(Array.from({ length: 250 }, (_, i) => station([`観測点${i}`, "0.5m"], i))), order = {};
  from = await count(); detailAnswer = (ask) => (ask.id === hex(2) ? many : noto)(ask);
  order.pages = [await show(sea([NIGHT], [report(2, 1, 250), report(3, 1, 26, top(), "VTSE52")])), await arrives(from + 4), await until(`window.__asks.every(({ live }) => !live)`), await asked(from)];
  from = await count(); await evaluate(SHUT_ASKS);
  order.cut = [await show(sea([NIGHT], [report(2, 2, 250)])), await arrives(from + 1)]; detailAnswer = refuse("versionChanged"); await drop();
  order.cut.push(await show(sea([NIGHT], [report(2, 3, 250)])), await arrives(from + 2), await pagesAre(6), await asked(from));
  detailAnswer = noto; order.after409 = [await show(sea([NIGHT], [report(2, 4, 26)])), await pagesAre(10), (await asked(from)).length];
  check("P4-TSS-T04 複数ページと 2 つの見出しは 1 要求ずつ、版の替わりで前の要求が切れ、409 の後は次の版ですぐ取る", same(order, {
    pages: [true, true, true, [[2, 1, 0, false], [3, 1, 0, false], [2, 1, 1, false], [2, 1, 2, false]]], cut: [true, true, true, true, true, [[2, 2, 0, true], [2, 3, 0, false]]], after409: [true, true, 3] }), JSON.stringify(order));

  // 描く前に値を 2 つ受けても、1 つ目で付いた「1 ページ目へ戻る」印は残る
  await turns(5 * 12 + 1); const twice = [await pageOf(), await hold()];
  for (let i = 0; i < 2; i++) twice.push(await deliver({ ...sea([NIGHT], [report(2, 5, 0)])(), sequence: ++sequence }));
  twice.push(await release()); await settle(); twice.push(await pageOf()); await turns(1); twice.push(await pageOf());
  check("P4-TSS-T04 描く前に値を 2 つ受けても、次の 1 秒の処理で 1 ページ目へ戻る", same(twice, ["6/10", true, true, true, true, "5/5", "1/5"]), JSON.stringify(twice));

  // 2/2 の観測点のページを見ている間に、同じ区分の区域の追加（一覧が 2 ページ目から 3 ページ目へずれる）と観測の続報が、描く前に続けて届く。逆の順、間に津波の替わらない値をはさむ列、左の列を止めた時も同じ。
  // 区域のページを見ている間に、描く前に続報が届いた時は、1 ページ目へ戻らず、足された区域の在る 2 ページ目へ替わって、そこから 12 秒を数える（P4-TSS-AC03 (4)、P4-TSA-AC04）
  detailAnswer = pageOk([station(["海岸の観測点", "0.5m"], 0)]);
  const spread = (count, rev) => sea([forecast(["360", "361", "350", "370", "340", "341", "240", "520"].slice(0, count).map((c) => areaRow(c, "warning", "3m")))], [report(7, rev, 1)]), seen2 = {};
  for (const [name, page, held, steps] of [["追加→続報", 2, false, [[8, 1], [8, 2]]], ["続報→追加", 2, false, [[7, 2], [8, 2]]], ["追加→同じ値→続報", 2, false, [[8, 1], [8, 1], [8, 2]]], ["止めた列", 2, true, [[8, 1], [8, 2]]], ["区域のページ", 1, false, [[8, 1], [8, 2]]]]) {
    await show(sea([])); await turns(1); await show(spread(7, 1)); await pageIs("1/2"); await turns(page === 1 ? 5 : 13);
    if (held) { const next = await boxOf("#press-next-left"); await tap(next.x, next.y); }
    const got = [await pageOf(), await hold()];
    for (const step of steps) { sequence += 1; got.push(await deliver({ ...spread(...step)(), sequence })); } // 番号を進めてから値を作る。先に作ると、1 つ目の値が前と同じ内容版になり、区域の追加が判定に入らない
    got.push(await release()); await settle(); await pagesAre(3); await turns(1); got.push(await pageOf()); await turns(page === 1 ? 6 : 11); got.push(await pageOf()); await turns(1); got.push(await pageOf()); seen2[name] = [got[0], got.slice(1, -3).every(Boolean), ...got.slice(-3)];
    if (held) { const back = await boxOf(".is-resume"); if (back != null) await tap(back.x, back.y); }
  }
  check("P4-TSS-T04 観測点のページを見ている間に、描く前に区域の追加と観測の続報が続けて届いても、1 ページ目へ戻る。区域のページを見ている時は、足された区域の在る 2 ページ目へ替わり、戻らない", same(seen2, {
    "追加→続報": ["2/2", true, "1/3", "1/3", "2/3"], "続報→追加": ["2/2", true, "1/3", "1/3", "2/3"], "追加→同じ値→続報": ["2/2", true, "1/3", "1/3", "2/3"], "止めた列": ["2/2", true, "1/3", "1/3", "2/3"], "区域のページ": ["1/2", true, "2/3", "2/3", "2/3"] }), JSON.stringify(seen2));
  detailAnswer = noto; await show(sea([])); await turns(1); await show(sea([NIGHT], [report(2, 5, 0)]));

  // 5 秒: 下の限りは画面の時計で、上の限りは製品が渡す値で見る
  from = await count(); await evaluate(SHUT_ASKS);
  const late = [await show(sea([NIGHT], [report(2, 6, 26)])), await until(`window.__asks.at(-1).dropped`, 60_000), await pagesAre(6)], [{ ms: held }] = await asks(from); await drop();
  check("P4-TSS-T04 答えの来ない要求は 5 秒で切れて、1 行が出る", same(late, [true, true, true]) && held >= 4_900 && (await evaluate(`window.__limit`)) === 5_000, JSON.stringify([late, held]));

  // (b) 覆いと、描くまでの押下
  const quiet = pageOk(["七尾港", "輪島港", "富山", "金沢"].map((name, i) => station([name, "観測中"], i))), one = [forecast([areaRow("360", "warning", "3m", "津波到達中と推測")])];
  const six = (warning) => Array.from({ length: 6 }, (_, i) => eewCard(i, { warning: warning && i === 5 })), under = (rev, warning) => () => ({ ...sea(one, [report(4, rev, 4, null)], six(warning))(), smokeAbove: 376 });
  const over = []; const note = async () => { await settle(); over.push([await heightOf(), await layerOf(), await layerOfF()]); };
  const pressCard = async () => { const box = await boxOf(CARD); await tap(box.r - 12, box.t + 60); };
  detailAnswer = quiet; await show(under(1, false)); await until(`document.querySelector(".fx-tsunami-page") != null`); await note(); const place = await boxOf(CARD);
  await pressCard(); await note();
  await evaluate(SHUT_ASKS); await show(under(2, false)); await note(); await show(under(2, true)); await note();
  // 押す所は、F に覆われた地震のカード（描いてある画面のままなら、押すと前へ出る）
  const layerOfQuake = () => evaluate(`document.querySelector(".fx-quakes")?.parentElement.id ?? null`), low = await boxOf(".fx-quakes"), spot = [low.r - 12, low.t + 60], quakeAt = [await layerOfQuake()];
  const blocked = [await hold()]; await open(); blocked.push(await until(`window.__held.length > 0`));
  for (const type of ["mousePressed", "mouseReleased"]) await mouse(type, ...spot); blocked.push(await release()); await note(); quakeAt.push(await layerOfQuake()); await pressCard(); await note();
  results.push({ id: "P4-TSS-T04 (b) 津波のカードの場所", status: "Record", detail: JSON.stringify(place) });
  check("P4-TSS-T04 (b) 一覧が消えて縮んだ間に警報へ上がった F は、一覧がそろって伸びても前に残り、描くまでの押下は効かず、描いた後の押下は効く", same(over, [[365, "cards-middle", "cards-top"], [365, "cards-top", "cards-middle"], [274, "cards-top", "cards-top"], [274, "cards-top", "cards-top"], [365, "cards-middle", "cards-top"], [365, "cards-top", "cards-middle"]])
    && place.t === 433 && same(blocked, [true, true, true]) && same(quakeAt, ["cards-middle", "cards-middle"]), JSON.stringify({ over, blocked, quakeAt }));
  // 手前へ上げた津波のカードの後ろに下がっていない E が警報になり、その後に一覧がそろって伸びた津波のカードが、E を初めて覆う（P4-TSS-AC05 (11)）
  const five = (warning) => sea(one, [report(4, 3, 4, null)], six(false).slice(0, 5).map((card, i) => (i === 4 ? { ...card, warning } : card))), grown = [];
  const grow = async () => { await settle(); grown.push([await layerOf(), await layerOfE(), await probe(`[document.querySelector("${CARD}"), [...document.querySelectorAll(".fx-eewc")].find((node) => node.textContent.startsWith("E"))].map((node) => { const r = node.getBoundingClientRect(); return [r.top, r.bottom, node.closest(".dim") != null]; })`)]); };
  await show(sea([])); await evaluate(SHUT_ASKS); await show(five(false)); await pressCard(); await grow(); await show(five(true)); await grow(); await open(); await until(`document.querySelector(".fx-tsunami-page") != null`); await grow();
  check("P4-TSS-T04 (b) 手前の津波のカードは、一覧がそろって伸びると、先に警報になった E の上端 71.5px を覆い、E の全体が暗くなる", same(grown, [["cards-top", "cards-top", [[40, 314, false], [379, 701, false]]], ["cards-top", "cards-top", [[40, 314, false], [379, 701, false]]], ["cards-top", "cards-middle", [[40, 450.5, false], [379, 701, true]]]]), JSON.stringify(grown));
  check("P4-TSS-T04 同時に出ている要求は、いつも 1 つまで", (await evaluate(`window.__most`)) === 1, String(await evaluate(`window.__most`)));
  closing = sea([NIGHT], [report(5, 1, 26), report(6, 1, 26, top(), "VTSE52")])();
  detailAnswer = refuse("unavailable");
  }
  // P4-SC3-T05（P4-SC3-AC03〜AC06）: 発表が画面を開いた後の地震を先頭に足した値を送る。区切りの日付が付くように、発生は前の日にする（合成）
  {
  const newer = (count, extra = {}) => { const base = quakeSnapshot(0), { earthquake } = base.current, rows = Array.from({ length: count }, (_, i) => ({ ...quakeRows[0], eventId: `new${count - i}`, origin: "2023-12-31T23:50:00+09:00", reportTime: "2099-01-01T00:00:00+09:00" }));
    return { ...base, ...extra, sequence, current: { ...base.current, earthquake: { ...earthquake, wire: { ...earthquake.wire, rows: [...rows, ...quakeRows].slice(0, 55) } } } }; }; // 送る側の上限の 55 行
  // 明るい範囲（擬似要素）の矩形と色。左右と上下は、カードの面と、同じ行の日付の区切りからの間
  const lit = () => probe(`(() => { const rows = [...document.querySelectorAll(".fx-quakes .fx-quake-row")], at = rows.findIndex((row) => row.classList.contains("is-lit")), row = rows[at]; if (row == null) return null;
    const body = row.querySelector(".fx-quake-body"), style = getComputedStyle(body, "::before"), b = body.getBoundingClientRect(), chip = row.querySelector(".fx-int").getBoundingClientRect(), card = document.querySelector(".fx-quakes").getBoundingClientRect(), day = row.querySelector(".fx-quake-day"), dayBottom = day.getBoundingClientRect().bottom;
    const l = b.left + parseFloat(style.left), t = b.top + parseFloat(style.top), r = l + parseFloat(style.width), e = t + parseFloat(style.height), round = (n) => Math.round(n * 10) / 10;
    return { at, count: rows.filter((item) => item.classList.contains("is-lit")).length, color: style.backgroundColor, out: [chip.left - l, r - b.right, chip.top - t, e - b.bottom].map(round), inside: l > card.left + 2 && r < card.right - 2 && e < card.bottom - 2, day: day.textContent, clear: t >= dayBottom }; })()`);
  const LEFT = ".mark.head span", ARRIVED = ".fx-quake-arrived", heads = async () => (await probe(quakeRead))?.head.join(" "), press = async (selector) => { const box = await boxOf(selector); if (box != null) await tap(box.x, box.y); };
  // 緊急地震速報の地図は、描く 1 回に 1 度だけ作り、受信の処理では作らない（P4-EMAP-AC06 (2)）。項目は、場面ごとの [描いた回数, 地図を作った回数]
  const maps = {}; let mapsAt = await evaluate(`[window.__renders, window.__calls.eewMap ?? 0]`);
  const counted = async (name) => { const at = await evaluate(`[window.__renders, window.__calls.eewMap ?? 0]`); if (name != null) maps[name] = at.map((value, i) => value - mapsAt[i]); mapsAt = at; };
  const drawnHeads = `(window.__heads ??= []).push(document.querySelector(".mark.head")?.textContent)`;
  await show(() => quakeSnapshot(0)); if ((await boxOf(".is-resume")) != null) await press(".is-resume");
  for (let i = 0; i < 5 && !(await heads()).includes(" 2/5 "); i++) await press(LEFT);
  await press(LEFT); await press(".is-resume");
  const auto = { before: await heads(), height: await evaluate(`document.querySelector(".fx-quakes").offsetHeight`) };
  await evaluate(`window.__heads = []; window.__watch = new MutationObserver(() => { ${drawnHeads}; }); window.__watch.observe(document.querySelector(".fx-quakes"), { childList: true }); true`);
  await counted(); await show(() => newer(1)); await counted("新着"); auto.drawn = await evaluate(`window.__watch.disconnect(), [...new Set(window.__heads)]`); auto.after = await heads(); auto.lit = await lit();
  auto.turned = [await turns(6), (await lit())?.count ?? 0, await turns(1), await lit()]; await counted("明るさが終わる"); auto.turned.push(await turns(6), await heads());
  const box = { at: 0, count: 1, color: "rgb(59, 65, 82)", out: [14, 14, 5, 5], inside: true, day: "12月31日", clear: true };
  check("P4-SC3-T05 (a) 3/5 の時に新しい地震が届くと、描いた最初の画面が 1/5 で、その地震だけが左右 14px・上下 5px 外まで明るく、7 回目の処理で消えて、13 回目で 4/5", auto.before === "地震 24時間 3/5 58 件" && JSON.stringify(auto.drawn) === JSON.stringify(["1/5"]) && auto.after === "地震 24時間 1/5 58 件"
    && JSON.stringify(auto.lit) === JSON.stringify(box) && JSON.stringify(auto.turned) === JSON.stringify([0, 1, 1, null, 1, "地震 24時間 4/5 58 件"]), JSON.stringify(auto));
  for (let i = 0; i < 5 && !(await heads()).includes(" 3/5 "); i++) await press(LEFT);
  const stop = { before: await heads(), card: await boxOf(".fx-quakes"), at: [await boxOf(".fx-quake-head"), await boxOf(LEFT)] };
  await show(() => newer(2)); stop.after = await heads(); stop.lit = await lit(); stop.badge = await boxOf(ARRIVED); stop.number = await boxOf(LEFT); stop.same = JSON.stringify([await boxOf(".fx-quake-head"), stop.number]) === JSON.stringify(stop.at);
  await counted(); await press(ARRIVED); await counted("「新着あり」を押す"); stop.pressed = await heads(); stop.shown = await lit();
  check("P4-SC3-T05 (b) 止めた 3/5 に届くと、見出しの右端に「新着あり」（高さ 37.5）が出て、見出しの場所・高さと「3/5」は替わらない。押すと 1/5 で止まったまま、足された地震だけが明るい", stop.before === "地震 24時間 3/5 停止中" && stop.after === "地震 24時間 3/5 新着あり" && stop.lit == null && stop.same
    && stop.badge != null && Math.abs(stop.badge.b - stop.badge.t - 37.5) < 0.6 && Math.abs(stop.card.r - 26 - stop.badge.r) < 0.1 && stop.badge.l - stop.number.r >= 12 && stop.pressed === "地震 24時間 1/5 停止中" && JSON.stringify(stop.shown) === JSON.stringify(box), JSON.stringify(stop));
  await turns(7); await press(LEFT); await press(".is-resume");
  sequence += 1; server.publishWire(newer(2, { streamId: "again" }), true);
  const again = [await until(`performance.getEntriesByName("fleq:s0:painted:again:${sequence}", "mark").length === 1`), await heads(), await lit()];
  check("P4-SC3-T05 (c) streamId の替わった同じ値では、ページも明るさも替わらない", JSON.stringify(again) === JSON.stringify([true, "地震 24時間 2/5 58 件", null]), JSON.stringify(again));
  // (d) 緊急地震速報 4 件で暗い左の列（上に 293px の箱を置き、地震のカードの見出しを見せる）。上げた列は、「新着あり」を押しても戻らない（DS-LAYER-91）
  const covered = (count) => () => { const base = newer(count); return { ...base, smokeSlots: 4, smokeQuake: { ...base.smokeQuake, beside: 293 } }; };
  const layerNow = () => evaluate(`[document.querySelector(".fx-quakes").parentElement.id, document.querySelector(".fx-quakes").classList.contains("dim")]`), over = async () => [(await heads()).split(" ").slice(2).join(" "), ...await layerNow(), (await lit())?.count ?? 0];
  await show(covered(2)); const raise = { all: (await heads()).split(" ")[2].split("/")[1], seen: [] };
  await show(covered(3)); raise.seen.push(await over()); await press(LEFT); raise.seen.push(await over());
  await press(LEFT); await press(LEFT); raise.seen.push(await over()); await counted(); await show(covered(4)); await counted("手前へ上げた時の新着"); raise.seen.push(await over()); await press(ARRIVED); raise.seen.push(await over());
  check("P4-SC3-T05 (d) 暗い間の新着は明るくならず、カードを押して手前へ上げると 1 ページ目で明るい。上げたまま 3 ページ目で止め、次の新着の「新着あり」を押しても、列は手前のまま 1 ページ目が明るい", Number(raise.all) >= 3
    && JSON.stringify(raise.seen.slice(1)) === JSON.stringify([[`1/${raise.all} 58 件`, "cards-top", false, 1], [`3/${raise.all} 停止中`, "cards-top", false, 0], [`3/${raise.all} 新着あり`, "cards-top", false, 0], [`1/${raise.all} 停止中`, "cards-top", false, 1]])
    && raise.seen[0][1] === "cards-middle" && raise.seen[0][2] === true && raise.seen[0][3] === 0, JSON.stringify(raise));
  // (e) その場で描く（P4-SC3-AC06 (3)）。同じ evaluate の中（次のコマの前）で読む。予約済みの描画は取り消し、キーで選んでいた枠は残らない
  await show(() => newer(4)); if ((await boxOf(".is-resume")) != null) await press(".is-resume"); for (let i = 0; i < 5 && !(await heads()).includes(" 3/5 "); i++) await press(LEFT);
  await show(() => newer(5)); const HEAD = `[...document.querySelector(".fx-quake-head").querySelectorAll("span")].filter((node) => node.childElementCount === 0).map((node) => node.textContent).join(" ")`;
  const spot = { before: await heads(), chosen: await choose("press-next-left") };
  spot.now = await evaluate(`(() => { const button = document.querySelector(${JSON.stringify(ARRIVED)}).parentElement, renders = window.__renders; window.__requestFrame();
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
    return [${HEAD}, document.querySelectorAll(".is-lit").length, window.__renders - renders, window.__count().frames, document.querySelector("button:focus-visible")?.id ?? null]; })()`);
  check("P4-SC3-T05 (e) 「新着あり」を押した同じ処理の中で、もう 1/5 が描かれて明るい。描くのは 1 回だけで、キーの枠は残らない", spot.before === "地震 24時間 3/5 新着あり" && spot.chosen === "press-next-left" && JSON.stringify(spot.now) === JSON.stringify(["地震 24時間 1/5 停止中", 1, 1, 0, null]), JSON.stringify(spot));
  // (f) 受けてまだ描いていない値が在る時に自動へ戻る。painted の印は、次のコマの処理ではまだ付かず、その次で付く
  await settle(); await press(LEFT); await press(LEFT); const auto2 = { before: await heads(), turns: await turns(600), still: await heads(), held: await hold() }; await counted(); sequence += 1; auto2.received = await deliver(newer(6));
  auto2.now = await evaluate(`(() => { window.__paging = true; window.__lastTimeout.run(); window.__paging = false; const marks = () => performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length, next = () => { for (const fn of window.__held.splice(0)) fn(performance.now()); return marks(); };
    return [${HEAD}, document.querySelectorAll(".is-lit").length, marks(), next(), next()]; })()`);
  auto2.released = await release(); await settle(); await counted("描く前の値が在る時の自動の戻り");
  check("P4-SC3-T05 (f) 描いていない値が在る時の自動の戻りは、同じ処理の中でその値の新着のページを描く", auto2.before === "地震 24時間 3/5 停止中" && auto2.still === auto2.before && auto2.held && auto2.received && auto2.released && JSON.stringify(auto2.now) === JSON.stringify(["地震 24時間 1/5 58 件", 1, 0, 0, 1]), JSON.stringify(auto2));
  check("P4-EMAP-AC06 (2) 緊急地震速報の地図を作るのは、描く 1 回に 1 度だけ", Object.keys(maps).length === 5 && Object.values(maps).every(([renders, made]) => renders > 0 && made === renders), JSON.stringify(maps));
  }
  // P4-SET-T05（P4-SET-AC04・AC05）: 設定の歯車と枠。右の列は警報のカード。desk は FlEq の保存の列の代わりで、届いた順に 1 件ずつ保存し、保存できたら公開する
  {
  const now = { displayScale: 100, tsunamiBlink: true, cards: [], warned: warnItems }, sent = [], asked = [], saved = [], scaleAt = (value) => `#set-displayScale-${value}`, GEAR = "#set-gear", PANEL = "#settings";
  const wire = (version = "p4-display-wire-v3") => { const base = sea([], [], now.cards)(), full = (items) => ({ delivery: "full", wire: { items } }); sequence += 1;
    return { ...base, schemaVersion: version, sequence, host: { ...HOST, scale: now.displayScale, ...(now.tsunamiBlink ? {} : { tsunamiBlink: false }) }, smokeWarning: true, current: { ...base.current, weatherCurrent: { ...base.current.weatherCurrent, ...full(now.warned) }, landslide: { ...base.current.landslide, ...full([]) } } }; };
  const put = (values = {}) => { Object.assign(now, values); server.publishWire(wire(), true); return until(`performance.getEntriesByName("fleq:s0:painted:smoke:${sequence}", "mark").length === 1`); };
  // answer は次に届く 1 件の答え方。hush が真の間は、保存しても公開しない（公開が遅れる場面）
  let line = Promise.resolve(), answer = async () => "saved", hush = false;
  desk.save = (key, value) => { sent.push(value); asked.push([key, value]); const mine = answer; return line = line.then(async () => { const result = await mine(); if (result === "saved") { saved.push(value); if (!hush) void put({ [key]: value }); } return result; }); };
  const gate = () => { let open; const shut = new Promise((done) => { open = done; }); answer = () => shut; return open; };
  const tapOn = async (selector, button) => { const box = await boxOf(selector); if (box != null) await tap(box.x, box.y, button); };
  // 枠の [今の値の印, 項目ごとの字, 選択肢を押せるか]。枠が無ければ null
  const look = () => evaluate(`(() => { const root = document.querySelector("${PANEL}"); if (root == null) return null; const choices = [...root.querySelectorAll("[aria-pressed]")];
    return [choices.filter((node) => node.getAttribute("aria-pressed") === "true").map((node) => node.textContent).join(" "), [...root.querySelectorAll(".fx-set-word")].map((node) => node.textContent), choices.every((node) => node.getAttribute("aria-disabled") === "false")]; })()`);
  const looks = async (wanted, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (same(await look(), wanted)) return true; await sleep(30); } return false; };
  const SAVING = "保存しています", REFUSED = "保存できませんでした", UNKNOWN = "保存できたか確かめられません", want = (scale, word = "", free = true) => [`${scale}% 点滅させる`, [word, ""], free];
  const place = async (selector) => { const box = await boxOf(selector); return box == null ? null : [box.l, box.t, box.r - box.l]; };
  const near = (got, wanted) => got != null && got.every((value, i) => Math.abs(value - wanted[i]) < 0.06);
  const begin = async () => { await line; answer = async () => "saved"; hush = false; await put({ displayScale: 100, tsunamiBlink: true, cards: [] }); if (await look() != null) await tapOn("#set-close"); await tapOn(GEAR); sent.length = asked.length = saved.length = 0; };
  // 枠の中の、右か左へはみ出した字と、枠の下端
  const spill = () => probe(`(() => { const root = document.querySelector("${PANEL}"), box = root.getBoundingClientRect(), wrong = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node != null; node = walk.nextNode()) { const range = document.createRange(); range.selectNodeContents(node); if ([...range.getClientRects()].some((r) => r.right > box.right - 4 || r.left < box.left + 4)) wrong.push(node.data.slice(0, 20)); }
    return { wrong, bottom: box.bottom, sources: root.querySelectorAll(".fx-set-source").length }; })()`);

  await put();
  const open = { gear: await place(GEAR), closed: await look() }; await tapOn(GEAR, "right"); open.right = await look(); await tapOn(GEAR); open.at = await place(PANEL); open.look = await look();
  await evaluate(`window.__press = null; true`); const pages = await lastMark(); await tapOn(".fx-set-title"); open.behind = [await evaluate(`window.__press`), await lastMark() === pages];
  await tapOn(scaleAt(80), "right"); open.sent = sent.length; await tap(960, 1000); open.outside = await look(); await tapOn(GEAR); open.again = await look();
  check("P4-SET-T05 (a) 歯車を押すと枠が (1460, 40) に出て、もう一度押すと閉じる。右ボタンでは開かず、送らない。枠の上の押下は後ろへ届かず、枠の外を押しても閉じない", near(open.gear, [1635.1, 1.25, 37.5]) && open.closed == null && open.right == null && near(open.at, [1460, 40, 428])
    && same(open.look, want(100)) && same(open.behind, [null, true]) && open.sent === 0 && same(open.outside, want(100)) && open.again == null, JSON.stringify(open));

  await begin(); const small = { open: gate() }; await tapOn(scaleAt(80)); small.saving = await look(); await tapOn(scaleAt(70)); small.sent = [...sent]; small.open("saved"); small.done = await looks(want(80)); await settle();
  Object.assign(small, { clock: await place("#clock"), panel: await place(PANEL), gear: await place(GEAR) });
  check("P4-SET-T05 (b) 80% を押すと、印は 100% のまま「保存しています」が出て、終わるまで次を送れない。80% が届くと時計が縮み、枠は動かない", same(small.saving, want(100, SAVING, false)) && same(small.sent, [80]) && small.done && near(small.clock, [32, 984, 432]) && near(small.panel, [1460, 40, 428]) && near(small.gear, [1692.08, 1, 30]), JSON.stringify(small));

  // 場面イ: 6 秒かかる保存
  await begin(); answer = () => sleep(6000).then(() => "saved"); await tapOn(scaleAt(80)); answer = async () => "saved";
  const slow = { word: await looks(want(100, UNKNOWN), 5900), limit: await evaluate(`window.__limit`), early: saved.length }; await tapOn(scaleAt(100)); await sleep(1500); await line; Object.assign(slow, { sent: [...sent], saved: [...saved], done: await looks(want(100)) });
  check("P4-SET-T05 (c) 場面イ: 5 秒で「保存できたか確かめられません」、印が 100% のまま 100% を押しても送られ、最後に保存されるのは 100%", slow.word && slow.limit === 5000 && slow.early === 0 && same(slow.sent, [80, 100]) && same(slow.saved, [80, 100]) && slow.done, JSON.stringify(slow));

  // 場面ロ: 別の画面の 80% が、こちらの 90% の公開より先に届く
  await begin(); hush = true; const other = { open: gate() }; await tapOn(scaleAt(90)); await put({ displayScale: 80 }); other.waiting = await look(); other.open("saved"); other.mark = await looks(want(80)); hush = false;
  answer = async () => { await put({ displayScale: 90 }); return "saved"; }; await tapOn(scaleAt(80)); await sleep(300); await line; Object.assign(other, { saved: [...saved], done: await looks(want(80)) });
  check("P4-SET-T05 (d) 場面ロ: 80% の印が届いた後に 80% を押すと送られ、最後に保存されるのは 80%", same(other.waiting, want(80, SAVING, false)) && other.mark && same(other.saved, [90, 80]) && other.done, JSON.stringify(other));

  // 場面ハ: 送っている間に閉じて開き直す
  await begin(); const twice = { open: gate() }; await tapOn(scaleAt(80)); await tapOn("#set-close"); twice.closed = await look(); await tapOn(GEAR); twice.look = await look(); await tapOn(scaleAt(100)); twice.sent = [...sent];
  answer = async () => "saved"; twice.open("saved"); twice.freed = await looks(want(80)); await tapOn(scaleAt(100)); await sleep(300); await line; Object.assign(twice, { saved: [...saved], done: await looks(want(100)) });
  check("P4-SET-T05 (e) 場面ハ: 閉じて開き直しても、80% の返事が来るまで押せず、来た後に押すと最後は 100%", twice.closed == null && same(twice.look, want(100, SAVING, false)) && same(twice.sent, [80]) && twice.freed && same(twice.saved, [80, 100]) && twice.done, JSON.stringify(twice));

  // 断られた字は、前の値が後から届いても残る。返事の無かった要求の字は、その項目の新しい値で消え、ほかの項目の値では消えない
  await begin(); hush = true; await tapOn(scaleAt(80)); await looks(want(100)); hush = false; answer = async () => "failed"; await tapOn(scaleAt(90)); const fail = { word: await looks(want(100, REFUSED)) };
  await put({ displayScale: 80 }); fail.late = await look(); await tapOn("#set-source"); await tapOn("#set-back"); fail.pressed = await look();
  const shut = gate(); await tapOn(scaleAt(70)); await tapOn("#set-close"); shut("failed"); await line; await sleep(300); await tapOn(GEAR); fail.closed = await look();
  check("P4-SET-T05 (f) 「保存できませんでした」は遅れた 80% が届いても残り、次に何かを押すと消える。枠を閉じている間に断られた字は、後で開いても出ない", fail.word && same(fail.late, want(80, REFUSED)) && same(fail.pressed, want(80)) && same(fail.closed, want(80)), JSON.stringify(fail));
  await begin(); const lost = { first: gate() }; await tapOn(scaleAt(80)); lost.word = await looks(want(100, UNKNOWN), 5900); const second = gate(); await tapOn(scaleAt(90)); lost.first("failed"); await sleep(300); lost.kept = await look(); second("saved"); lost.done = await looks(want(90)); lost.saved = [...saved];
  const third = gate(); await tapOn(scaleAt(50)); lost.again = await looks(want(90, UNKNOWN), 5900); await put({ tsunamiBlink: false }); lost.other = await look(); await put({ displayScale: 50 }); lost.cleared = await look(); third("failed"); await line; await sleep(300); lost.end = await look();
  check("P4-SET-T05 (f) 返事の無かった 1 件目の失敗が、2 件目を送った後に届いても字にならない。「保存できたか確かめられません」は、津波の線の値が届いても残り、大きさの新しい値が届くと消える", lost.word && same(lost.kept, want(100, SAVING, false)) && lost.done && same(lost.saved, [90]) && lost.again
    && same(lost.other, ["90% 点いたまま", [UNKNOWN, ""], true]) && same(lost.cleared, ["50% 点いたまま", ["", ""], true]) && same(lost.end, lost.cleared), JSON.stringify(lost));

  await begin(); const drawnBlink = (text) => looks([`100% ${text}`, ["", ""], true]); const line2 = [await (async () => { await tapOn("#set-tsunamiBlink-false"); return drawnBlink("点いたまま"); })(), await (async () => { await tapOn("#set-tsunamiBlink-true"); return drawnBlink("点滅させる"); })()];
  check("P4-SET-T05 (m) 津波の線の「点いたまま」「点滅させる」を押すと、その真偽値が送られ、印が移る", same([line2, asked], [[true, true], [["tsunamiBlink", false], ["tsunamiBlink", true]]]), JSON.stringify([line2, asked]));

  // 緊急地震速報のカードを受けてから描くまで
  await begin(); const alarm = { box: await boxOf(scaleAt(80)), held: await hold() }; now.cards = eews(1); alarm.got = await deliver(wire()); await tap(alarm.box.x, alarm.box.y); await sleep(200); alarm.sent = sent.length; alarm.released = await release(); await settle();
  Object.assign(alarm, { panel: await look(), gear: await boxOf(GEAR), seen: await probe(`(() => { const card = document.querySelector(".fx-eew"), r = card.getBoundingClientRect(); return [[r.left + 5, r.top + 5], [r.right - 5, r.top + 5], [1672, 300], [r.right - 5, r.bottom - 5]].every(([x, y]) => card.contains(document.elementFromPoint(x, y))); })()`) });
  await put({ cards: [] }); alarm.after = [await boxOf(GEAR) != null, await look()];
  check("P4-SET-T05 (g) 緊急地震速報のカードを受けて、描く前に 80% を押しても送らない。描くと枠と歯車が無く、カードの全部が見える。0 件に戻ると歯車だけが出る", alarm.held && alarm.got && alarm.sent === 0 && alarm.released && alarm.panel == null && alarm.gear == null && alarm.seen && same(alarm.after, [true, null]), JSON.stringify(alarm));
  await begin(); const flash = { held: await hold() }; now.cards = eews(1); flash.one = await deliver(wire()); now.cards = []; flash.none = await deliver(wire()); flash.released = await release(); await settle(); flash.after = [await boxOf(GEAR) != null, await look()];
  check("P4-SET-T05 (g) 描く前に 1 件と 0 件が続けて届いても、枠は閉じている", flash.held && flash.one && flash.none && flash.released && same(flash.after, [true, null]), JSON.stringify(flash));

  // 受けた時の処理が途中で止まる値。gear は、値を受ける前の歯車の場所
  const quaked = () => evaluate(`[document.querySelectorAll(".fx-eew").length, document.querySelector("${PANEL}") == null, document.querySelector("${GEAR}") == null]`);
  await begin(); await tapOn("#set-close"); const gearBox = await boxOf(GEAR); now.cards = eews(1);
  const broken = wire(), sick = { ...seen(top()), ref: { id: "a".repeat(64), rev: { toString: null } } }; broken.current.tsunami = { ...broken.current.tsunami, wire: { ...broken.current.tsunami.wire, forecasts: [NIGHT], observations: [sick] } };
  const halt = { got: await deliver(broken) }; await settle(); halt.drawn = await quaked(); await tap(gearBox.x, gearBox.y); halt.pressed = await quaked();
  check("P4-SET-T05 (n) 津波の観測の見出しが壊れた値でも、一緒に届いた緊急地震速報のカードを描き、歯車の場所を押しても枠が開かない", halt.got && same(halt.drawn, [1, true, true]) && same(halt.pressed, [1, true, true]), JSON.stringify(halt));
  await begin(); await tapOn("#set-close"); now.cards = eews(1); await evaluate(`(() => { const mark = performance.mark; performance.mark = () => { performance.mark = mark; throw new Error("smoke receive"); }; return true; })()`);
  const cutOff = { got: await deliver(wire()) }; await tap(gearBox.x, gearBox.y); cutOff.pressed = await quaked();
  check("P4-SET-T05 (n) 受けた時の処理が途中で止まり、残った歯車を押しても、緊急地震速報のカードの上に枠を描かない", cutOff.got && same(cutOff.pressed, [1, true, true]), JSON.stringify(cutOff));

  // 枠の裏の右の列。歯車を Enter で開き、描く前と描いた後に、右の番号をキーで押す
  await begin(); await tapOn("#set-close"); const plainMark = async () => (await lastMark()).replace("新着あり ", ""), behind = { before: await plainMark(), gear: await choose("set-gear"), held: await hold() }; await key("Enter", 13, "\r"); behind.early = await choose("press-next-right"); await key("Enter", 13, "\r"); behind.released = await release(); await settle();
  behind.open = (await look()) != null; behind.late = await choose("press-next-right"); await key("Enter", 13, "\r"); behind.keyed = await plainMark();
  await tapOn(NUMBER); behind.mouse = [await plainMark(), (await look()) != null]; await tapOn("#set-close"); await choose("press-next-right"); await key("Enter", 13, "\r"); behind.closed = await plainMark();
  check("P4-SET-T05 (o) 枠が開いている間は、描く前も後も、右の列の番号をキーで押しても進まず、止まらない。枠の下に見えている番号はマウスで進み、枠を閉じるとキーでも進む", behind.before === "1/27" && behind.gear === "set-gear" && behind.held && behind.early === "press-next-right" && behind.released && behind.open && behind.late === "press-next-right" && behind.keyed === behind.before
    && same(behind.mouse, ["停止中 再開 2/27", true]) && behind.closed === "停止中 再開 3/27", JSON.stringify(behind));
  await evaluate(`window.__page.right = 0; true`);

  // キー
  await begin(); await tapOn("#set-close"); await choose("set-gear"); await key("Enter", 13, "\r"); const keyed = { open: await look(), chosen: await choose("set-displayScale-80") }; await key("Enter", 13, "\r"); keyed.done = await looks(want(80)); await settle(); keyed.stays = await chosen();
  keyed.held = await hold(); keyed.got = await deliver(wire()); await key("Enter", 13, "\r"); await sleep(200); keyed.sent = [...sent]; keyed.released = await release(); await settle(); await key(" ", 32, " "); await sleep(300); keyed.space = [...sent];
  check("P4-SET-T05 (i) Tab で選んで Enter を押すと枠が開き、送る。受けてから描くまでの Enter は捨て、描いた後の Space は送る", same(keyed.open, want(100)) && keyed.chosen === "set-displayScale-80" && keyed.done && keyed.stays === "set-displayScale-80" && keyed.held && keyed.got && same(keyed.sent, [80]) && keyed.released && same(keyed.space, [80, 80]), JSON.stringify(keyed));

  // 版の合わない値。読み直しの印を先に置き、ページを読み直させない
  await begin(); const odd = { box: await boxOf(scaleAt(80)) }; await evaluate(`sessionStorage.setItem("fleq:reloaded", "1"); true`); odd.held = await hold(); odd.got = await deliver(wire("p4-display-wire-v0")); await tap(odd.box.x, odd.box.y); await sleep(200); odd.sent = sent.length; odd.released = await release(); await settle();
  odd.gone = [await boxOf(GEAR), await look()]; await put(); odd.back = [await boxOf(GEAR) != null, await look()];
  check("P4-SET-T05 (j) 版の合わない値を受けると、描く前の押下も送らず、枠と歯車が消える。合う値に戻ると歯車だけが出る", odd.held && odd.got && odd.sent === 0 && odd.released && same(odd.gone, [null, null]) && same(odd.back, [true, null]), JSON.stringify(odd));

  await begin(); await turns(300); await tapOn("#set-source"); const idle = { source: await spill() }; await turns(600); idle.still = await boxOf(PANEL) != null; await turns(1); idle.closed = await look();
  check("P4-SET-T05 (k) 枠の中を押してから、数え始めの 1 回と 599 回は開いたままで、600 回目に閉じる", idle.still && idle.closed == null, JSON.stringify([idle.still, idle.closed]));
  await begin(); const longest = { open: gate() }; await tapOn(scaleAt(80)); longest.words = [await looks(want(100, SAVING, false))]; longest.saving = await spill(); longest.words.push(await looks(want(100, UNKNOWN), 5900)); longest.unknown = await spill(); longest.open("failed"); answer = async () => "failed"; await tapOn(scaleAt(90)); longest.words.push(await looks(want(100, REFUSED))); longest.refused = await spill(); await tapOn("#set-close");
  const inside = "P4-SET-T05 (l) 枠のどの字も左右の枠へ掛からず、枠の下端が 1080 を越えない。出典は 4 つ", fits = same(longest.words, [true, true, true]) && [idle.source, longest.saving, longest.unknown, longest.refused].every((page) => page.wrong.length === 0 && page.bottom <= 1080) && idle.source.sources === 4;
  if (FONT_DIR == null) results.push({ id: inside, status: "Record", detail: "代わりの書体なので確かめにならない" }); else check(inside, fits, JSON.stringify([idle.source, longest]));
  // P4-WNA-T06（P4-WNA-AC02〜AC07）: 福井の値の、後ろのページに在る市町村の大雨警報（03）を危険警報（43）へ上げて送る。ほかの市町村は替えない
  {
  const up = (...codes) => warnItems.map((item) => ({ ...item, lists: item.lists.map((list) => (list.role !== "areas" ? list : { ...list, rows: list.rows.map(([code, name, kinds]) => [code, name, codes.includes(code) ? kinds.replace("03", "43") : kinds]) })) }));
  const marks = `[...document.querySelectorAll(".mark.last > *")].map((node) => node.textContent)`, litRows = `[...document.querySelectorAll(".fx-warn-row.is-lit > .fx-warn-line")].map((node) => node.textContent)`;
  const shownNow = () => evaluate(`[${marks}, ${litRows}]`), pageTo = async (page) => { await evaluate(`window.__page.right = ${page}; window.__requestFrame(); true`); await settle(); };
  // 背景の色と幅、背景の在る行の数、ほかの要素に隠れた字の箱・名前・見出し・線（見出しの上端の点）
  const litLook = () => probe(`(() => { const lines = [...document.querySelectorAll(".fx-warn-line")], lit = lines.filter((node) => getComputedStyle(node).backgroundColor !== "rgba(0, 0, 0, 0)"), k = document.querySelector(".fx-warns").getBoundingClientRect().width / 540;
    const hidden = [...document.querySelectorAll(".fx-warn-line > *, .fx-warn-pref")].filter((node) => { const r = node.getBoundingClientRect(), at = (y) => document.elementFromPoint((r.left + r.right) / 2, y); return at((r.top + r.bottom) / 2) !== node || (node.matches(".fx-warn-pref") && at(r.top + 0.5) !== node); });
    return { lit: lit.map((node) => [node.textContent, node.parentElement.classList.contains("is-lit"), getComputedStyle(node).backgroundColor, Math.round(node.getBoundingClientRect().width / k)]), all: lines.length, hidden: hidden.map((node) => node.textContent) }; })()`);
  // 下端の字が 1 行に並び、重ならず、カードからはみ出さない
  const fits = () => probe(`(() => { const nodes = [...document.querySelectorAll(".mark.last > *")], words = nodes.map((node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); }), card = nodes[0].closest(".fx-warns").getBoundingClientRect(), k = card.width / 540;
    return [words.every((r, i) => i === 0 || nodes[i].getBoundingClientRect().left - nodes[i - 1].getBoundingClientRect().right > -0.1 && r.left - words[i - 1].right >= 11.9 * k), words.every((r) => r.left >= card.left + 23.9 * k && r.right <= card.right - 23.9 * k), words.map((r) => Math.round((r.top + r.bottom) * 5 / k) / 10)]; })()`);
  // 押した処理の中（次のコマの前）で読む。押す直前に描画を 1 つ予約しておく
  const spotOn = async (type, act) => { await evaluate(`(() => { let renders = 0; const before = () => { window.__requestFrame(); renders = window.__renders; }, after = () => { window.__spot = [${marks}, ${litRows}, window.__renders - renders, window.__count().frames]; window.removeEventListener("${type}", before, true); window.removeEventListener("${type}", after); };
    window.addEventListener("${type}", before, true); window.addEventListener("${type}", after); return true; })()`); await act(); return evaluate(`window.__spot`); };
  await put({ displayScale: 100, tsunamiBlink: true, cards: [], warned: warnItems });
  for (let i = 0; i < 40 && (await shownNow())[0].includes("新着あり"); i++) await turns(12); // 福井の値の最初の新着を、順番で全部出す
  await turns(7);
  const scenes = [];
  for (const scale of [100, 80, 50]) {
    await put({ displayScale: scale, tsunamiBlink: true, cards: [], warned: warnItems }); await pageTo(0);
    const one = { scale, before: await shownNow() };
    await evaluate(`window.__drawn = []; window.__watch = new MutationObserver(() => window.__drawn.push([${marks}.at(-1), ${litRows}.length])); window.__watch.observe(document.getElementById("cards-middle"), { childList: true, subtree: true }); true`);
    await put({ warned: up("1320800") }); one.drawn = await evaluate(`window.__watch.disconnect(), window.__drawn`); one.after = await shownNow(); one.look = await litLook();
    await turns(7); one.dark = (await shownNow())[1];
    const all = Number(one.after[0].at(-1).split("/")[1]); await pageTo(all - 2); await tapOn(NUMBER); one.stopped = (await shownNow())[0].join(" ") === `停止中 再開 ${all}/${all}`;
    await put({ warned: up("1320800", "1322400") }); one.arrived = await shownNow(); one.fits = await fits();
    one.pressed = scale === 80 ? await spotOn("click", async () => { await choose("press-arrived-right"); await key("Enter", 13, "\r"); }) : await spotOn("pointerdown", () => tapOn(".mark.last .is-arrived"));
    one.again = await litLook(); await tapOn(".mark.last .is-resume"); await turns(7); scenes.push(one);
  }
  const LIT = (...names) => ["レベル4大雨レベル4土砂災害", names.join(" ")], bright = (look, names) => same(look.lit, LIT(...names).map((text) => [text, true, "rgb(59, 65, 82)", 516])) && look.all > 2 && look.hidden.length === 0;
  check("P4-WNA-T06 後ろのページの調布市の大雨が危険警報に上がると、描いた最初の画面がそのページで、その行だけが surface-edge（幅 516px）。背景は字・種別の箱・見出しの線を隠さず、7 回目の処理で消える。100%・80%・50%", scenes.every((one) => /^1\/\d+$/.test(one.before[0].join()) && one.before[1].length === 0
    && one.after[0].length === 1 && !/^1\//.test(one.after[0][0]) && same([...new Set(one.drawn.map(String))], [`${one.after[0][0]},2`]) && same(one.after[1], LIT("調布市")) && bright(one.look, ["調布市"]) && one.dark.length === 0), JSON.stringify(scenes));
  const atFoot = "P4-WNA-T06 最後のページで止めた列に多摩市の危険警報が届くと、下端に「停止中」「再開」「新着あり」と番号が 1 行に並び、重ならず、左右 24px の内に入る。100%・80%・50%";
  check("P4-WNA-T06 止めた列の「新着あり」をマウスか Enter で押した処理の中で、番号が替わり、その行が明るい。描くのは 1 回で、予約は残らない", scenes.every((one) => one.stopped && same(one.arrived, [["停止中", "再開", "新着あり", one.arrived[0].at(-1)], []]) && /^(\d+)\/\1$/.test(one.arrived[0].at(-1))
    && same(one.pressed, [["停止中", "再開", one.after[0][0]], LIT("調布市", "多摩市"), 1, 0]) && bright(one.again, ["調布市", "多摩市"])), JSON.stringify(scenes));
  if (FONT_DIR == null) results.push({ id: atFoot, status: "Record", detail: "代わりの書体なので確かめにならない" }); else check(atFoot, scenes[0].arrived[0].at(-1) === "27/27" && scenes.every(({ fits: [apart, inside2, at] }) => apart && inside2 && Math.max(...at) - Math.min(...at) < 1), JSON.stringify(scenes.map((one) => one.fits)));
  // 設定の枠。開いている間に届いた新しい警報で閉じる。枠の間に番号を押すのは、10 分で自動に戻るのを、枠が閉じるより後にするため。止めた列の「新着あり」は枠の間は出ず、操作の無いまま閉じると、次の値を待たずに戻る
  now.warned = warnItems; await begin(); await pageTo(0); const pane = { before: [await look() != null, await shownNow()] }; await put({ warned: up("1320800") }); pane.after = [await look(), await shownNow()];
  await turns(7); await tapOn(NUMBER); await put({ warned: up("1320800", "1322400") }); pane.waiting = (await shownNow())[0]; await tapOn(GEAR); pane.open = [await look() != null, (await shownNow())[0]]; await turns(300); await tapOn(NUMBER); await turns(300); pane.still = [await look() != null, (await shownNow())[0]]; await turns(1); pane.closed = [await look(), (await shownNow())[0]];
  check("P4-WNA-T06 設定の枠は、開いている間に届いた新しい危険警報で閉じ、そのページが明るい。止めた列の「新着あり」は枠の間は出ず、枠が操作の無いまま 600 回目に閉じると、次の値を待たずに戻る", pane.before[0] && pane.after[0] == null && same(pane.after[1], scenes[0].after) && pane.waiting.includes("新着あり")
    && pane.open[0] && pane.still[0] && same(pane.open[1], pane.waiting.filter((text) => text !== "新着あり")) && same(pane.still[1], ["停止中", "再開", "7/27"]) && pane.closed[0] == null && same(pane.closed[1], ["停止中", "再開", "新着あり", "7/27"]), JSON.stringify(pane));
  await tapOn(".mark.last .is-resume"); await put({ warned: warnItems }); await pageTo(0);
  }
  // P4-WCD-T06（P4-WCD-AC11）: 警報の無い値で枠を開き、特別警報の在る値を受けて、描く前と描いた後を見る。解除だけの値では閉じない
  await begin(); const calmWire = wire(); calmWire.current.weatherCurrent = { ...calmWire.current.weatherCurrent, contentRevision: "calm", wire: { items: [] } };
  const rise = { calm: await deliver(calmWire) }; await settle(); rise.kept = [await look(), await evaluate(`document.querySelectorAll(".fx-warns").length`)]; rise.held = await hold(); rise.got = await deliver(wire());
  rise.early = await look(); rise.released = await release(); await settle(); rise.late = await look();
  rise.seen = await probe(`[...document.querySelectorAll(".fx-warns")].map((card) => { const r = card.getBoundingClientRect(); return [card.textContent.slice(0, 4), [[r.left + 5, r.top + 5], [r.right - 5, r.top + 5], [r.left + 5, r.bottom - 5], [r.right - 5, r.bottom - 5], [(r.left + r.right) / 2, (r.top + r.bottom) / 2]].every(([x, y]) => card.contains(document.elementFromPoint(x, y)))]; })`);
  check("P4-WCD-T06 設定の枠は、警報の解除だけでは閉じず、特別警報の値を受けると描く前に閉じ、描くとカードの全部が見える", rise.calm && same(rise.kept, [want(100), 0]) && rise.held && rise.got && rise.early == null && rise.released && rise.late == null
    && rise.seen.length >= 2 && rise.seen[0][0] === "特別警報" && rise.seen.every(([, whole]) => whole), JSON.stringify(rise));
  await put({ displayScale: 100, tsunamiBlink: true, cards: [], warned: [] }); // 出ていない新着の組も外す
  }
  await show(sea([])); // 次の場面は、緊急地震速報の無い時の時計の場所を、待たずに読む
  }
  await fire(null);
  await settle();
  }

  // (f) viewport 1920×1080 で時計 (40,960)、960×540 で全体 0.5 倍・時計 (20,480)、押した点が 1920×1080 の座標に戻る
  server.publishWire(snapshot(sequence + 1, ["一"]), true);
  const clockAt = `(() => { const r = document.getElementById("clock").getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; })()`;
  check("T10-f 1920×1080 で時計 (40, 960)", JSON.stringify(await probe(clockAt)) === "[40,960]", "clock");
  await send("Emulation.setDeviceMetricsOverride", { width: 960, height: 540, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  check("T10-f 960×540 で時計 (20, 480)", JSON.stringify(await probe(clockAt)) === "[20,480]", "clock 0.5");
  await click(480, 270);
  await sleep(100);
  const press = await evaluate(`window.__press ?? null`);
  check("T10-f 押した点が 1920×1080 の座標へ戻る", press != null && Math.abs(press.x - 960) < 1 && Math.abs(press.y - 540) < 1, JSON.stringify(press));

  // P4-SR-T03（P4-SR-AC01・AC02・AC03）: 無受信の札と張り直し。画面の単調な時計を進めて 45 秒を待たずに見る
  await send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const LOST = "画面の更新が止まっています";
  const statusText = `(document.getElementById("status")?.textContent ?? "")`;
  // 時計を ms 進めてその場で tick を 1 回実行し、進める前の接続の数を返す（1 つの evaluate にして、間に本物の heartbeat が届いて無受信が消えるのを防ぐ）
  const skip = (ms) => evaluate(`(() => { const n = window.__opened; window.__skew += ${ms}; window.__statuses = []; window.__lastTimeout.run(); return n; })()`);
  const opened = () => evaluate(`window.__opened`);
  const paintedT05 = (n) => until(`performance.getEntriesByName("fleq:s0:painted:smoke-t05:${n}", "mark").length === 1`, 10000);
  const raisedStays = async () => (await rightAt()) === "cards-top" && (await evaluate(parentOf("緊急 0"))) === "cards-middle";
  // (a) 上げたカードがある時に 46 秒進める。描く前に次の 1 通が届くと札が描かれないので、この間だけ rAF を次の microtask で呼ぶ
  server.publishWire(t05(10, ""), true);
  const srA = { painted: await paintedT05(10), pressed: await pressGap() };
  Object.assign(srA, { raised: await until(`(${parentOf("見出し")}) === "cards-top"`, 3000),
    soon: await until(`window.__count().frames === 0 && (() => { window.__raf = window.requestAnimationFrame; window.requestAnimationFrame = (fn) => { queueMicrotask(() => fn(performance.now())); return -1; }; return true; })()`, 3000), before: await skip(46_000) });
  Object.assign(srA, { cleared: await until(`window.__opened > ${srA.before} && window.__statuses.length > 0 && ${statusText} === ""`, 5000) });
  await sleep(1200);
  Object.assign(srA, { after: await opened(), statuses: await evaluate(`window.__statuses`), stays: await raisedStays() });
  await evaluate(`window.requestAnimationFrame = window.__raf; window.__raf = null; true`);
  check("P4-SR-T03 (a) 46 秒の無受信で札が出て、1 回の張り直しで消え、上げたカードはそのまま", srA.painted && srA.raised && srA.soon && srA.cleared && srA.after === srA.before + 1
    && JSON.stringify(srA.statuses[0]) === JSON.stringify([LOST]) && srA.statuses.at(-1).length === 0 && srA.stays, JSON.stringify(srA));

  // (d) 時計の処理を止めたまま visibilitychange を送ると、その場で確かめる
  await evaluate(`window.__st = window.setTimeout; window.__stopped = null; window.setTimeout = (fn) => { window.__stopped = fn; return -1; }; true`);
  const srD = { stopped: await until(`window.__stopped != null`, 3000),
    opened: await evaluate(`(() => { const n = window.__opened; window.__skew += 46000; document.dispatchEvent(new Event("visibilitychange")); return window.__opened - n; })()`) };
  await evaluate(`window.setTimeout = window.__st; window.__stopped(); true`);
  check("P4-SR-T03 (d) 時計が止まっていても、前に出た時にその場で張り直す", srD.stopped && srD.opened === 1, JSON.stringify(srD));

  // (e) 5 回張り直した後の数が最初と同じ
  const quiet = () => until(`${statusText} === "" && window.__count().frames === 0`, 5000);
  const relink = async () => { const n = await skip(46_000); return await until(`window.__opened === ${n} + 1`, 3000) && await quiet(); };
  const srE = { first: await relink(), base: await evaluate(`window.__count()`), rounds: [] };
  for (let i = 0; i < 5; i++) srE.rounds.push(await relink());
  srE.end = await evaluate(`window.__count()`);
  check("P4-SR-T03 (e) 5 回張り直した後の listener・timer・EventSource の数が最初と同じで、生きている接続は 1 本", srE.first && srE.rounds.every(Boolean) && srE.end.sources === 1
    && ["listeners", "timers", "sources"].every((name) => srE.end[name] === srE.base[name]), JSON.stringify(srE));

  // 数える heartbeat（latestVersion が在る）が届いていれば、最後の snapshot から 45 秒を過ぎても張り直さない（P4-SR-AC01 (4)）。heartbeat は 15 秒の実時間を待たず、生きている接続へ直に送る
  const beaten = await evaluate(`(() => { const n = window.__opened, step = () => { window.__skew += 28000; window.__lastTimeout.run(); };
    step(); window.__link.dispatchEvent(new MessageEvent("heartbeat", { data: JSON.stringify({ latestVersion: { sequence: 1 } }) })); step(); return window.__opened - n; })()`);
  check("P4-SR-T03 数える heartbeat が届いていれば、snapshot が 56 秒来なくても張り直さない", beaten === 0, `張り直し ${beaten}`);

  // (b) まだ 1 通も公開していないサーバー（heartbeat の latestVersion が null。15 秒ごとに実時間で来る）
  await server.close();
  server = await serve(serverPort);
  await skip(46_000);
  const srB = { beats: await evaluate(`window.__beats`) };
  Object.assign(srB, { beaten: await until(`window.__beats > ${srB.beats}`, 40000) });
  await sleep(300);
  Object.assign(srB, { text: await evaluate(statusText), stays: await raisedStays(), rounds: [] });
  await skip(15_000); // 実時間の 15 秒の張り直しと数えが重ならないように、張り直した直後にそろえる
  await sleep(1500);
  for (let i = 0; i < 3; i++) { const n = await skip(15_000); await sleep(2500); srB.rounds.push(await opened() - n); }
  Object.assign(srB, { textAfter: await evaluate(statusText) });
  server.publishWire(t05(11, ""), true);
  Object.assign(srB, { painted: await paintedT05(11), cleared: await quiet() });
  check("P4-SR-T03 (b) latestVersion が null の heartbeat では札と前のカードが残り、15 秒ごとに要求が 1 本、次の 1 通で消える", srB.beaten && srB.text === LOST && srB.stays
    && JSON.stringify(srB.rounds) === "[1,1,1]" && srB.textAfter === LOST && srB.painted && srB.cleared, JSON.stringify(srB));

  // (c) 503 で閉じられた接続は、札が出る前に張り直す。(b) の終わりに張り直してから 15 秒たたないうちに 503 を返す
  await server.close();
  const busy = createServer((_request, response) => { response.writeHead(503, { connection: "close" }).end(); });
  await new Promise((done, fail) => { busy.once("error", fail); busy.listen(serverPort, "127.0.0.1", done); });
  const srC = { closed: await until(`window.__closed()`, 10000) };
  busy.closeAllConnections();
  await new Promise((done) => busy.close(done));
  server = await serve(serverPort);
  server.publishWire(t05(12, ""), true);
  Object.assign(srC, { before: await skip(15_000), painted: await paintedT05(12), after: await opened(), statuses: await evaluate(`window.__statuses`) });
  check("P4-SR-T03 (c) 503 の後、15 秒で張り直して次の 1 通が出る。札は 1 度も出ない", srC.closed && srC.painted && srC.after === srC.before + 1 && srC.statuses.every((status) => status.length === 0), JSON.stringify(srC));

  // P4-DS4-T03 (v): pagehide の teardown で timer が 0。tick が発火した自分の登録を外してから張り直すので、生きていない id を外す呼びが無い
  // P4-TSS-T04 (c): 津波の見出し 2 つの、1 つ目の表を取っている最中に閉じる
  const closed = { from: await evaluate(`window.__asks.length`) }; await evaluate(SHUT_ASKS);
  server.publishWire({ ...closing, sequence: 13, streamId: "smoke-t05" }, true);
  await until(`window.__asks.length > ${closed.from}`);
  await evaluate(`window.__staleClears = 0; window.dispatchEvent(new Event("pagehide")); true`);
  const torn = await evaluate(`({ timers: window.__count().timers, stale: window.__staleClears })`);
  check("P4-DS4-T03 (v) pagehide の後の timer が 0、発火済みの登録が残らない", torn.timers === 0 && torn.stale === 0, JSON.stringify(torn));
  const gone = { before: await skip(60_000) };
  await sleep(1500);
  Object.assign(gone, { after: await evaluate(`document.dispatchEvent(new Event("visibilitychange")); window.__opened`), count: await evaluate(`window.__count()`) });
  closed.asks = await evaluate(`window.__asks.slice(${closed.from}).map(({ dropped }) => dropped)`);
  check("P4-TSS-T04 (c) 閉じた時に取っていた要求は切れて、待っていた見出しの要求も出ない", JSON.stringify(closed.asks) === "[true]", JSON.stringify(closed));
  check("P4-SR-T03 (e) pagehide の後は張り直さず、接続と timer が 0", gone.after === gone.before && gone.count.sources === 0 && gone.count.timers === 0, JSON.stringify(gone));

  // P4-SR-T04（P4-SR-AC04）: 値の形の版が違う時の読み直し。書体は入れ直さないので、字の幅の場面はこの後ろに置かない。
  // 画面のプログラムの版は、配る client.js の WIRE_VERSION を書き替えて替える（host は要求ごとに file を読む）
  const clientPath = join(modules, "client.js"), program = readFileSync(clientPath, "utf8");
  if (!program.includes(`"p4-display-wire-v3"`)) throw new Error("client.js に版の字が無い（smoke の差し替え）");
  const ship = (version) => writeFileSync(clientPath, program.replace(`"p4-display-wire-v3"`, JSON.stringify(version)));
  let loads = 0, turn = 0;
  socket.on("message", (raw) => { if (JSON.parse(raw.toString()).method === "Page.loadEventFired") loads += 1; });
  // 読み直しの途中は evaluate が断られるので、断られた回は偽と読む
  const sees = async (expression, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await evaluate(expression).catch(() => false)) return true; await sleep(50); } return false; };
  const say = (version) => { turn += 1; server.publishWire({ ...snapshot(turn, [`版 ${turn}`], 0, "smoke-t04"), schemaVersion: version }, true); };
  const cardOf = () => sees(`document.querySelector(".card .row:nth-child(2) span")?.textContent === "版 ${turn}" && document.getElementById("status") == null`);
  const refused = () => sees(`${statusText} === "受け取った情報を表示できません"`);
  await server.close();
  server = await serve(serverPort);
  say("p4-display-wire-v3");
  await send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/display` });
  const srT = { first: await cardOf() && await sees(`document.readyState === "complete"`) };
  await sleep(300);
  // 版の違う値を送る前後の読み直しの数。余分な読み直しが無いことを見るため、落ち着いてから数える
  const reloads = async (steps) => { const n = loads; await steps(); await sleep(2000); return loads - n; };
  srT.a = await reloads(async () => { ship("smoke-v4"); say("smoke-v4"); srT.aCard = await cardOf(); });
  check("P4-SR-T04 (a) 画面のプログラムも新しい版なら、1 回の読み直しでカードが出る", srT.first && srT.a === 1 && srT.aCard, JSON.stringify(srT));
  const srSame = {};
  srSame.reloads = await reloads(async () => { for (let i = 0; i < 4; i++) { say("smoke-v5"); await sleep(1000); } srSame.refused = await refused(); });
  srSame.cards = await evaluate(`document.querySelectorAll(".card").length`);
  check("P4-SR-T04 (b) プログラムが古いまま版の違う値が続いても、読み直しは 1 回で札が残る", srSame.reloads === 1 && srSame.refused && srSame.cards === 0, JSON.stringify(srSame));
  const srAgain = {};
  srAgain.still = await reloads(async () => { say("smoke-v4"); srAgain.card = await cardOf(); });
  srAgain.reloads = await reloads(async () => { for (const n of [6, 8, 10]) { ship(`smoke-v${n}`); say(`smoke-v${n + 1}`); await sleep(1500); } srAgain.refused = await refused(); });
  check("P4-SR-T04 (b)(c) 読める値を採った後は、もう 1 回だけ読み直す。プログラムの版と値の版が合わないまま替わり続けても増えない", srAgain.still === 0 && srAgain.card && srAgain.reloads === 1 && srAgain.refused, JSON.stringify(srAgain));
  // (d) 印を持てないブラウザ。いま動いているプログラムは (b)(c) の読み直しで読んだ smoke-v6
  const srNone = {};
  srNone.reloads = await reloads(async () => {
    await evaluate(`Object.defineProperty(window, "sessionStorage", { configurable: true, get() { throw new DOMException("blocked", "SecurityError"); } }); true`);
    say("smoke-v6"); srNone.card = await cardOf();
    say("smoke-v7"); srNone.refused = await refused();
    srNone.sec = await evaluate(`document.getElementById("clock-sec").textContent`);
    srNone.ticks = await sees(`document.getElementById("clock-sec").textContent !== ${JSON.stringify(srNone.sec)}`, 3000);
  });
  check("P4-SR-T04 (d) sessionStorage が例外を投げる時は読み直さず、札が出て時計が進む", srNone.reloads === 0 && srNone.card && srNone.refused && srNone.ticks, JSON.stringify(srNone));

  // P4-HH-T03（P4-HH-AC02）: 別の port のページへの / と /display の埋め込み。見ている物は、2 つの HTML の返事の 200 と、送った値が枠の中に描かれた字
  // （/ は heartbeat の worker の停止で出る帯、/display は上と同じ試験用のカードの行）。出ない時は、HTML が 200 で返っても画面が SSE を求めない
  await server.close();
  ship("p4-display-wire-v3");
  server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: { ...WORKER, state: "stopped" },
    browserAssets: { htmlPath: join(repo, "reconstruction/src/display/chrome-eew/index.html"), moduleDirectory: join(repo, "reconstruction/dist/chrome-eew/src/display/chrome-eew") },
    wireAssets: { htmlPath: join(repo, "reconstruction/src/display/screen/index.html"), moduleDirectory: modules, mapDirectory: join(repo, "reconstruction/assets/gis/shapes") } });
  const asked = [], inner = `http://127.0.0.1:${server.port}`;
  server.server.on("request", (request, response) => { asked.push(request.url); response.on("finish", () => { asked.push(`${response.statusCode} ${request.url}`); }); });
  server.publishWire(snapshot(1, ["埋め込みの値"], 0, "smoke-hh"), true);
  // 枠の中で式を評価する。127.0.0.1 のページの枠は同じ target の中、localhost のページの枠は別の target に在る
  const inFrame = async (path, expression) => {
    const child = (await send("Page.getFrameTree")).frameTree.childFrames?.find(({ frame }) => frame.url === inner + path);
    if (child != null) {
      const { executionContextId } = await send("Page.createIsolatedWorld", { frameId: child.frame.id });
      return (await send("Runtime.evaluate", { expression, returnByValue: true, contextId: executionContextId })).result.value;
    }
    const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((item) => item.type === "iframe" && item.url === inner + path);
    if (target == null) return null;
    const side = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done) => side.once("open", done));
    const answer = new Promise((done) => side.once("message", (raw) => done(JSON.parse(raw.toString()))));
    side.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    const value = (await answer).result?.result?.value ?? null;
    side.close();
    return value;
  };
  const drawn = async () => [await inFrame("/", `document.getElementById("banner")?.textContent ?? null`), await inFrame("/display", `document.querySelector(".card .row:nth-child(2) span")?.textContent ?? null`)];
  const WANT = JSON.stringify(["更新未確認の最終情報", "埋め込みの値"]);
  // 2 つの枠を同じ場所に重ねる（別の origin の枠は、見える範囲の外に在ると Chrome が描画を止める）
  const outer = createServer((_, response) => { response.writeHead(200, { "content-type": "text/html" }); response.end(["/", "/display"].map((path) => `<iframe style="position:absolute;inset:0;width:1920px;height:1080px" src="${inner}${path}"></iframe>`).join("")); });
  await new Promise((done) => outer.listen(0, "127.0.0.1", done));
  const framed = {}; let embeddedGear = null;
  for (const name of ["127.0.0.1", "localhost", "other.localhost"]) {
    asked.length = 0;
    await send("Page.navigate", { url: `http://${name}:${outer.address().port}/` });
    const seen = { loaded: await sees(`location.hostname === ${JSON.stringify(name)} && document.readyState === "complete"`), drawn: null };
    for (const end = Date.now() + (name === "other.localhost" ? 2000 : 8000); Date.now() < end && JSON.stringify(seen.drawn) !== WANT;) { await sleep(100); server.heartbeat(); seen.drawn = await drawn().catch(() => null); }
    if (name === "127.0.0.1") embeddedGear = await inFrame("/display", `document.getElementById("set-gear") == null`);
    framed[name] = { ...seen, html: ["200 /", "200 /display"].every((item) => asked.includes(item)), sse: ["/events", "/api/display/wire/events"].filter((path) => asked.includes(path)) };
  }
  outer.closeAllConnections(); outer.close();
  check("P4-SET-T05 (h) 別のページに埋め込んだ画面には、歯車が無い（緊急地震速報のカードの無い値）", embeddedGear === true, String(embeddedGear));
  check("P4-HH-T03 画面は 127.0.0.1 と localhost のページの中には出て、別の名前のページの中には出ない", Object.values(framed).every((item) => item.loaded && item.html)
    && ["127.0.0.1", "localhost"].every((name) => JSON.stringify(framed[name].drawn) === WANT) && framed["other.localhost"].sse.length === 0 && JSON.stringify(framed["other.localhost"].drawn) === "[null,null]", JSON.stringify(framed));
}

// P4-TSS-T04: 文書の始めに入れる fetch の包み。津波の観測点の表の要求を、画面が出した時・終えた時・打ち切った時に記録する。__shut が在る間に出た要求は、開くまで送らない（配る側は 2 秒で 504 を返すので、答えを止めるのは画面の側）。__still が在る間は単調な時計が止まる
const watchAsks = () => {
  const send = window.fetch, timeout = AbortSignal.timeout; window.__asks = []; window.__most = 0; AbortSignal.timeout = (ms) => { window.__limit = ms; return timeout.call(AbortSignal, ms); };
  window.fetch = (url, options) => {
    if (!String(url).startsWith("/api/display/wire/detail")) return send.call(window, url, options);
    const query = new URL(url, location.href).searchParams, at = performance.now(), ask = { id: query.get("id"), revision: query.get("revision"), page: Number(query.get("page")), streamId: query.get("streamId"), live: true, dropped: false, ms: null };
    const end = (dropped) => { if (ask.live) Object.assign(ask, { live: false, dropped, ms: performance.now() - at }); };
    window.__asks.push(ask); window.__most = Math.max(window.__most, window.__asks.filter((item) => item.live).length);
    return new Promise((done, fail) => {
      options.signal.addEventListener("abort", () => { end(true); fail(options.signal.reason); });
      Promise.resolve(window.__shut).then(() => send.call(window, url, options)).then((response) => {
        if (!response.ok) end(false);
        const read = response.json.bind(response); response.json = () => read().finally(() => end(false)); done(response);
      }).catch(fail);
    });
  };
};
const refuse = (reason) => () => ({ kind: "error", reason, revision: null });
const SHUT_ASKS = `(window.__shut = new Promise((done) => { window.__open = done; }), true)`;
let detailAnswer = refuse("unavailable"), closing = null;
// P4-SET-T05: 設定を保存する相手。場面が save を入れるまでは断る
const desk = { waiting: 0, save: async () => "unavailable" };
const detail = ({ detail: ask }) => ({ response: Promise.resolve(detailAnswer(ask)), done: () => {} });

try {
  await run();
} catch (error) {
  results.push({ id: "smoke の実行", status: "Fail", detail: String(error?.stack ?? error) });
} finally {
  socket?.close();
  chrome.kill();
  await Promise.race([exited, sleep(5000)]);
  await server?.close().catch(() => {});
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(JSON.stringify(results, null, 2));
process.exit(results.some((item) => item.status === "Fail") ? 1 : 0);
