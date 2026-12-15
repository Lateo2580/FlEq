// P4-MAP-T07・T08 実 Chrome の smoke（P4-MAP-AC02〜AC06・AC08・AC09）。node reconstruction/test/map/smoke.mjs
// 統合担当が開発機で走らせる（子の sandbox は listen できない）。先に tsc の 4 本（reconstruction/dist と dist/screen を作る）が要る。
// dist/screen の module を一時の dir へ写し、試験用のカードの登録（cards.js）と、frame・表示スケール・描き直しの入口を読む 3 か所だけを差し替える（製品の module は変えない）。
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

import { startDisplayServer } from "../../dist/src/http-sse/http-sse.js";
import { openChrome, sleep } from "./chrome.mjs";
import { measure, servePage } from "./measure.mjs";

const repo = join(import.meta.dirname, "../../..");
const SHAPES = join(repo, "reconstruction/assets/gis/shapes");
const work = mkdtempSync(join(tmpdir(), "fleq-m0-smoke-"));
const results = [];
const check = (id, ok, detail) => { results.push({ id, status: ok ? "Pass" : "Fail", detail }); };

// ---- 試験用の module の dir ----
const modules = join(work, "modules");
cpSync(join(repo, "reconstruction/dist/screen/src/display/screen"), modules, { recursive: true });
// 右の列のカードの枚数を snapshot の smokeRight から取る
writeFileSync(join(modules, "cards.js"), `
const head = (text) => ({ id: null, height: 90, token: null, texts: [{ kind: "text", text, token: "ink" }], continuation: [] });
const source = (snapshot) => Array.from({ length: snapshot.smokeRight ?? 0 }, (_, i) => ({ id: "r" + i, column: "right", place: i, take: i, slot: null, mayHide: false, opened: null, token: null, inner: null,
  forms: [{ head: [head("カード " + i)], body: [], maxPages: null, minBodyRows: 0 }] }));
const CARD_SOURCES = [{ source, max: 4 }];
export { CARD_SOURCES };
`);
let main = readFileSync(join(modules, "main.js"), "utf8");
const patch = (pattern, replacement) => {
  if (!pattern.test(main)) throw new Error(`main.js に ${pattern} が無い（smoke の差し替え）`);
  main = main.replace(pattern, replacement);
};
// frame の map・marks・mapTitle・status を window.__mapFrame で差し替える（値をつなぐ E0 発注 2 の前の検収）
patch(/const next = screenFrame\(\{ state: client, nowMs: now, page, innerPage, shell \}\);/, (call) => `${call.replace("const next", "const base")} const next = window.__mapFrame == null ? base : { ...base, ...window.__mapFrame };`);
patch(/const view = overviewView\(mapScale\);/, "const view = overviewView(window.__mapScale ?? mapScale);");
patch(/\nboot\(\);/, "\nwindow.__requestFrame = requestFrame;\nboot();");
writeFileSync(join(modules, "main.js"), main);

// 形の file の中身を G0 の形でない JSON に替えた dir
const broken = join(work, "broken");
mkdirSync(broken);
for (const name of ["pref.overview", "forecastLocalE.overview", "forecastLocalE.anchors"]) writeFileSync(join(broken, `${name}.v1.json`), JSON.stringify({ type: "Nope", features: "x" }));
// 代表点の file だけを壊した dir（形の 2 つは本物、代表点の 1 つ目に数でない 3 つ目の要素）
const anchorsBroken = join(work, "anchors-broken");
mkdirSync(anchorsBroken);
for (const name of ["pref.overview", "forecastLocalE.overview"]) cpSync(join(SHAPES, `${name}.v1.json`), join(anchorsBroken, `${name}.v1.json`));
const badAnchors = JSON.parse(readFileSync(join(SHAPES, "forecastLocalE.anchors.v1.json"), "utf8"));
badAnchors.anchors[0].anchor.push("x");
writeFileSync(join(anchorsBroken, "forecastLocalE.anchors.v1.json"), JSON.stringify(badAnchors));

