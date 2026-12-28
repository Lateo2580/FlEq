// P4-MAP-T07・T08 実 Chrome の smoke（P4-MAP-AC02〜AC06・AC08・AC09。終わりに P4-EMAP-T03・P4-MRT-T03）。node reconstruction/test/map/smoke.mjs
// 統合担当が開発機で走らせる（子の sandbox は listen できない）。先に tsc の 4 本（reconstruction/dist と dist/screen を作る）が要る。
// dist/screen の module を一時の dir へ写し、試験用のカードの登録（cards.js）と、frame・表示スケール・描き直しの入口を読む 3 か所だけを差し替える（製品の module は変えない）。
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"; import { createServer, request as httpRequest } from "node:http";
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
const source = (snapshot) => Array.from({ length: snapshot.smokeRight ?? 0 }, (_, i) => () => ({ id: "r" + i, column: "right", place: i, take: i, slot: null, mayHide: false, opened: null, token: null, inner: null, report: null, cancelHeight: null,
  forms: [{ head: [head("カード " + i)], body: [], maxPages: null, minBodyRows: 0 }] }));
const CARD_SOURCES = [{ source, max: 4, title: "試験" }];
export { CARD_SOURCES };
`);
let main = readFileSync(join(modules, "main.js"), "utf8");
const patch = (pattern, replacement) => {
  if (!pattern.test(main)) throw new Error(`main.js に ${pattern} が無い（smoke の差し替え）`);
  main = main.replace(pattern, replacement);
};
// frame の map・marks・mapTitle・status を window.__mapFrame で差し替える（部品だけを見る場面。最後の P4-EMAP-T03 は差し替えずに、届いた値から描く）
patch(/clipMiddle\(next\.cover\);/, (call) => `if (window.__mapFrame != null) Object.assign(next, window.__mapFrame); ${call}`);
patch(/const view = overviewView\(mapScale\);/, "const view = overviewView(window.__mapScale ?? mapScale);");
patch(/\nboot\(\);/, "\nwindow.__requestFrame = requestFrame;\nboot();"); patch(/drawMap\(next\);/, (call) => `${call} window.__drew?.(client.snapshot?.sequence ?? null);`); // P4-MRT-T03: 描いた 1 回ごとの記録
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
// 状態の行（ShellFrame の status の 1 つ）。高さは P4-SN-AC04 (2) の値
const statusRow = (height, ...lines) => ({ id: null, height, token: "status-strong", texts: lines.map((text) => ({ kind: "text", text, token: null })), continuation: [] });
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
  // P4-COLOR-T03: 区域の境の線の色を見る点を実の形から選ぶ（表 p4-display-color-tables.md §3）。a の形の 0.5px 以上の辺の中点から、法線の向きへ 0.25px の 2 点（a の側と外の側）を使う。
  // shared は a と b が共有する辺で、2 点とも共有する辺の線から 0.1〜0.4px、a・b のほかの辺とほかの塗った区域の線から 0.75px、県の線から 1.5px 離れる（その 1px の線の色だけが出る点）。
  // out は a の外と内（内は陸の中。段 9 の線は陸の形でも切る）で、a の線から 0.1〜0.4px。coast は両端が陸の頂点でほかの区域と共有しない辺の、陸の外（陸の線から 0.1px 以上）で a の線から 0.1〜0.4px の点。
  // どの点も ±0.1px の 5 点で同じ条件を満たし、カード・時計・名札に掛からない。区域の字は edgePixels が隠す。見つからなければ null
  const edgePoints = (a, b, mode) => evaluate(`(() => {
    const NS = "http://www.w3.org/2000/svg", A = document.getElementById("map-area-${a}"), B = document.getElementById("map-area-${b}"), land = document.getElementById("map-land-shape"), mode = ${JSON.stringify(mode)};
    const made = [], probe = (d, width) => { const path = document.createElementNS(NS, "path"); path.setAttribute("d", d); path.setAttribute("fill", "none"); path.setAttribute("stroke", "black"); path.setAttribute("stroke-width", width); document.querySelector("#map defs").append(path); made.push(path); return path; };
    const fill = (path, x, y) => path != null && path.isPointInFill(new DOMPoint(x, y)), stroke = (path, x, y) => path.isPointInStroke(new DOMPoint(x, y));
    const vertices = (path) => path.getAttribute("d").split(/[MLZ]/).filter(Boolean);
    const segments = (path) => path.getAttribute("d").split("M").filter(Boolean).flatMap((r) => { const v = r.replace("Z", "").split("L"); return v.slice(0, -1).map((p, i) => [p, v[i + 1]]); });
    const piece = (list) => list.map(([p, q]) => "M" + p + "L" + q).join("") || "M0 0";
    const painted = [...document.querySelectorAll("#map-regions > g, #map-regions-7 > g")].filter((g) => g.getAttribute("display") === "inline").map((g) => g.firstChild).filter((p) => p !== A && p !== B);
    const inA = new Set(vertices(A)), inB = new Set(B == null ? [] : vertices(B)), landPoints = new Set(vertices(land));
    const otherPoints = new Set([...document.querySelectorAll("#map-regions path, #map-regions-7 path")].filter((p) => p !== A).flatMap(vertices));
    const common = segments(A).filter(([p, q]) => inB.has(p) && inB.has(q));
    const line = mode === "shared" ? piece(common) : A.getAttribute("d"), band = probe(line, 0.8), touch = probe(line, 0.2), coastTouch = probe(land.getAttribute("d"), 0.2), pref = probe(land.getAttribute("d"), 3);
    // 塗らない区域の g は display が none なので、a と b の中かは defs に置いた同じ d の path で見る
    const shapeA = probe(A.getAttribute("d"), 0), shapeB = B == null ? null : probe(B.getAttribute("d"), 0);
    const block = mode !== "shared" ? null : probe(piece([...segments(A).filter(([p, q]) => !(inB.has(p) && inB.has(q))), ...(B == null ? [] : segments(B)).filter(([p, q]) => !(inA.has(p) && inA.has(q))),
      ...painted.flatMap(segments)]), 1.5);
    // 地図の層は pointer-events が none で elementFromPoint に出ないので、上に重なる要素は矩形で避ける
    const covers = [...document.querySelectorAll(".card, #clock, #status, .fx-clock-more, #map-marks > *")].map((node) => node.getBoundingClientRect());
    const clear = (x, y) => covers.every((r) => x < r.left || x > r.right || y < r.top || y > r.bottom);
    const steady = ([x, y], test) => clear(x, y) && [[0, 0], [0.1, 0], [-0.1, 0], [0, 0.1], [0, -0.1]].every(([dx, dy]) => test(x + dx, y + dy) && stroke(band, x + dx, y + dy) && !stroke(touch, x + dx, y + dy));
    const alone = (x, y) => !stroke(block, x, y) && !stroke(pref, x, y);
    const tests = { shared: [(x, y) => fill(shapeA, x, y) && !fill(shapeB, x, y) && alone(x, y), (x, y) => fill(shapeB, x, y) && !fill(shapeA, x, y) && alone(x, y)],
      out: [(x, y) => fill(shapeA, x, y) && fill(land, x, y), (x, y) => !fill(shapeA, x, y)], coast: [() => true, (x, y) => !fill(shapeA, x, y) && !fill(land, x, y) && !stroke(coastTouch, x, y)] }[mode];
    let found = null;
    for (const [p, q] of mode === "shared" ? common : segments(A)) {
      if (found != null) break;
      if (mode === "coast" && ![p, q].every((v) => landPoints.has(v) && !otherPoints.has(v))) continue;
      const [px, py] = p.split(" ").map(Number), [qx, qy] = q.split(" ").map(Number), length = Math.hypot(qx - px, qy - py);
      if (length < 0.5) continue;
      const mx = (px + qx) / 2, my = (py + qy) / 2, nx = -(qy - py) / length * 0.25, ny = (qx - px) / length * 0.25;
      const [inner, outer] = fill(shapeA, mx + nx, my + ny) ? [[mx + nx, my + ny], [mx - nx, my - ny]] : [[mx - nx, my - ny], [mx + nx, my + ny]];
      if (steady(inner, tests[0]) && steady(outer, tests[1])) found = { inner: { x: inner[0], y: inner[1] }, outer: { x: outer[0], y: outer[1] } };
    }
    for (const path of made) path.remove();
    return found; })()`);
  // 2 点（a の側・外の側）の画素。候補が無ければ colors は null で、check は Fail。
  // 区域の字は狭い区域の境に載る（90% の 213 と 212 は境の上下に「7」と「4」）ので、点を選んで撮る間だけ style で隠す（毎秒の描き直しで字が作り直されても隠れたまま。字の色は T07 の別の check が見る）
  const edgePixels = async (a, b, mode) => {
    await evaluate(`document.head.append(Object.assign(document.createElement("style"), { id: "smoke-no-label", textContent: ".map-label { visibility: hidden; }" })); true`);
    await nextPaint();
    const points = await edgePoints(a, b, mode);
    const colors = points == null ? null : [await pixel(points.inner.x, points.inner.y), await pixel(points.outer.x, points.outer.y)];
    await evaluate(`document.getElementById("smoke-no-label").remove(); true`);
    return { points, colors };
  };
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
  check("T07 海・陸・県境・海岸の色と線の太さ（表 §3 の 3）", styles.sea === "rgb(12, 16, 40)" && styles.land === "rgb(44, 49, 61)" && styles.line === "rgb(177, 183, 200)" && styles.pref === "2px" && styles.region === "1px", JSON.stringify(styles));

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
  for (const [name, want, rows] of [["1 行の字", 104, [statusRow(48, "受け取った情報を表示できません")]], ["2 行の字を含む 2 つの行", 208, [statusRow(48, "受け取った情報を表示できません"), statusRow(88, "緊急地震速報などの処理が止まっています。", "FlEq を起動し直してください")]]]) {
    await evaluate(`window.__status = ${JSON.stringify(rows)}; true`);
    await evaluate(layerIn(100, paints, [bungo], 1));
    await nextPaint();
    const after = await top(), bottom = await statusBottom();
    check(`T07 状態の行（${name}）が出ると札「予測震度」は一番下の行の下端＋16px`, before === "40px" && after === `${want}px` && bottom === want - 16, `${before} → ${after}、一番下の行の下端 ${bottom}`);
  }
  await evaluate(`window.__status = null; true`);

  // P4-COLOR-T03 (b)(c)(e): × 印と名札を出さない 37_01_02 の合成（100%）。違う段の境は重い段の線、塗らない陸との境は塗った区域の線、海岸の外に区域の線を出さない
  await evaluate(layerIn(100, paints, [], 0));
  await nextPaint();
  const heavier = await edgePixels("752", "753", "shared");
  check("T03 (b) 752（5弱）と 753（4）の境の 1px は両側とも 5弱の線 #b7820c", heavier.colors != null && heavier.colors.every((rgb) => near(rgb, [183, 130, 12])), JSON.stringify(heavier));
  const unpainted = await edgePixels("571", "570", "shared");
  check("T03 (c) 571（4）と塗らない 570 の境の 1px は両側とも 4 の線 #b0a360", unpainted.colors != null && unpainted.colors.every((rgb) => near(rgb, [176, 163, 96])), JSON.stringify(unpainted));
  const coast = await edgePixels("571", null, "coast");
  check("T03 (e) 571 の海岸の外 0.25px は海 ground-sea（区域の線を陸の形で切る）", coast.colors != null && near(coast.colors[1], [12, 16, 40]), JSON.stringify(coast));

  // 571 だけ段 9、段 0 と段 −1 を足す
  const seven = paints.map(([code, level]) => [code, code === "571" ? 9 : level]).concat([["400", 0], ["401", -1]]);
  await evaluate(layerIn(100, seven, [bungo], 1));
  await nextPaint();
  const ring = await evaluate(`({ outside: [...document.querySelectorAll("#map use.map-int7-edge, #map use.map-int7-line")].map((u) => [u.getAttribute("href"), u.getAttribute("clip-path"), getComputedStyle(u).stroke]),
    top: document.getElementById("map-area-571").parentNode.parentNode.id, seven: [...document.querySelectorAll(".map-label")].some((t) => t.textContent === "7" && getComputedStyle(t).fill === "rgb(233, 235, 241)"),
    grey: getComputedStyle(document.getElementById("map-area-400").parentNode).fill, hatch: document.getElementById("map-area-401").parentNode.style.fill,
    greyLabels: window.__mapFrame.map.filter((p) => p.code === "400" || p.code === "401").map((p) => p.label),
    labels: [document.querySelectorAll(".map-label").length, window.__mapFrame.map.filter((p) => p.label != null).length] })`);
  check("T07 571 の外側に int-7-edge と ink-dark の枠、字「7」は ink", ring.top === "map-regions-7" && ring.seven && ring.outside.length === 2 && ring.outside.every(([href, clip]) => href === "#map-area-571" && clip == null)
    && ring.outside.some(([, , stroke]) => stroke === "rgb(255, 216, 74)") && ring.outside.some(([, , stroke]) => stroke === "rgb(0, 0, 0)"), JSON.stringify(ring));
  check("T07 段 0 は灰の面、段 −1 は網掛け", ring.grey === "rgb(115, 122, 140)" && ring.hatch.includes("map-hatch"), JSON.stringify([ring.grey, ring.hatch]));
  // 571 だけを塗り、県の線が通る所の外を画素で見る: 外へ 0〜2px が int-7-edge、2〜3px が ink-dark（表 §3 の 4。枠は県境・海岸の線より手前）
  await evaluate(layerIn(100, [["571", 9]], [], 0));
  await nextPaint();
  const outer = await framePixels("571", false);
  check("T07 571 の外側の枠は画素で int-7-edge → ink-dark、県の線より手前", outer.colors != null && near(outer.colors[0], [255, 216, 74]) && near(outer.colors[1], [0, 0, 0]), frameDetail(outer));
  const own = await edgePixels("571", null, "out");
  check("T03 (d2) 571 の境から外へ 0.25px は int-7-edge、内へ 0.25px は段 9 の線 #cd5eb0（線は自分の形で切る）", own.colors != null && near(own.colors[0], [205, 94, 176]) && near(own.colors[1], [255, 216, 74]), JSON.stringify(own));
  check("T07 段 0・−1 の区域に字は無く、描いた字の数は frame の字の数", JSON.stringify(ring.greyLabels) === JSON.stringify([null, null]) && ring.labels[0] === ring.labels[1], JSON.stringify([ring.greyLabels, ring.labels]));

  // 訓練の報だけ
  await evaluate(layerIn(100, [], [{ ...bungo, id: "training/1", training: true }], 1));
  await nextPaint();
  const training = await evaluate(`({ chip: document.querySelector(".map-name.training .map-training")?.textContent ?? null, title: document.getElementById("map-title"),
    core: [...document.querySelectorAll("#map g[transform^='translate'] path")].map((p) => getComputedStyle(p).stroke) })`);
  check("T07 訓練の報だけ: 灰色の芯の × 印と札「訓練」、札「予測震度」なし", training.chip === "訓練" && training.title == null && training.core[2] === "rgb(172, 178, 192)", JSON.stringify(training));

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
  check("T07 90% の 213 の内側の枠は画素で ink-dark → int-7-edge、県の線より手前", inner.colors != null && near(inner.colors[0], [0, 0, 0]) && near(inner.colors[1], [255, 216, 74]), frameDetail(inner));
  const sevens = await edgePixels("210", "212", "shared");
  check("T03 (d1) 90% の段 9 どうしの 210 と 212 の境は両側とも #cd5eb0", sevens.colors != null && sevens.colors.every((rgb) => near(rgb, [205, 94, 176])), JSON.stringify(sevens));
  // 90% で 213 を段 9（内側の枠）、212 を段 4: 境の 212 の側 0.25px は 212 の線、213 の側は内側の枠の ink-dark（(d3)）
  await evaluate(layerIn(90, [["213", 9], ["212", 4]], [], 0));
  await nextPaint();
  const beside = await edgePixels("213", "212", "shared");
  check("T03 (d4) 90% の 213（段 9）と 212（段 4）の境は 212 の側が #b0a360、213 の側が ink-dark", beside.colors != null && near(beside.colors[0], [0, 0, 0]) && near(beside.colors[1], [176, 163, 96]), JSON.stringify(beside));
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
    await evaluate(`window.__mapFrame = { status: ${JSON.stringify([statusRow(48, "受け取った情報を表示できません")])} }; window.__requestFrame(); true`);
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

  // ---- P4-EMAP-T03: frame を差し替えず、届いた値から描く。先に公開してからページを開き、次の報を待たずに出るかを見る（P4-EMAP-AC02 (8)） ----
  const live = await serve(SHAPES);
  servers.push(live);
  const eewSnapshot = (sequence, card, composite) => { const base = snapshot(sequence, 0);
    return { ...base, current: { ...base.current, eew: { ...base.current.eew, wire: { cards: [card], composites: [composite], omitted: 0 } } } }; };
  const report = { eventId: "20240417231454", operation: "normal", letter: "A", detectOnly: false, assumed: false, hypo: { text: "豊後水道", cut: false },
    epi: { text: /<jmx_eb:Coordinate[^>]*>([^<]*)</.exec(xml)[1], cut: false }, cancel: null };
  live.publishWire(eewSnapshot(1, report, paints), true);
  await chrome.open(`http://127.0.0.1:${live.port}/display`);
  const readMap = `({ painted: [...document.querySelectorAll("#map-regions > g, #map-regions-7 > g")].filter((g) => g.getAttribute("display") === "inline").length,
    crosses: [...document.querySelectorAll("#map g[transform^='translate']")].map((g) => g.getAttribute("transform").match(/-?[0-9.]+/g).map(Number)),
    names: [...document.querySelectorAll(".map-name")].map((name) => name.textContent), title: document.getElementById("map-title")?.textContent ?? null })`;
  await until(`document.querySelectorAll("#map-regions > g[display=inline]").length > 0`, 15000);
  const forecast = await evaluate(readMap);
  // 期待の点は、陸の形を写す投影と全体図の view（どちらも P4-MAP-T07 が陸の形で見た物）に、電文の緯度と経度を入れた点
  const at = await evaluate(`(async () => { const map = await import("/display/map.js"), view = map.overviewView(100), [x, y] = map.project(132.4, 33.2); return [view.scale * x + view.tx, view.scale * y + view.ty]; })()`);
  check("P4-EMAP-T03 公開の後に開いたページに、35 区域の塗り・× 印・名札・「予測震度」が出る", paints.length === 35 && forecast.painted === 35 && JSON.stringify(forecast.names) === JSON.stringify(["豊後水道"]) && forecast.title === "予測震度"
    && forecast.crosses.length === 1 && forecast.crosses[0].every((value, i) => Math.abs(value - at[i]) < 0.01), JSON.stringify({ forecast, at }));
  await evaluate(`document.getElementById("map-land-shape").__smoke = true; document.getElementById("map-area-622").__smoke = true`);
  live.publishWire(eewSnapshot(2, { ...report, epi: null, cancel: { at: "2024-04-17T23:17:00+09:00", text: null, form: "one" } }, []), true);
  await until(`document.getElementById("map-title") == null`);
  const cancelledMap = await evaluate(readMap);
  const kept = await evaluate(`["map-land-shape", "map-area-622"].every((id) => document.getElementById(id)?.__smoke === true)`);
  check("P4-EMAP-T03 取消の値で、塗り・× 印・名札・「予測震度」が全部消え、陸と区域の形の要素は同じ物のまま", kept && JSON.stringify(cancelledMap) === JSON.stringify({ painted: 0, crosses: [], names: [], title: null }), JSON.stringify({ kept, cancelledMap }));

  // ---- P4-MRT-T03（P4-MRT-AC01〜AC04）: 地図の file の取り直し。frame は差し替えない。30 秒は、画面の単調な時計を進めて待たずに見る（P4-SR-T03 と同じ形） ----
  // Date.now は止め、分の替わり目の描き直しを入れない（描き直しを頼み忘れても地図が出てしまうため）。秒の境目に止め、時計の tick は 1.02 秒ごとのまま
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const monotonic = performance.now, wall = Math.floor(Date.now() / 1000) * 1000;
    window.__skew = 0; performance.now = () => monotonic.call(performance) + window.__skew; Date.now = () => wall;
    window.__picture = () => document.getElementById("map").innerHTML + document.getElementById("map-marks").innerHTML;
    window.__draws = []; window.__drew = (sequence) => {
      const land = (document.getElementById("map-land-shape")?.getAttribute("d") ?? "").length > 0;
      window.__draws.push({ at: performance.now(), sequence, land, rows: [...document.querySelectorAll("#status > .row")].map((row) => row.textContent), picture: land ? window.__picture() : "" });
    };
  })();` });
  const ROW = "地図を表示できません", lit = (draw) => draw.rows.includes(ROW);
  const draws = () => evaluate("window.__draws.map(({ picture, ...rest }) => rest)");
  const rowOut = `window.__draws.at(-1)?.rows.includes("${ROW}") === true`, landOut = "window.__draws.at(-1)?.land === true";

  // (a) 代表点の file だけが壊れている間に続報が来て、file を直すと、次の報を待たずに続報の値で全部出る
  const mending = join(work, "mending");
  cpSync(anchorsBroken, mending, { recursive: true });
  const mended = await serve(mending);
  servers.push(mended);
  mended.publishWire({ ...eewSnapshot(1, report, paints), smokeRight: 1 }, true);
  await chrome.open(`http://127.0.0.1:${mended.port}/display`);
  await until(`${rowOut} && document.querySelectorAll(".card").length === 1`);
  const unread = await evaluate(`({ rows: window.__draws.at(-1)?.rows, map: document.getElementById("map").children.length, marks: document.getElementById("map-marks").children.length, cards: document.querySelectorAll(".card").length })`);
  check("P4-MRT-T03 (a) 代表点の file だけが壊れている: 行が 1 つ、陸の要素は 0、カードは在る", JSON.stringify(unread) === JSON.stringify({ rows: [ROW], map: 0, marks: 0, cards: 1 }), JSON.stringify(unread));
  const moved = { ...report, hypo: { text: "日向灘", cut: false }, epi: { text: "+32.1+132.1-30000/", cut: false } }, raised = paints.map(([code, level]) => [code, code === "741" ? 3 : level + 1]); // 741 だけは 1 字の段。2 字の段は 100% でどの区域にも載らず、字の描き忘れを見つけられない
  mended.publishWire({ ...eewSnapshot(2, moved, raised), smokeRight: 1 }, true);
  await until("window.__draws.at(-1)?.sequence === 2");
  const drawnBefore = (await draws()).length;
  cpSync(join(SHAPES, "forecastLocalE.anchors.v1.json"), join(mending, "forecastLocalE.anchors.v1.json"));
  await evaluate("window.__skew = 30000; true");
  await until(landOut);
  const mendedDraws = (await draws()).slice(drawnBefore), mendedPicture = await evaluate("window.__draws.at(-1)?.picture ?? null"), mendedMap = await evaluate(readMap), mendedLabels = await evaluate(`[...document.querySelectorAll(".map-label")].map((text) => text.textContent)`);
  const asked = await evaluate(`performance.getEntriesByType("resource").filter((entry) => new URL(entry.name).pathname.startsWith("/display/map/")).length`);
  await chrome.open(`http://127.0.0.1:${mended.port}/display`);
  await until(`${landOut} && document.getElementById("map-title") != null`);
  const freshPicture = await evaluate("window.__picture()");
  check("P4-MRT-T03 (a) 直した後、新しい snapshot が無くても、陸が出たのと同じ 1 回の描画で、続報の塗り・× 印・名札・区域の字・「予測震度」が初めから読めたページと同じになり、行が消える。要求は 6",
    mendedDraws.length === 1 && mendedDraws[0].land && mendedDraws[0].sequence === 2 && mendedDraws[0].rows.length === 0 && mendedPicture === freshPicture
    && mendedMap.painted === 35 && mendedMap.crosses.length === 1 && JSON.stringify(mendedMap.names) === JSON.stringify(["日向灘"]) && mendedMap.title === "予測震度" && JSON.stringify(mendedLabels) === JSON.stringify(["3"]) && asked === 6,
    JSON.stringify({ mendedDraws, same: mendedPicture === freshPicture, mendedMap, mendedLabels, asked }));

  // 地図の file の要求だけを自分で返し、ほかは製品の server へ流す中継。wait は、何組目の何の file かから、返すまでの ms（Infinity は返さない、null は 404）を決める
  // seen は、地図の file の要求の数・残っている数・同時に残った最多・返し終える前に切れた数・組の最初の要求を受けた直前に残っていた数
  const relay = async (wait) => {
    const product = await serve(SHAPES), seen = { requests: 0, open: 0, most: 0, cut: 0, left: [] };
    const front = createServer((incoming, outgoing) => {
      const name = /^\/display\/map\/([\w.]+)$/.exec(incoming.url)?.[1];
      if (name == null) {
        const upstream = httpRequest({ host: "127.0.0.1", port: product.port, path: incoming.url, headers: incoming.headers }, (answer) => {
          answer.on("error", () => outgoing.destroy());
          outgoing.writeHead(answer.statusCode, answer.headers); outgoing.flushHeaders(); answer.pipe(outgoing);
        });
        upstream.on("error", () => outgoing.destroy());
        outgoing.on("close", () => upstream.destroy());
        upstream.end();
        return;
      }
      if (seen.requests % 3 === 0) seen.left.push(seen.open);
      const ms = wait(name, Math.floor(seen.requests++ / 3));
      seen.most = Math.max(seen.most, ++seen.open);
      outgoing.on("close", () => { seen.open--; if (!outgoing.writableFinished) seen.cut++; });
      if (ms == null) { outgoing.writeHead(404); outgoing.end(); return; }
      if (ms === Infinity) return;
      setTimeout(() => { outgoing.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); outgoing.end(readFileSync(join(SHAPES, name))); }, ms);
    });
    await new Promise((done) => front.listen(0, "127.0.0.1", done));
    servers.push({ close: () => { front.closeAllConnections(); front.close(); return product.close(); } });
    return { url: `http://127.0.0.1:${front.address().port}/display`, seen };
  };
  // 行が出てから陸が出る描画の前まで行が消えず、陸が出た描画で消える
  const litUntilLand = (list) => { const from = list.findIndex(lit), land = list.findIndex((draw) => draw.land); return from >= 0 && land > from && list.slice(from, land).every(lit) && list.slice(land).every((draw) => !lit(draw)); };

  // (b) 応答が 8 秒遅れる: 5 秒で行が出て、同じ 1 回目の要求の応答で陸が出る
  const slow = await relay(() => 8000);
  await chrome.open(slow.url);
  await until(landOut, 20000);
  const slowDraws = await draws(), slowRow = slowDraws.find(lit);
  check("P4-MRT-T03 (b) 応答が 8 秒遅れると、5 秒の後に行が出て、2 回目の要求が無いまま陸が出て、行が消える", slowRow != null && slowRow.at >= 5000 && slowRow.at < 8000 && litUntilLand(slowDraws) && slow.seen.requests === 3 && slow.seen.cut === 0,
    JSON.stringify({ slowDraws, seen: slow.seen }));

  // (c) 1 組目は代表点だけ 404 で残りは応答しない、2 組目は 3 つとも応答しない、3 組目で読める
  const stuck = await relay((name, group) => (group === 0 ? (name.startsWith("forecastLocalE.anchors") ? null : Infinity) : group === 1 ? Infinity : 0));
  await chrome.open(stuck.url);
  await until(rowOut);
  await evaluate("window.__skew = 30000; true");
  for (let i = 0; i < 160 && stuck.seen.requests < 6; i++) await sleep(50);
  const second = { ...stuck.seen };
  await evaluate("window.__skew = 60000; true");
  await until(landOut);
  await evaluate("window.__skew = 90000; true");
  await sleep(3000);
  const stuckDraws = await draws(), stuckRow = stuckDraws.find(lit);
  check("P4-MRT-T03 (c) 2 組続けて止まると、30 秒ごとに前の組を切ってから次の組を始め、3 組目で陸が出る。1 組目の行は 5 秒を待たず、要求は 9 本、同時に 3 本まで、読めた後は増えない",
    stuckRow != null && stuckRow.at < 5000 && second.requests === 6 && litUntilLand(stuckDraws) && JSON.stringify(stuck.seen) === JSON.stringify({ requests: 9, open: 0, most: 3, cut: 5, left: [0, 0, 0] }),
    JSON.stringify({ stuckDraws, second, seen: stuck.seen }));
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