const UNITS = { eew: "U-E", tsunami: "U-T", earthquake: "U-Q", weatherCurrent: "U-W", weatherTimeseries: "U-F", nankai: "U-N",
  volcano: "U-V", landslide: "U-L", flood: "U-R", briefing: "U-B", localBulletins: "U-M", typhoon: "U-Y" };
const snapshot = (sequence, right) => ({ schemaVersion: "p4-display-wire-v3", streamId: "m0", sequence, semanticRevision: `s${sequence}`,
  current: Object.fromEntries(Object.entries(UNITS).map(([key, unit]) => [key, { unit, contentRevision: `r${sequence}` }])), notices: [], smokeRight: right });
const WORKER = { state: "healthy", lastProgressAtMonotonicMs: null, lastResponseAtMonotonicMs: null };
const serve = (mapDirectory) => startDisplayServer({ host: "127.0.0.1", port: 0, worker: WORKER,
  wireAssets: { htmlPath: join(repo, "reconstruction/src/display/screen/index.html"), moduleDirectory: modules, ...(mapDirectory == null ? {} : { mapDirectory }) } });

// 37_01_02 の予測の区域（細分区域と To の段）
const xml = readFileSync(join(repo, "test/fixtures/37_01_02_240613_VXSE43.xml"), "utf8");
const LEVEL = { "1": 1, "2": 2, "3": 3, "4": 4, "5-": 5, "5+": 6, "6-": 7, "6+": 8, "7": 9 };
const paints = [...xml.slice(xml.indexOf("<Body")).matchAll(/<Area><Name>[^<]*<\/Name><Code>(\d+)<\/Code>.*?<ForecastInt><From>[^<]*<\/From><To>([^<]*)<\/To>/g)].map((m) => [m[1], LEVEL[m[2]]]);
const bungo = { id: "normal/20240417231454", letter: "A", detectOnly: false, assumed: false, training: false, epi: { lat: 33.2, lon: 132.4 }, name: "豊後水道" };

let server = null, chrome = null;
const servers = [];
async function run() {
  chrome = await openChrome();
  const { evaluate, until, send } = chrome;
  // ページの中で製品の module（/display/map.js）を読み、frame の差し替えの値を作る式
  const layerIn = (scale, paintList, reports, cards) => `(async () => {
    const map = await import("/display/map.js");
    const load = async (name) => (await fetch("/display/map/" + name + ".v1.json")).json();
    const shape = map.readShapes(await load("forecastLocalE.overview")), anchors = map.readAnchors(await load("forecastLocalE.anchors")), land = map.readShapes(await load("pref.overview"));
    const k = ${scale} / 100, out = map.forecastLayer({ paints: ${JSON.stringify(paintList)}, reports: ${JSON.stringify(reports)}, cards: ${cards}, columnEdges: { left: 580 * k, right: 1920 - 580 * k } }, map.overviewView(${scale}), shape, anchors, land);
    window.__mapScale = ${scale};
    window.__mapFrame = { map: out.map, marks: out.marks, mapTitle: out.title, ...(window.__status == null ? {} : { status: window.__status }) };
    window.__requestFrame();
    return true;
  })()`;
  const nextPaint = () => evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
  // 画面の点 (x, y) の色。8 倍で 1/8px の箱を撮り、PNG の最初の画素を読む（最初の行の最初の画素は、どの filter でも生の値）
  const pixel = async (x, y) => {
    const { data } = await send("Page.captureScreenshot", { format: "png", clip: { x: x - 1 / 16, y: y - 1 / 16, width: 1 / 8, height: 1 / 8, scale: 8 } });
    const png = Buffer.from(data, "base64"), chunks = [];
    let colorType = 0;
    for (let at = 8; at < png.length;) {
      const length = png.readUInt32BE(at), type = png.toString("ascii", at + 4, at + 8), body = png.subarray(at + 8, at + 8 + length);
      if (type === "IHDR") { if (body[8] !== 8) throw new Error(`PNG の bit depth ${body[8]}`); colorType = body[9]; }
      if (type === "IDAT") chunks.push(body);
      at += 12 + length;
    }
    if (colorType !== 2 && colorType !== 6) throw new Error(`PNG の color type ${colorType}`);
    const raw = inflateSync(Buffer.concat(chunks));
    return [raw[1], raw[2], raw[3]];
  };
  const near = (rgb, want) => rgb.every((value, i) => Math.abs(value - want[i]) <= 16);
  // 枠の色を見る 2 点を実の形から選ぶ（表 §3 の 4）: 区域と同じ d の path に枠の線と同じ太さを当て、isPointInStroke で点の色を決める。
  // first は手前の帯（内側は ink-dark、外側は int-7-edge）で、県の線（2px、陸で切る）にも掛かる点（前の描く順なら県の線に覆われる点）。second はその先の帯の点。
  // 県と同じ頂点の周り ±4px を 0.25px ごとに見て、±0.2px の 4 点も同じ組で、区域の字の箱から 2px 離れた最初の点を使う。見つからなければ null
  const framePoints = (code, inside) => evaluate(`(() => {
    const NS = "http://www.w3.org/2000/svg", area = document.getElementById("map-area-${code}"), land = document.getElementById("map-land-shape");
    const probe = (d, width) => { const path = document.createElementNS(NS, "path"); path.setAttribute("d", d); path.setAttribute("fill", "none"); path.setAttribute("stroke", "black"); path.setAttribute("stroke-width", width); document.querySelector("#map defs").append(path); return path; };
    const thin = probe(area.getAttribute("d"), ${inside ? 2 : 4}), wide = probe(area.getAttribute("d"), 6), pref = probe(land.getAttribute("d"), 2), border = probe(area.getAttribute("d"), 1);
    const boxes = [...document.querySelectorAll(".map-label")].map((t) => t.getBBox());
    // 外側の枠の内の 0.5px は、段 9 の層に置いた区域自身の境の線（1px）が上に来るので使わない
    const kind = (x, y) => { const p = new DOMPoint(x, y); return area.isPointInFill(p) !== ${inside} || (!${inside} && border.isPointInStroke(p)) ? null : thin.isPointInStroke(p) ? 0 : wide.isPointInStroke(p) ? 1 : null; };
    const covered = (x, y) => { const p = new DOMPoint(x, y); return land.isPointInFill(p) && pref.isPointInStroke(p); };
    const steady = (x, y, test) => [[0, 0], [0.2, 0], [-0.2, 0], [0, 0.2], [0, -0.2]].every(([dx, dy]) => test(x + dx, y + dy));
    const clear = (x, y) => boxes.every((r) => x < r.x - 2 || x > r.x + r.width + 2 || y < r.y - 2 || y > r.y + r.height + 2);
    const prefPoints = new Set(land.getAttribute("d").split(/[MLZ]/).filter(Boolean));
    const shared = [...new Set(area.getAttribute("d").split(/[MLZ]/).filter((v) => prefPoints.has(v)))].map((v) => v.split(" ").map(Number));
    let first = null, second = null;
    for (const [vx, vy] of shared) for (let dx = -4; dx <= 4 && (first == null || second == null); dx += 0.25) for (let dy = -4; dy <= 4; dy += 0.25) {
      const x = vx + dx, y = vy + dy;
      if (!clear(x, y)) continue;
      if (first == null && steady(x, y, (px, py) => kind(px, py) === 0 && covered(px, py))) first = { x, y };
      if (second == null && steady(x, y, (px, py) => kind(px, py) === 1)) second = { x, y };
    }
    for (const path of [thin, wide, pref, border]) path.remove();
    return { shared: shared.length, first, second }; })()`);
  // 2 点の画素。候補が無ければ null（check の detail は「候補なし」）
  const framePixels = async (code, inside) => {
    const points = await framePoints(code, inside);
    if (points.first == null || points.second == null) return { points, colors: null };
    return { points, colors: [await pixel(points.first.x, points.first.y), await pixel(points.second.x, points.second.y)] };
  };
  const frameDetail = (found) => found.colors == null ? `候補なし ${JSON.stringify(found.points)}` : JSON.stringify(found);
  const color = (selector, property) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); return node == null ? null : getComputedStyle(node)[${JSON.stringify(property)}]; })()`);

  // ---- 形の file のある server ----
  server = await serve(SHAPES);
  servers.push(server);
  await chrome.open(`http://127.0.0.1:${server.port}/display`);
  check("T07 形の要素ができる", await until(`(document.getElementById("map-land-shape")?.getAttribute("d") ?? "").length > 1000`, 15000), "#map-land-shape");
  const resources = await evaluate(`performance.getEntriesByType("resource").map((entry) => new URL(entry.name).pathname).filter((path) => path.startsWith("/display/map/")).sort()`);
  check("T07 取った形の file が 3 つ（P4-MAP-RES-01）", JSON.stringify(resources) === JSON.stringify(["/display/map/forecastLocalE.anchors.v1.json", "/display/map/forecastLocalE.overview.v1.json", "/display/map/pref.overview.v1.json"]), JSON.stringify(resources));
  const expected = await evaluate(`(async () => { const map = await import("/display/map.js"); const pref = map.readShapes(await (await fetch("/display/map/pref.overview.v1.json")).json()); return map.shapePaths(pref, map.overviewView(100)).map((item) => item.d).join(""); })()`);
  const landD = () => evaluate(`document.getElementById("map-land-shape").getAttribute("d")`);
  server.publishWire(snapshot(1, 0), true);
  await until(`document.querySelectorAll(".card").length === 0`);
  const none = await landD();
  server.publishWire(snapshot(2, 1), true);
  await until(`document.querySelectorAll(".card").length === 1`);
  const one = await landD();
  check("T07 右の列のカード 0 枚と 1 枚で陸の位置と大きさが同じで overviewView(100)", none === one && one === expected, `${none.length}`);
  check("T07 地図の層はカードの下", await evaluate(`(() => { const z = (id) => Number(getComputedStyle(document.getElementById(id)).zIndex); return z("map") < z("cards-middle") && z("map-marks") < z("cards-middle"); })()`), "z-index");
  // #cards-middle・#cards-top は画面全体の大きさの層（index.html の #cards-middle, #cards-top）なので、点の先頭はカードの層の div になる。カードがあり、地図の要素が無いかで見る
  const hit = await evaluate(`document.elementsFromPoint(1500, 80).map((node) => node.closest(".card") != null ? "card" : node.closest("#map, #map-marks") != null ? "map" : node.id || node.tagName)`);
  check("T07 カードの上を押した点にカードがあり、地図の要素は無い", hit.includes("card") && !hit.includes("map"), `elementsFromPoint (1500, 80) ${JSON.stringify(hit)}`);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: 960, y: 540, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 960, y: 540, button: "left", clickCount: 1 });
  check("T07 地図の上を押してもカードは変わらない（S0 の動き）", await evaluate(`document.querySelectorAll(".card").length === 1 && !document.elementsFromPoint(960, 540).some((node) => node.closest("#map, #map-marks") != null && getComputedStyle(node).pointerEvents !== "none")`), "pointer-events");
  const styles = await evaluate(`({ sea: getComputedStyle(document.body).backgroundColor, land: getComputedStyle(document.getElementById("map-land")).fill,
    line: getComputedStyle(document.getElementById("map-lines")).stroke, pref: getComputedStyle(document.getElementById("map-lines")).strokeWidth,
    region: getComputedStyle(document.querySelector("#map-regions > g")).strokeWidth })`);
  check("T07 海・陸・県境・海岸の色と線の太さ（表 §3 の 3）", styles.sea === "rgb(12, 16, 40)" && styles.land === "rgb(49, 49, 51)" && styles.line === "rgb(176, 184, 191)" && styles.pref === "2px" && styles.region === "1px", JSON.stringify(styles));

  // 37_01_02 の予測の合成
  await evaluate(`document.getElementById("map-area-622").__smoke = true`);
  await evaluate(layerIn(100, paints, [bungo], 1));
  await nextPaint();
  const drawn = await evaluate(`({ painted: [...document.querySelectorAll("#map-regions > g, #map-regions-7 > g")].filter((g) => g.getAttribute("display") === "inline").length,
    labels: [...document.querySelectorAll(".map-label")].map((t) => [t.textContent, getComputedStyle(t).fontSize]), names: document.querySelectorAll(".map-name").length,
    crosses: document.querySelectorAll("#map g[transform^='translate']").length, title: document.getElementById("map-title")?.textContent ?? null,
    legend: document.querySelectorAll("[class*=legend]").length, same: document.getElementById("map-area-622").__smoke === true })`);
  check("T07 塗り・× 印・名札・札「予測震度」、字は 24px、凡例なし", drawn.painted === paints.length && drawn.names === 1 && drawn.crosses === 1 && drawn.title === "予測震度"
    && drawn.labels.length > 0 && drawn.labels.every(([, size]) => size === "24px") && drawn.legend === 0, JSON.stringify(drawn));
  check("T07 frame が替わっても形の要素は同じ（P4-MAP-RES-02）", drawn.same, "__smoke");
  // 741 の字を frame の位置で探す（ほかの区域の「4」と取り違えない）
  const label741 = await evaluate(`(() => { const item = window.__mapFrame.map.find((p) => p.code === "741")?.label;
    const text = item == null ? null : [...document.querySelectorAll(".map-label")].find((t) => Number(t.getAttribute("x")) === item.x && Number(t.getAttribute("y")) === item.y);
    return text == null ? null : [text.textContent, getComputedStyle(text).fill]; })()`);
  check("T07 区域の字の色は token のとおり（741 の「4」は ink-dark）", JSON.stringify(label741) === JSON.stringify(["4", "rgb(0, 0, 0)"]), JSON.stringify(label741));
  // × 印の外形（表 §3 の 5・DS-CSS-14）: 線の端は丸く、太さは 24・18・10、ink の線の外接は箱 56px
  const cross = await evaluate(`(() => { const paths = [...document.querySelectorAll("#map g[transform^='translate'] path")];
    const ink = paths[0], box = ink?.getBBox(), width = Number(ink?.getAttribute("stroke-width"));
    return { caps: paths.map((p) => getComputedStyle(p).strokeLinecap), widths: paths.map((p) => getComputedStyle(p).strokeWidth), outer: box == null ? null : [box.width + width, box.height + width] }; })()`);
  check("T07 × 印は線の端が丸く、太さ 24・18・10、外接は 56px", JSON.stringify(cross.caps) === JSON.stringify(["round", "round", "round"]) && JSON.stringify(cross.widths) === JSON.stringify(["24px", "18px", "10px"])
    && cross.outer != null && cross.outer.every((size) => Math.abs(size - 56) < 0.01), JSON.stringify(cross));
  const top = () => evaluate(`document.getElementById("map-title")?.style.top ?? null`);
  const statusBottom = () => evaluate(`(() => { const node = document.getElementById("status"); return node == null ? null : node.offsetTop + node.offsetHeight; })()`);
  const before = await top();
  await evaluate(`window.__status = ["受け取った情報を表示できません"]; true`);
  await evaluate(layerIn(100, paints, [bungo], 1));
  await nextPaint();
  const after = await top(), bottom = await statusBottom();
  // offsetTop・offsetHeight は整数に丸めて返す（状態の札の高さ 65.5px は 66 になる）ので、1px まで許す
  check("T07 状態の札が出ると札「予測震度」はその下端＋16px", before === "40px" && bottom != null && Math.abs(parseFloat(after) - (bottom + 16)) <= 1, `${before} → ${after}、状態の札の下端 ${bottom}`);
  await evaluate(`window.__status = null; true`);

  // 571 だけ段 9、段 0 と段 −1 を足す
  const seven = paints.map(([code, level]) => [code, code === "571" ? 9 : level]).concat([["400", 0], ["401", -1]]);
  await evaluate(layerIn(100, seven, [bungo], 1));
  await nextPaint();
  const ring = await evaluate(`({ outside: [...document.querySelectorAll("#map use.map-int7-edge, #map use.map-int7-line")].map((u) => [u.getAttribute("href"), u.getAttribute("clip-path"), getComputedStyle(u).stroke]),
    top: document.getElementById("map-area-571").parentNode.parentNode.id, seven: [...document.querySelectorAll(".map-label")].some((t) => t.textContent === "7" && getComputedStyle(t).fill === "rgb(232, 236, 239)"),
    grey: getComputedStyle(document.getElementById("map-area-400").parentNode).fill, hatch: document.getElementById("map-area-401").parentNode.style.fill,
    greyLabels: window.__mapFrame.map.filter((p) => p.code === "400" || p.code === "401").map((p) => p.label),
    labels: [document.querySelectorAll(".map-label").length, window.__mapFrame.map.filter((p) => p.label != null).length] })`);
  check("T07 571 の外側に int-7-edge と ink-dark の枠、字「7」は ink", ring.top === "map-regions-7" && ring.seven && ring.outside.length === 2 && ring.outside.every(([href, clip]) => href === "#map-area-571" && clip == null)
    && ring.outside.some(([, , stroke]) => stroke === "rgb(255, 230, 0)") && ring.outside.some(([, , stroke]) => stroke === "rgb(0, 0, 0)"), JSON.stringify(ring));
  check("T07 段 0 は灰の面、段 −1 は網掛け", ring.grey === "rgb(118, 123, 128)" && ring.hatch.includes("map-hatch"), JSON.stringify([ring.grey, ring.hatch]));
  // 571 だけを塗り、県の線が通る所の外を画素で見る: 外へ 0〜2px が int-7-edge、2〜3px が ink-dark（表 §3 の 4。枠は県境・海岸の線より手前）
  await evaluate(layerIn(100, [["571", 9]], [], 0));
  await nextPaint();
  const outer = await framePixels("571", false);
  check("T07 571 の外側の枠は画素で int-7-edge → ink-dark、県の線より手前", outer.colors != null && near(outer.colors[0], [255, 230, 0]) && near(outer.colors[1], [0, 0, 0]), frameDetail(outer));
  check("T07 段 0・−1 の区域に字は無く、描いた字の数は frame の字の数", JSON.stringify(ring.greyLabels) === JSON.stringify([null, null]) && ring.labels[0] === ring.labels[1], JSON.stringify([ring.greyLabels, ring.labels]));

  // 訓練の報だけ
  await evaluate(layerIn(100, [], [{ ...bungo, id: "training/1", training: true }], 1));
  await nextPaint();
  const training = await evaluate(`({ chip: document.querySelector(".map-name.training .map-training")?.textContent ?? null, title: document.getElementById("map-title"),
    core: [...document.querySelectorAll("#map g[transform^='translate'] path")].map((p) => getComputedStyle(p).stroke) })`);
  check("T07 訓練の報だけ: 灰色の芯の × 印と札「訓練」、札「予測震度」なし", training.chip === "訓練" && training.title == null && training.core[2] === "rgb(170, 179, 187)", JSON.stringify(training));

  // 90% で 213 と周りの 5 区域を段 9
  await evaluate(`document.getElementById("map-area-213").__smoke = true`);
  await evaluate(layerIn(90, ["213", "210", "211", "212", "220", "233"].map((code) => [code, 9]), [], 0));
  await nextPaint();
  // use#map-lines も陸で切る clip-path を持つので、震度 7 の枠の use だけを数える
  const group = await evaluate(`({ inside: [...document.querySelectorAll("#map use.map-int7-edge[clip-path], #map use.map-int7-line[clip-path]")].map((u) => u.getAttribute("href")),
    outside: [...new Set([...document.querySelectorAll("#map use.map-int7-edge:not([clip-path])")].map((u) => u.getAttribute("href")))].sort(),
    same: document.getElementById("map-area-213").__smoke === true })`);
  check("T07 90% の 213 は内側の枠、ほかの 5 区域は外側の枠（6 区域の塗りが外側の枠の内の半分を隠す）", group.inside.every((href) => href === "#map-area-213") && group.inside.length === 2
    && JSON.stringify(group.outside) === JSON.stringify(["#map-area-210", "#map-area-211", "#map-area-212", "#map-area-220", "#map-area-233"]), JSON.stringify(group));
  check("T07 表示スケールを替えても形の要素は同じ", group.same, "__smoke");
  // 213 の県の線が通る所の内を画素で見る: 内へ 0〜1px が ink-dark、1〜3px が int-7-edge（枠は県境の 2px の線より手前）
  const inner = await framePixels("213", true);
  check("T07 90% の 213 の内側の枠は画素で ink-dark → int-7-edge、県の線より手前", inner.colors != null && near(inner.colors[0], [0, 0, 0]) && near(inner.colors[1], [255, 230, 0]), frameDetail(inner));
  // 161 の「5弱」: 100% で出ず 90% で出る
  const fivelow = async (scale) => { await evaluate(layerIn(scale, [["161", 5]], [], 0)); await nextPaint(); return evaluate(`[...document.querySelectorAll(".map-label")].map((t) => t.textContent)`); };
  const at100 = await fivelow(100), at90 = await fivelow(90);
  check("T07 表示スケールを 100% から 90% に替えると 161 の「5弱」が出る", at100.length === 0 && JSON.stringify(at90) === JSON.stringify(["5弱"]), JSON.stringify([at100, at90]));

  // ---- 形の file が無い server と、G0 の形でない server ----
  for (const [name, directory] of [["mapDirectory なし", null], ["G0 の形でない JSON", broken], ["代表点の file だけ G0 の形でない", anchorsBroken]]) {
    const other = await serve(directory);
    servers.push(other);
    await chrome.open(`http://127.0.0.1:${other.port}/display`);
    await until(`document.getElementById("clock-time")?.textContent.length > 0`);
    other.publishWire(snapshot(1, 1), true);
    await until(`document.querySelectorAll(".card").length === 1`);
    await sleep(500);
    // 状態の札は T07 と同じく frame の status に字を入れて出す（形の file が取れなくても札は今のとおり出る、AC03 (5)）
    await evaluate(`window.__mapFrame = { status: ["受け取った情報を表示できません"] }; window.__requestFrame(); true`);
    await nextPaint();
    const state = await evaluate(`({ cards: document.querySelectorAll(".card").length, clock: document.getElementById("clock-time").textContent.length, map: document.getElementById("map").children.length,
      marks: document.getElementById("map-marks").children.length, status: document.getElementById("status")?.textContent ?? null })`);
    check(`T07 ${name}: カード・時計・状態の札は出て、地図は海の色だけ`, state.cards === 1 && state.clock > 0 && state.map === 0 && state.marks === 0 && state.status === "受け取った情報を表示できません",
      JSON.stringify(state));
  }

  // ---- T08: 受信の試作 2 つと測定 ----
  const receipt = await servePage("receipt.html");
  servers.push(receipt);
  await chrome.open(`http://127.0.0.1:${receipt.port}/display`);
  await until("window.__receiptReady === true", 20000);
  const city = readFileSync(join(repo, "test/fixtures/32-35_04_04_240613_VXSE53.xml"), "utf8");
  const CITY_LEVEL = { "1": 1, "2": 2, "3": 3, "4": 4, "5-": 5, "5+": 6, "6-": 7, "6+": 8, "7": 9 };
  const cities = [...city.matchAll(/<City><Name>[^<]*<\/Name><Code>(\d+)<\/Code><MaxInt>([^<]*)<\/MaxInt>/g)].map((m) => [m[1], CITY_LEVEL[m[2]]]);
  const strong = cities.filter(([, level]) => level === 4).map(([code]) => code);
  const times = await evaluate(`window.__receiptStart(${JSON.stringify(cities)}, ${JSON.stringify(strong)})`);
  await sleep(times.FLASH_MS + times.ZOOM_MS + 500);
  const flashed = await evaluate("window.__receipt");
  // 寄せ終えて戻す前（HOLD_MS の間）に、B の 62 区域の path の外接を view の座標で取る。表 §3 の 1 の箱（100%）は x 600〜1320・y 40〜1040
  const held = await evaluate(`(() => { const paths = [...document.querySelectorAll("#b path[data-code]")];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const path of paths) { const box = path.getBBox(), m = path.parentNode.transform.baseVal.consolidate()?.matrix ?? new DOMMatrix();
      for (const [x, y] of [[box.x, box.y], [box.x + box.width, box.y + box.height]]) { const px = m.a * x + m.c * y + m.e, py = m.b * x + m.d * y + m.f; x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py); } }
    return { count: paths.length, box: [x0, y0, x1, y1] }; })()`);
  check("T08 B: 寄せた間、62 区域の外接が表 §3 の 1 の箱（100%）の中にある", held.count === 62 && held.box[0] >= 600 - 0.5 && held.box[2] <= 1320 + 0.5 && held.box[1] >= 40 - 0.5 && held.box[3] <= 1040 + 0.5
    && (Math.abs(held.box[2] - held.box[0] - 720) < 1 || Math.abs(held.box[3] - held.box[1] - 1000) < 1), JSON.stringify(held));
  const fills = flashed.a.colors.map((item) => item.fills.join(","));
  check("T08 A: 震度 4 の 4 区域の色が替わってから戻り、view は替わらない", cities.length === 67 && strong.length === 4 && flashed.drawn === 62 && flashed.missing.length === 5
    && fills.length === 3 && fills[0] !== fills[1] && fills[0] === fills[2] && flashed.a.colors.every((item) => item.transform === ""), JSON.stringify({ drawn: flashed.drawn, missing: flashed.missing, fills }));
  await sleep(times.HOLD_MS + times.ZOOM_MS + 500);
  const views = (await evaluate("window.__receipt")).b.views;
  const peak = views.reduce((max, item) => Math.max(max, item.k), 0);
  check("T08 B: 62 区域を箱に入れるまで寄せてから全体図に戻る", peak > 1 && views.at(-1)?.k === 1 && views.at(-1)?.dx === 0, JSON.stringify({ peak, last: views.at(-1) }));

  const measured = await measure(chrome, `http://127.0.0.1:${(servers.push(await servePage("measure.html")), servers.at(-1).port)}/display`, { shot: join(work, "measure.png") });
  const finite = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
  check("T08 測定の JSON が AC09 の (1)〜(3) を持つ", [measured.overview.firstPaintMs, measured.overview.repaintMs, measured.zoom.firstPaintMs, measured.zoom.repaintMs, measured.switchMs, ...measured.dragIntervals].every(finite)
    && measured.overview.elements >= 1 && measured.zoom.elements >= 1 && measured.dragIntervals.length > 0 && typeof measured.hitMatch === "boolean"
    && typeof measured.chromium === "string" && measured.chromium.length > 0 && finite(measured.innerWidth) && finite(measured.devicePixelRatio), JSON.stringify({ ...measured, hits: measured.hits.length }));
}

try {
  await run();
} catch (error) {
  results.push({ id: "smoke の実行", status: "Fail", detail: String(error?.stack ?? error) });
} finally {
  await chrome?.close();
  for (const item of servers) await item.close().catch(() => {});
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(JSON.stringify(results, null, 2));
process.exit(results.some((item) => item.status === "Fail") ? 1 : 0);
