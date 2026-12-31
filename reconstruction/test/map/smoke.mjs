// P4-MAP-T07・T08 実 Chrome の smoke（P4-MAP-AC02〜AC06・AC08・AC09。終わりに P4-EMAP-T03・P4-MRT-T03・P4-TSL-T04）。node reconstruction/test/map/smoke.mjs
// 統合担当が開発機で走らせる（子の sandbox は listen できない）。先に tsc の 4 本（reconstruction/dist と dist/screen を作る）が要る。
// dist/screen の module を一時の dir へ写し、試験用のカードの登録（cards.js）と、frame・表示スケール・描き直しの入口を読む 3 か所と、点滅を止める 1 か所だけを差し替える（製品の module は変えない）。
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"; import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

import { startDisplayServer } from "../../dist/src/http-sse/http-sse.js";
import { openChrome, sleep } from "./chrome.mjs";
import { measure, servePage } from "./measure.mjs";

const repo = join(import.meta.dirname, "../../..");
const SHAPES = join(repo, "reconstruction/assets/gis/shapes");
// 本物の書体（BIZ UDPGothic の BIZUDPGothic-Regular.ttf・Bold.ttf）の dir。書体の file は repo に入れない（screen/smoke.mjs と同じ）
const FONT_DIR = process.env.FLEQ_SMOKE_FONT_DIR ?? null;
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
patch(/const view = overviewView\(next\.scale\);/, "const view = overviewView(window.__mapScale ?? next.scale);");
patch(/\nboot\(\);/, "\nwindow.__requestFrame = requestFrame; window.__mapAskedAt = () => landSet.askedAt;\nboot();"); patch(/drawMap\(next\);/, (call) => `${call} window.__drew?.(client.snapshot?.sequence ?? null);`); patch(/armClock\(at\);\s*checkNow\(\);/, (call) => `${call} window.__checked?.();`); // P4-MRT-T03: 描いた 1 回ごと・約 1 秒ごとの確かめの記録
patch(/const id = setTimeout\(\(\) => blink\(!lit\)/, `(window.__arms ??= []).push(performance.now()); const id = setTimeout(() => blink(window.__hold == null ? !lit : window.__hold === "lit")`); // P4-TSL-T04: 津波の線の点滅を、点灯（lit）か消灯（off）に止める。null なら製品のまま。__arms は timer を掛けた時刻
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
  await until(`performance.getEntriesByType("resource").filter((entry) => new URL(entry.name).pathname.startsWith("/display/map/")).length >= 4`);
  // P4-LS-T05: 本物の書体を、字を描く前に入れる。代わりの書体では字の幅の確かめにならないので、入っていなければ Fail（無い書体の名前で量った幅と比べる）
  const b64 = (name) => readFileSync(join(FONT_DIR, `BIZUDPGothic-${name}.ttf`)).toString("base64");
  const faces = FONT_DIR == null ? "" : `for (const [weight, data] of [["400", "${b64("Regular")}"], ["700", "${b64("Bold")}"]]) {
    const face = new FontFace("BIZ UDPGothic", Uint8Array.from(atob(data), (x) => x.charCodeAt(0)), { weight }); await face.load(); document.fonts.add(face); }`;
  check("書体 BIZ UDPGothic が page に入った", await evaluate(`(async () => { ${faces}
    const ctx = document.createElement("canvas").getContext("2d"), width = (font) => { ctx.font = font; return ctx.measureText("緊急地震速報（警報）を取り消します。").width; };
    const [regular, bold, other] = ["100px 'BIZ UDPGothic'", "700 100px 'BIZ UDPGothic'", "100px 'NoSuchFont123'"].map(width);
    return regular !== other && bold !== regular; })()`), FONT_DIR ?? "FLEQ_SMOKE_FONT_DIR が無い");
  const resources = await evaluate(`performance.getEntriesByType("resource").map((entry) => new URL(entry.name).pathname).filter((path) => path.startsWith("/display/map/")).sort()`);
  check("T07 取った形の file が 4 つ（P4-MAP-RES-01、P4-TSL-T04 (d)）", JSON.stringify(resources) === JSON.stringify(["/display/map/forecastLocalE.anchors.v1.json", "/display/map/forecastLocalE.overview.v1.json", "/display/map/pref.overview.v1.json", "/display/map/tsunamiArea.overview.v1.json"]), JSON.stringify(resources));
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
  // P4-LS-T05: 区域の字の字の間と描いた送り幅、名札の箱の幅が、計算の幅（17.27px・131.2px）と合う
  const widths = await evaluate(`(() => { const item = window.__mapFrame.map.find((p) => p.code === "741")?.label;
    const text = item == null ? null : [...document.querySelectorAll(".map-label")].find((t) => Number(t.getAttribute("x")) === item.x && Number(t.getAttribute("y")) === item.y);
    return text == null ? null : { spacing: parseFloat(getComputedStyle(text).letterSpacing), advance: text.getComputedTextLength(), name: document.querySelector(".map-name").getBoundingClientRect().width }; })()`);
  check("P4-LS-T05 区域の字の letter-spacing が −0.96px、741 の「4」の送り幅が 17.27px、名札の幅が 131.2px", widths != null
    && Math.abs(widths.spacing + 0.96) < 0.005 && Math.abs(widths.advance - 17.27) <= 0.1 && Math.abs(widths.name - 131.2) <= 0.5, JSON.stringify(widths));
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
  for (const [name, directory] of [["mapDirectory なし", null], ["G0 の形でない JSON", broken]]) {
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

  // ---- P4-MRT-T03（P4-MRT-AC01〜AC04・AC07）: 地図の file の取り直し。frame は差し替えない。30 秒は、画面の単調な時計を進めて待たずに見る（P4-SR-T03 と同じ形） ----
  // Date.now は止め、分の替わり目の描き直しを入れない（描き直しを頼み忘れても地図が出てしまうため）。秒の境目に止め、時計の tick は 1.02 秒ごとのまま
  // __draws は描いた 1 回ごとの記録、__drawn は最後に描いた時の地図の字（切り抜きの定義を含む）、__checks は約 1 秒ごとの確かめの時刻
  const COLOR_ROW = "予測震度の色を表示できません", LAND_ROW = "地図の陸を表示できません", LABEL_ROW = "予測震度の数字を表示できません", ALL_ROW = "地図を表示できません", LINE_ROW = "津波の線を表示できません";
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const monotonic = performance.now, wall = Math.floor(Date.now() / 1000) * 1000;
    window.__skew = 0; performance.now = () => monotonic.call(performance) + window.__skew; Date.now = () => wall;
    window.__picture = () => document.getElementById("map").innerHTML + document.getElementById("map-marks").innerHTML;
    window.__checks = []; window.__checked = () => { window.__checks.push(performance.now()); const once = window.__once; window.__once = null; once?.(); };
    window.__draws = []; window.__drew = (sequence) => {
      window.__draws.push({ at: performance.now(), sequence, land: (document.getElementById("map-land-shape")?.getAttribute("d") ?? "").length > 0,
        rows: [...document.querySelectorAll("#status > .row")].map((row) => row.textContent).filter((text) => ${JSON.stringify([COLOR_ROW, LAND_ROW, LABEL_ROW, ALL_ROW, LINE_ROW])}.includes(text)),
        painted: document.querySelectorAll("#map-regions > g[display=inline], #map-regions-7 > g[display=inline]").length, labels: [...document.querySelectorAll(".map-label")].map((text) => text.textContent),
        crosses: document.querySelectorAll("#map g[transform^='translate']").length, names: [...document.querySelectorAll(".map-name")].map((name) => name.textContent), title: document.getElementById("map-title")?.textContent ?? null });
      window.__drawn = window.__picture();
    };
  })();` });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const draws = () => evaluate("window.__draws");
  const last = (test) => `((draw) => draw != null && (${test}))(window.__draws.at(-1))`;
  const rowsAre = (...rows) => last(`JSON.stringify(draw.rows) === ${JSON.stringify(JSON.stringify(rows))}`);
  const WHOLE = last("draw.land && draw.painted > 0 && draw.labels.length > 0 && draw.rows.length === 0"); // 3 つとも読めた地図
  const LAND_FILE = /^(pref|forecastLocalE)\./; // 地図の 3 つの file。津波の線の file は別の組（P4-TSL-AC05）
  const mapRequests = () => evaluate(`performance.getEntriesByType("resource").filter((entry) => ${LAND_FILE}.test(new URL(entry.name).pathname.replace("/display/map/", ""))).length`);
  // 1 度出た物が、その後のどの描画でも消えない
  const stays = (list, test) => { const from = list.findIndex(test); return from >= 0 && list.slice(from).every(test); };
  const seen37 = (draw, want) => same([draw?.land, draw?.painted, draw?.labels.length, draw?.crosses, draw?.names, draw?.title, draw?.rows], [want.land, want.painted, want.labels, 1, ["豊後水道"], "予測震度", want.rows]);

  // (a) 代表点の file だけが壊れている間に続報が来て、file を直すと、次の報を待たずに続報の値で数字が出る
  const mending = join(work, "mending");
  cpSync(anchorsBroken, mending, { recursive: true });
  const mended = await serve(mending);
  servers.push(mended);
  mended.publishWire({ ...eewSnapshot(1, report, paints), smokeRight: 1 }, true);
  await chrome.open(`http://127.0.0.1:${mended.port}/display`);
  await until(`${rowsAre(LABEL_ROW)} && document.querySelectorAll(".card").length === 1`);
  const unread = (await draws()).at(-1), unreadCards = await evaluate(`document.querySelectorAll(".card").length`);
  check("P4-MRT-T03 (a) 代表点の file だけが壊れている: 行が 1 つ、陸・35 区域の塗り・× 印・名札・「予測震度」・カードは在り、数字は 0", seen37(unread, { land: true, painted: 35, labels: 0, rows: [LABEL_ROW] }) && unreadCards === 1, JSON.stringify({ unread, unreadCards }));
  const moved = { ...report, hypo: { text: "日向灘", cut: false }, epi: { text: "+32.1+132.1-30000/", cut: false } }, raised = paints.map(([code, level]) => [code, code === "741" ? 3 : level + 1]); // 741 だけは 1 字の段。2 字の段は 100% でどの区域にも載らず、字の描き忘れを見つけられない
  mended.publishWire({ ...eewSnapshot(2, moved, raised), smokeRight: 1 }, true);
  await until("window.__draws.at(-1)?.sequence === 2");
  const drawnBefore = (await draws()).length;
  cpSync(join(SHAPES, "forecastLocalE.anchors.v1.json"), join(mending, "forecastLocalE.anchors.v1.json"));
  await evaluate("window.__skew = 30000; true");
  await until(WHOLE);
  const allDraws = await draws(), mendedDraws = allDraws.slice(drawnBefore), mendedPicture = await evaluate("window.__drawn"), asked = await mapRequests();
  await chrome.open(`http://127.0.0.1:${mended.port}/display`);
  await until(WHOLE);
  const freshPicture = await evaluate("window.__drawn");
  check("P4-MRT-T03 (a) 直した後、新しい snapshot が無くても、1 回の描画で数字が出て行が消え、続報の値で初めから読めたページと同じになる。陸はずっと在り、要求は 4",
    mendedDraws.length === 1 && mendedDraws[0].sequence === 2 && mendedPicture === freshPicture && stays(allDraws, (draw) => draw.land)
    && same([mendedDraws[0].painted, mendedDraws[0].labels, mendedDraws[0].crosses, mendedDraws[0].names, mendedDraws[0].title, mendedDraws[0].rows], [35, ["3"], 1, ["日向灘"], "予測震度", []]) && asked === 4,
    JSON.stringify({ mendedDraws, same: mendedPicture === freshPicture, asked }));

  // names に合う形の file（既定は地図の 3 つ）の要求だけを自分で返し、ほかは製品の server へ流す中継。wait は、何の file の何回目の要求かから、返すまでの ms（Infinity は返さない、null は 503 の見出しだけを返して本文を終えない）か、それを後で決める Promise を返す
  // seen は、地図の file の要求の数・残っている数・同時に残った最多・返し終える前に切れた数・頼まれた file・組の最初の要求を受けた直前に残っていた数。読めない file は毎回の組で頼まれるので、初めて見る回数の要求が組の最初になる
  const relay = async (wait, names = LAND_FILE) => {
    const product = await serve(SHAPES), seen = { requests: 0, open: 0, most: 0, cut: 0, names: [], left: [] }, times = {};
    product.publishWire(eewSnapshot(1, report, paints), true);
    const front = createServer(async (incoming, outgoing) => {
      const name = /^\/display\/map\/([\w.]+)$/.exec(incoming.url)?.[1];
      if (name == null || !names.test(name)) {
        const upstream = httpRequest({ host: "127.0.0.1", port: product.port, path: incoming.url, headers: { ...incoming.headers, host: `127.0.0.1:${product.port}` } }, (answer) => {
          answer.on("error", () => outgoing.destroy());
          outgoing.writeHead(answer.statusCode, answer.headers); outgoing.flushHeaders(); answer.pipe(outgoing);
        });
        upstream.on("error", () => outgoing.destroy());
        outgoing.on("close", () => upstream.destroy());
        upstream.end();
        return;
      }
      const time = times[name] ?? 0;
      times[name] = time + 1;
      if (time === seen.left.length) seen.left.push(seen.open);
      seen.requests++; seen.names.push(name.split(".v1")[0]);
      seen.most = Math.max(seen.most, ++seen.open);
      outgoing.on("close", () => { seen.open--; if (!outgoing.writableFinished) seen.cut++; });
      const ms = await wait(name, time);
      if (ms == null) { outgoing.writeHead(503); outgoing.write("x"); return; }
      if (ms === Infinity) return;
      setTimeout(() => { outgoing.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); outgoing.end(readFileSync(join(SHAPES, name))); }, ms);
    });
    await new Promise((done) => front.listen(0, "127.0.0.1", done));
    servers.push({ close: () => { front.closeAllConnections(); front.close(); return product.close(); } });
    return { url: `http://127.0.0.1:${front.address().port}/display`, seen, publish: (value) => product.publishWire(value, true) };
  };
  const isPref = (name) => name.startsWith("pref."), isAnchors = (name) => name.includes(".anchors.");
  // 最初に何かが出た描画: 5 秒の後で、陸・× 印・名札・「予測震度」と、色・数字の 2 行が 1 回で出る。その前の描画には、陸も行も無い
  const firstShown = (list) => list.find((draw) => draw.land || draw.rows.length > 0 || draw.crosses > 0);
  const cutAtFive = (list) => { const first = firstShown(list); return first != null && first.at >= 5000 && first.at < 8000 && seen37(first, { land: true, painted: 0, labels: 0, rows: [COLOR_ROW, LABEL_ROW] }); };

  // (b) 陸はすぐ、区域の形は 8 秒後に読め、代表点は応答しない: 5 秒で区切り、8 秒で塗りが足され、30 秒で代表点だけを頼み直す
  const slow = await relay((name, time) => (isPref(name) || time > 0 ? 0 : isAnchors(name) ? Infinity : 8000));
  await chrome.open(slow.url);
  await until(rowsAre(LABEL_ROW), 20000);
  const slowMiddle = (await draws()).at(-1), slowRequests = slow.seen.requests;
  await evaluate("window.__skew = 30000; true");
  await until(WHOLE);
  const slowDraws = await draws();
  check("P4-MRT-T03 (b) 5 秒の後の 1 回の描画で陸・× 印と 2 行が出て、8 秒の応答で 2 回目の要求が無いまま塗りが出て色の行だけが消え、30 秒の後に代表点だけを頼んで数字が出る。要求は 4",
    cutAtFive(slowDraws) && slowRequests === 3 && seen37(slowMiddle, { land: true, painted: 35, labels: 0, rows: [LABEL_ROW] }) && seen37(slowDraws.at(-1), { land: true, painted: 35, labels: 2, rows: [] })
    && stays(slowDraws, (draw) => draw.land) && stays(slowDraws, (draw) => draw.painted === 35) && slow.seen.requests === 4 && slow.seen.names.at(-1) === "forecastLocalE.anchors" && slow.seen.cut === 1 && same(slow.seen.left, [0, 0]),
    JSON.stringify({ slowDraws, slowRequests, seen: slow.seen }));

  // (c) 1 組目は陸だけ読め、代表点は 503 の本文が終わらず、区域の形は応答しない。2 組目は残りの 2 つとも応答しない。3 組目で読める
  const stuck = await relay((name, time) => (isPref(name) || time > 1 ? 0 : time === 0 && isAnchors(name) ? null : Infinity));
  await chrome.open(stuck.url);
  await until(rowsAre(COLOR_ROW, LABEL_ROW));
  const cutEarly = stuck.seen.cut; // 組を打ち切る前に、503 の本文だけが切れている
  await evaluate("window.__skew = 30000; true");
  for (let i = 0; i < 160 && stuck.seen.requests < 5; i++) await sleep(50);
  const second = stuck.seen.requests;
  await evaluate("window.__skew = 60000; true");
  await until(WHOLE);
  await evaluate("window.__skew = 90000; true");
  await sleep(3000);
  const stuckDraws = await draws();
  check("P4-MRT-T03 (c) 503 が在っても 5 秒までは陸も行も無い。止まった組を 30 秒で切ってから次の組を始め、3 組目で塗りと数字が出る。陸は消えず、要求は 7 本（3・2・2）、同時に 3 本まで、読めた後は増えない",
    cutAtFive(stuckDraws) && cutEarly === 1 && second === 5 && stays(stuckDraws, (draw) => draw.land) && seen37(stuckDraws.at(-1), { land: true, painted: 35, labels: 2, rows: [] })
    && same([stuck.seen.requests, stuck.seen.open, stuck.seen.cut, stuck.seen.left], [7, 0, 4, [0, 0, 0]]) && stuck.seen.most <= 3 && stuck.seen.names.slice(3).every((name) => name !== "pref.overview"),
    JSON.stringify({ stuckDraws, cutEarly, second, seen: stuck.seen }));

  // (d) 陸だけ・区域の形だけ・3 つともが壊れた server。塗りの色は、全部読めたページで選んだ同じ点の画素で見る（塗りが切り抜かれて見えなくなる形は、要素の数では見つからない）
  const sevenPaints = paints.map(([code, level]) => [code, code === "571" ? 9 : level]); // 震度 7 の予測が在る見本は無いので、571 の段だけを替えた合成
  const whole = await serve(SHAPES);
  servers.push(whole);
  whole.publishWire(eewSnapshot(1, report, paints), true);
  await chrome.open(`http://127.0.0.1:${whole.port}/display`);
  await until(WHOLE);
  // 571 と陸の中で、県の線と区域の線から 2px 以上、× 印・名札・区域の字から離れた点
  const inside571 = await evaluate(`(() => {
    const area = document.getElementById("map-area-571"), land = document.getElementById("map-land-shape"), box = area.getBBox();
    const boxes = [...document.querySelectorAll(".map-label, #map g[transform^='translate'], .map-name, #map-title, #status")].map((node) => node.getBoundingClientRect());
    const steady = (x, y) => [-2, 0, 2].every((dx) => [-2, 0, 2].every((dy) => { const p = new DOMPoint(x + dx, y + dy); return area.isPointInFill(p) && land.isPointInFill(p) && !land.isPointInStroke(p); }));
    for (let x = box.x; x < box.x + box.width; x += 0.5) for (let y = box.y; y < box.y + box.height; y += 0.5)
      if (steady(x, y) && boxes.every((r) => x < r.left - 4 || x > r.right + 4 || y < r.top - 4 || y > r.bottom + 4)) return { x, y };
    return null; })()`);
  // 震度 7 では 571 に字「7」が載るので、字は隠したまま撮る（__picture には入らない）
  const at571 = async () => {
    if (inside571 == null) return [];
    await evaluate(`document.getElementById("smoke-571") ?? document.head.append(Object.assign(document.createElement("style"), { id: "smoke-571", textContent: ".map-label { visibility: hidden; }" })); true`);
    await nextPaint();
    return pixel(inside571.x, inside571.y);
  };
  const is = (rgb, want) => rgb.length === 3 && near(rgb, want);
  const wholeColor = await at571();
  whole.publishWire(eewSnapshot(2, report, sevenPaints), true);
  await until(last("draw.sequence === 2"));
  const edge571 = await edgePixels("571", null, "out"), wholeSeven = await at571();
  await chrome.open(`http://127.0.0.1:${whole.port}/display`);
  await until(`${WHOLE} && ${last("draw.sequence === 2")}`);
  const sevenPicture = await evaluate("window.__drawn");
  check("P4-MRT-T03 (d) 比べる元: 全部読めたページの 571 の点は、4 の塗り・震度 7 の塗り・境から内へ 0.25px が震度 7 の線。比べる字に陸の切り抜きの定義と参照が在る",
    is(wholeColor, [244, 227, 134]) && is(wholeSeven, [192, 28, 146]) && edge571.colors != null && near(edge571.colors[0], [205, 94, 176]) && sevenPicture.includes('id="map-land-clip"') && sevenPicture.split('clip-path="url(#map-land-clip)"').length === 4,
    JSON.stringify({ inside571, wholeColor, wholeSeven, edge571 }));

  // 地物の数は 47 のまま、愛媛県だけが無い陸
  const landBroken = join(work, "land-broken"), areasBroken = join(work, "areas-broken");
  for (const [directory, file] of [[landBroken, "pref.overview"], [areasBroken, "forecastLocalE.overview"]]) { cpSync(anchorsBroken, directory, { recursive: true }); cpSync(join(SHAPES, "forecastLocalE.anchors.v1.json"), join(directory, "forecastLocalE.anchors.v1.json")); cpSync(join(broken, `${file}.v1.json`), join(directory, `${file}.v1.json`)); }
  const noEhime = JSON.parse(readFileSync(join(SHAPES, "pref.overview.v1.json"), "utf8"));
  noEhime.features = noEhime.features.map((feature) => (feature.properties.code === "38" ? noEhime.features.find((other) => other.properties.code === "37") : feature));
  writeFileSync(join(landBroken, "pref.overview.v1.json"), JSON.stringify(noEhime));
  const openBroken = async (directory, row) => {
    const other = await serve(directory);
    servers.push(other);
    other.publishWire(eewSnapshot(1, report, paints), true);
    await chrome.open(`http://127.0.0.1:${other.port}/display`);
    await until(`${rowsAre(row)} && ${last("draw.sequence === 1")}`);
    return { other, draw: (await draws()).at(-1), color: await at571() };
  };
  const noAreas = await openBroken(areasBroken, COLOR_ROW);
  check("P4-MRT-T03 (d) 区域の形だけが壊れている: 陸・× 印・名札・「予測震度」と行が出て、塗りと数字は 0。571 の点は陸の色", seen37(noAreas.draw, { land: true, painted: 0, labels: 0, rows: [COLOR_ROW] }) && is(noAreas.color, [44, 49, 61]), JSON.stringify([noAreas.draw, noAreas.color]));
  const noFiles = await openBroken(broken, ALL_ROW), noFilesMap = await evaluate(`[document.getElementById("map").children.length, document.getElementById("map-marks").children.length]`);
  check("P4-MRT-T03 (d) 3 つとも壊れている: 行が 1 つで、地図は海の色だけ", same(noFiles.draw.rows, [ALL_ROW]) && same(noFilesMap, [0, 0]) && is(noFiles.color, [12, 16, 40]), JSON.stringify([noFiles.draw, noFilesMap, noFiles.color]));
  // 3 つとも読めない間に取り消された速報は、復旧しても出ない
  noFiles.other.publishWire(eewSnapshot(2, { ...report, epi: null, cancel: { at: "2024-04-17T23:17:00+09:00", text: null, form: "one" } }, []), true);
  await until(last("draw.sequence === 2"));
  cpSync(SHAPES, broken, { recursive: true });
  await evaluate("window.__skew = 30000; true");
  await until(last("draw.land && draw.rows.length === 0"));
  const revived = (await draws()).at(-1);
  check("P4-MRT-T03 (d) 3 つとも読めない間に取り消された後、直すと、陸だけが出て行が消え、塗り・数字・× 印・名札・「予測震度」は無い", same([revived.land, revived.painted, revived.labels, revived.crosses, revived.names, revived.title, revived.rows], [true, 0, [], 0, [], null, []]), JSON.stringify(revived));
  const noLand = await openBroken(landBroken, LAND_ROW);
  check("P4-MRT-T03 (d) 陸の形だけが壊れている（愛媛県が無い）: 陸が無く、ほかは全部出る。571 の点は 4 の塗りの色", seen37(noLand.draw, { land: false, painted: 35, labels: 2, rows: [LAND_ROW] }) && is(noLand.color, [244, 227, 134]), JSON.stringify([noLand.draw, noLand.color]));
  noLand.other.publishWire(eewSnapshot(2, report, sevenPaints), true);
  await until(last("draw.sequence === 2"));
  const bareSeven = await at571(), bareEdge = edge571.points == null ? [] : await pixel(edge571.points.inner.x, edge571.points.inner.y);
  cpSync(join(SHAPES, "pref.overview.v1.json"), join(landBroken, "pref.overview.v1.json"));
  await evaluate("window.__skew = 30000; true");
  await until(WHOLE);
  const landPicture = await evaluate("window.__drawn"), landRows = (await draws()).at(-1)?.rows;
  check("P4-MRT-T03 (d) 陸が無い間も 571 の震度 7 の塗りと境の線が同じ点に出て、陸を直すと行が消え、切り抜きを含めて初めから読めたページと同じになる",
    is(bareSeven, [192, 28, 146]) && is(bareEdge, [205, 94, 176]) && same(landRows, []) && landPicture === sevenPicture, JSON.stringify({ bareSeven, bareEdge, landRows, same: landPicture === sevenPicture }));

  // (e) 組の始めから 30 秒を過ぎ、次の確かめが来る前に届いた代表点は、読めた物として使う
  let release = null;
  const late = await relay((name) => (isAnchors(name) ? new Promise((done) => { release = () => done(0); }) : 0));
  await chrome.open(late.url);
  await until(rowsAre(LABEL_ROW));
  const jumped = await evaluate(`new Promise((done) => { window.__once = () => { window.__skew += window.__mapAskedAt() + 30200 - performance.now(); done({ at: performance.now(), since: performance.now() - window.__mapAskedAt(), checks: window.__checks.length }); }; })`);
  release();
  await until(WHOLE);
  const lateDraw = (await draws()).at(-1), nextCheck = (await evaluate("window.__checks"))[jumped.checks] ?? Infinity;
  await sleep(3000);
  const lateChecks = await evaluate("window.__checks.length");
  check("P4-MRT-T03 (e) 30,200ms に届いた代表点の数字が、次の確かめより先に出て行が消え、その後の確かめでも要求は 3 のまま", Math.abs(jumped.since - 30200) < 5 && seen37(lateDraw, { land: true, painted: 35, labels: 2, rows: [] }) && lateDraw.at < nextCheck
    && lateChecks >= jumped.checks + 2 && late.seen.requests === 3 && late.seen.cut === 0, JSON.stringify({ jumped, lateDraw, nextCheck, lateChecks, seen: late.seen }));

  // ---- P4-TSL-T04（P4-TSL-AC02・AC03・AC05・AC06・AC10）: 津波の線。30 秒は、上と同じく画面の単調な時計を進めて見る ----
  // (a)〜(k) は点灯で止めて画素を読む。(f) の終わりの 2 つと (l)(m) は、下で止めるのをやめてから見る
  const holding = (await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__hold = "lit";` })).identifier;
  const areasOf = (table) => table.flatMap(([cls, codes]) => codes.split(" ").map((code) => [code, cls]));
  // 能登（EventID 20240101161010）の 16:22・20:30・翌 01:15 の区分
  const noto = areasOf([["majorWarning", "360"], ["warning", "240 340 341 350 361 370 520"], ["advisory", "102 110 111 200 230 500 540 550 551 700 711 720 731"], ["forecast", "101 120 201 202 730"]]);
  const eased = noto.map(([code, cls]) => [code, code === "360" ? "warning" : cls]);
  const calmed = noto.map(([code, cls]) => [code, cls === "forecast" ? cls : "advisory"]);
  const withTsunami = (base, forecast) => ({ ...base, current: { ...base.current, tsunami: { ...base.current.tsunami, wire: { composites: [{ forecast, observed: [] }], forecasts: [] } } } });
  const ANY = /./, isLine = (name) => name.startsWith("tsunamiArea."), drawnLines = `document.querySelectorAll("#map-tsunami-sea > use").length`, landOut = last("draw.land");
  const lastRows = () => evaluate("window.__draws.at(-1)?.rows"), RGB = { major: [211, 99, 251], warning: [255, 117, 92], advisory: [249, 219, 56], dark: [0, 0, 0], sea: [12, 16, 40], land: [44, 49, 61], edge: [255, 216, 74], int7: [192, 28, 146], cross: [255, 23, 68] };
  // 予報区の海岸の線から k px（正は海の側、負は陸の側、0 は線の上）の点を実の形から選ぶ。線分の中点から法線の向きへ k 進んだ点のうち、線からの距離が本当に k（±0.25）で、±0.2px の 4 点も同じ側にあり、
  // ほかの全部の予報区の線（線が出ていなくても、海の側を切る）から 12px（k が 0 の時は 3px）離れ、陸の側の 2px から先では陸の形の線（県境と海岸）にも掛からない点を、全体から均等に limit 個まで
  const coastPoints = (code, k, limit) => evaluate(`(() => {
    const NS = "http://www.w3.org/2000/svg", k = ${k}, own = document.getElementById("map-tsunami-${code}"), d = own.getAttribute("d"), land = document.getElementById("map-land-shape"), made = [];
    const probe = (value, width) => { const path = document.createElementNS(NS, "path"); path.setAttribute("d", value); path.setAttribute("fill", "none"); path.setAttribute("stroke", "black"); path.setAttribute("stroke-width", width); document.querySelector("#map defs").append(path); made.push(path); return path; };
    const rest = [...document.querySelectorAll('path[id^="map-tsunami-"]')].filter((path) => path !== own).map((path) => path.getAttribute("d")).join("");
    const others = probe(rest, k === 0 ? 6 : 24), border = probe(land.getAttribute("d"), 3), below = probe(d, 2 * Math.abs(k) - 0.5), above = probe(d, 2 * Math.abs(k) + 0.5);
    const hit = (path, x, y) => path.isPointInStroke(new DOMPoint(x, y)), ashore = (x, y) => land.isPointInFill(new DOMPoint(x, y)), found = [];
    const fits = (x, y) => hit(above, x, y) && !hit(below, x, y) && [[0.2, 0], [-0.2, 0], [0, 0.2], [0, -0.2]].every(([dx, dy]) => ashore(x + dx, y + dy) === k < 0) && !(k < -2 && hit(border, x, y));
    for (const piece of d.split("M").filter(Boolean)) {
      const line = piece.split("L").map((text) => text.split(" ").map(Number));
      for (let i = 1; i < line.length; i++) {
        const [px, py] = line[i - 1], [qx, qy] = line[i], length = Math.hypot(qx - px, qy - py);
        if (length < 0.6) continue;
        for (const side of k === 0 ? [0] : [1, -1]) {
          const x = (px + qx) / 2 - (qy - py) / length * side * k, y = (py + qy) / 2 + (qx - px) / length * side * k;
          if (!hit(others, x, y) && (k === 0 || fits(x, y))) found.push({ x, y });
        }
      }
    }
    for (const path of made) path.remove();
    return Array.from({ length: Math.min(${limit}, found.length) }, (_, i) => found[Math.floor(i * found.length / Math.min(${limit}, found.length))]); })()`);
  const colorsAt = async (code, k, limit) => { const out = []; for (const { x, y } of await coastPoints(code, k, limit)) out.push(await pixel(x, y)); return out; };
  const all = (colors, name) => colors.length > 0 && colors.every((rgb) => near(rgb, RGB[name]));
  const bands = async (code, wants) => {
    const seen = [];
    for (const [k, name] of wants) seen.push([k, name, await colorsAt(code, k, 5)]);
    return { ok: seen.every(([, name, colors]) => all(colors, name)), seen };
  };
  const hideLabels = () => evaluate(`document.head.append(Object.assign(document.createElement("style"), { textContent: ".map-label { visibility: hidden; }" })); true`); // 区域の字は線より手前に出るので、画素を読む間は隠す

  const coastal = await serve(SHAPES);
  servers.push(coastal);
  coastal.publishWire(withTsunami(snapshot(1, 0), noto), true);
  await chrome.open(`http://127.0.0.1:${coastal.port}/display`);
  await until(`${landOut} && ${drawnLines} === 21`, 15000);
  const major = await bands("360", [[0.5, "major"], [2, "major"], [7, "major"], [9, "sea"], [-0.5, "dark"], [-3, "land"]]);
  check("P4-TSL-T04 (a)(b) 大津波警報（360）: 海の側へ 8px が紫、陸の側は 1px の暗い線の先が陸で、紫は無い", major.ok, JSON.stringify(major));
  for (const [code, name] of [["340", "warning"], ["200", "advisory"]]) {
    const thin = await bands(code, [[0.5, name], [1.5, name], [2.5, name], [4.5, "sea"], [-0.5, name], [-1.5, "dark"], [-3, "land"]]);
    check(`P4-TSL-T04 (a)(b) ${name}（${code}）: 海の側へ 3px と陸の側へ 1px が自分の色、その先の 1px が暗い線`, thin.ok, JSON.stringify(thin));
  }
  const strokes = await evaluate(`(() => { const uses = [...document.querySelectorAll(".map-tsunami > use")]; return { count: uses.length, colors: new Set([...document.querySelectorAll("#map-tsunami-sea > use")].map((use) => getComputedStyle(use).stroke)).size,
    round: uses.every((use) => getComputedStyle(use).strokeLinecap === "round" && getComputedStyle(use).strokeLinejoin === "round"), all: document.querySelectorAll('[id^="map-tsunami-"], [id^="map-tsunami-cut-"] > path, .map-tsunami > use').length }; })()`);
  // 21 予報区の、海の側・暗い線・（大津波警報を除く）海岸の 2px で 62。ほかに、66 予報区の線の path・切り抜き・切り抜きの path と、まとまり 3 つ
  check("P4-TSL-T04 (a) 3 つの色の線があり、どの線も端と角が round、要素は P4-TSL-RES-02 の内", same(strokes, { count: 62, colors: 3, round: true, all: 263 }), JSON.stringify(strokes));

  // 海岸の近くの画素をまとめて読む。a の海岸と b の海岸までの距離（px の中心から線分まで）が test を満たし、陸の外に在る px と、その色
  const seaPixels = async (a, b, test) => {
    const found = await evaluate(`(() => {
      const land = document.getElementById("map-land-shape"), segments = (code) => document.getElementById("map-tsunami-" + code).getAttribute("d").split("M").filter(Boolean).flatMap((piece) => { const v = piece.split("L").map((text) => text.split(" ").map(Number)); return v.slice(1).map((q, i) => [v[i], q]); });
      const far = (list, x, y) => Math.min(...list.map(([[px, py], [qx, qy]]) => { const dx = qx - px, dy = qy - py, t = Math.min(1, Math.max(0, ((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(x - px - t * dx, y - py - t * dy); }));
      const A = segments("${a}"), B = segments("${b}"), xs = B.flat().map(([x]) => x), ys = B.flat().map(([, y]) => y), out = [];
      for (let x = Math.floor(Math.min(...xs)) - 8; x < Math.max(...xs) + 8; x++) for (let y = Math.floor(Math.min(...ys)) - 8; y < Math.max(...ys) + 8; y++) {
        const cx = x + 0.5, cy = y + 0.5, b = far(B, cx, cy);
        if (b > 8 || land.isPointInFill(new DOMPoint(cx, cy))) continue;
        const a = far(A, cx, cy);
        if (${test}) out.push([x, y]);
      }
      return out; })()`);
    if (found.length === 0) return [];
    const x0 = Math.min(...found.map(([x]) => x)), y0 = Math.min(...found.map(([, y]) => y)), width = Math.max(...found.map(([x]) => x)) - x0 + 1, height = Math.max(...found.map(([, y]) => y)) - y0 + 1;
    const { data } = await send("Page.captureScreenshot", { format: "png", clip: { x: x0, y: y0, width, height, scale: 1 } });
    // canvas で PNG を画素に戻す
    const rgba = await evaluate(`(async () => { const image = await createImageBitmap(await (await fetch("data:image/png;base64,${data}")).blob()), canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext("2d");
      context.drawImage(image, 0, 0); return [image.width, [...context.getImageData(0, 0, image.width, image.height).data]]; })()`);
    if (rgba[0] !== width) throw new Error(`撮った幅 ${rgba[0]} が ${width} でない`);
    return found.map(([x, y]) => { const at = ((y - y0) * width + x - x0) * 4; return rgba[1].slice(at, at + 3); });
  };
  const count = (colors, name) => colors.filter((rgb) => near(rgb, RGB[name])).length;
  // b の海岸から 8px 以内で、a の海岸までの方が 3px 以上短い海
  const NEARER = "a + 3 <= b";
  const toyama = await seaPixels("350", "360", NEARER);
  check("P4-TSL-T04 (j) 能登 16:22: 富山県の海岸の方が近い海に、能登の紫が無い", toyama.length > 0 && count(toyama, "major") === 0, JSON.stringify({ pixels: toyama.length, major: count(toyama, "major") }));

  // (c) 予測震度 7 の石川県能登（細分区域 390）を、津波予報区 360 に重ねる
  await evaluate(`document.getElementById("map-tsunami-360").__smoke = true`);
  await hideLabels();
  const seabed = { ...report, epi: null }, shake = [["390", 9]];
  coastal.publishWire(withTsunami(eewSnapshot(2, seabed, shake), noto), true);
  await until("window.__draws.at(-1)?.sequence === 2");
  const layered = { major: await colorsAt("360", 6, 8), edge: await colorsAt("360", 1, 8), int7: await colorsAt("360", -3, 8) };
  check("P4-TSL-T04 (c) 大津波警報の海岸が震度 7: 線の紫・枠の黄・震度 7 の塗りが全部在る", Object.entries(layered).every(([name, colors]) => colors.some((rgb) => near(rgb, RGB[name]))), JSON.stringify(layered));
  coastal.publishWire(withTsunami(eewSnapshot(3, seabed, shake), eased), true);
  await until("window.__draws.at(-1)?.sequence === 3");
  const strip = [...await colorsAt("360", 0.5, 8), ...await colorsAt("360", -0.5, 8)];
  check("P4-TSL-T04 (c) 津波警報に替えると、360 の海岸の 2px は枠と塗りの手前で津波警報の色。形の要素は同じ物のまま", strip.length === 16 && all(strip, "warning") && await evaluate(`document.getElementById("map-tsunami-360").__smoke === true`), JSON.stringify(strip));
  const coastline = JSON.parse(readFileSync(join(SHAPES, "tsunamiArea.overview.v1.json"), "utf8")).features.find((item) => item.properties.code === "360").geometry;
  const shore = coastline.type === "LineString" ? coastline.coordinates : coastline.coordinates[0], [lon, lat] = shore[Math.floor(shore.length / 2)];
  const spot = await evaluate(`(async () => { const map = await import("/display/map.js"), view = map.overviewView(100), [x, y] = map.project(${lon}, ${lat}); return { x: view.scale * x + view.tx, y: view.scale * y + view.ty }; })()`);
  const under = await pixel(spot.x, spot.y);
  coastal.publishWire(withTsunami(eewSnapshot(4, { ...report, epi: { text: `+${lat}+${lon}-10000/`, cut: false } }, []), eased), true); // 海岸の 2px が在る区分のまま見る
  await until("window.__draws.at(-1)?.sequence === 4");
  const over = await pixel(spot.x, spot.y);
  check("P4-TSL-T04 (c) 海岸の上の × 印は線の手前", near(under, RGB.warning) && near(over, RGB.cross), JSON.stringify({ spot, under, over }));

  // 同じページで、2 予報区（711・720）が線なしの区分になり、続けて全部解除になる
  const shownUses = () => evaluate(`[...document.querySelectorAll(".map-tsunami > use")].map((use) => use.parentNode.id.slice("map-tsunami-".length) + use.getAttribute("href").slice("#map-tsunami-".length)).sort()`);
  const beforeLift = await shownUses();
  coastal.publishWire(withTsunami(snapshot(5, 0), eased.map(([code, cls]) => [code, code === "711" || code === "720" ? "forecast" : cls])), true);
  await until("window.__draws.at(-1)?.sequence === 5");
  const fewer = await shownUses();
  coastal.publishWire(withTsunami(snapshot(6, 0), []), true);
  await until("window.__draws.at(-1)?.sequence === 6");
  const lifted = await shownUses();
  check("P4-TSL-T04 線なしの区分になった予報区だけ、海の側・暗い線・海岸の 2px が全部無くなり、全部解除で 0 になる", beforeLift.length === 63 && ["sea", "dark", "coast"].every((part) => ["711", "720"].every((code) => beforeLift.includes(part + code)))
    && same(fewer, beforeLift.filter((item) => !/(711|720)$/.test(item))) && lifted.length === 0, JSON.stringify({ before: beforeLift.length, fewer: fewer.length, lifted }));

  // (e) 線が先に読めた時と、陸が先に読めた時で、最後の画面が同じ
  const scene = withTsunami(eewSnapshot(1, report, paints), noto), pictures = [];
  for (const first of [isLine, (name) => !isLine(name)]) {
    const staged = await relay((name) => (first(name) ? 0 : 3000), ANY);
    staged.publish(scene);
    await chrome.open(staged.url);
    const alone = await until(first === isLine ? `${drawnLines} === 21 && document.getElementById("map-land") == null` : `${landOut} && ${drawnLines} === 0`, 10000);
    await until(`${landOut} && ${drawnLines} === 21`, 15000);
    pictures.push({ alone, lines: await evaluate(drawnLines), picture: await evaluate("window.__picture()") });
  }
  check("P4-TSL-T04 (e) 線と陸のどちらが先に読めても、最後に両方があり、同じ画面になる", pictures.every(({ alone, lines }) => alone && lines === 21) && pictures[0].picture === pictures[1].picture, JSON.stringify(pictures.map(({ alone, lines, picture }) => ({ alone, lines, length: picture.length }))));

  // (f) 線の file だけが読めない（503）。直すと、新しい snapshot が無くても 30 秒の後に線が出る。津波の値が無ければ取り直さない
  let down = true, asks = 0;
  const lineless = await relay((name) => { if (!isLine(name)) return 0; asks++; return down ? null : 0; }, ANY);
  lineless.publish(scene);
  await chrome.open(lineless.url);
  await until(last(`draw.land && draw.painted > 0 && draw.rows.length > 0`), 15000);
  const without = { rows: await lastRows(), painted: (await evaluate(readMap)).painted, lines: await evaluate(drawnLines), asks };
  check("P4-TSL-T04 (f) 線の file だけが読めない: 陸と予測震度の塗りが出て、行が 1 つ", same(without, { rows: [LINE_ROW], painted: 35, lines: 0, asks: 1 }), JSON.stringify(without));
  down = false;
  await evaluate("window.__skew = 30000; true");
  await until(`${drawnLines} > 0`);
  const back = { lines: await evaluate(drawnLines), rows: await lastRows(), sequence: await evaluate("window.__draws.at(-1)?.sequence"), asks };
  check("P4-TSL-T04 (f) 直すと、新しい snapshot が無くても、30 秒の後に線が出て行が消える", same(back, { lines: 21, rows: [], sequence: 1, asks: 2 }), JSON.stringify(back));
  down = true; asks = 0;
  lineless.publish(eewSnapshot(2, report, paints));
  await chrome.open(lineless.url);
  await until(last("draw.land && draw.sequence === 2"), 15000);
  await evaluate("window.__skew = 30000; true");
  await sleep(3000);
  const calm = { asks, rows: await lastRows() };
  check("P4-TSL-T04 (f) 津波の値の無いページでは、30 秒進めても、線の file の要求は開いた時の 1 回だけで、行は無い", same(calm, { asks: 1, rows: [] }), JSON.stringify(calm));

  // (g) 線の file の応答が返らない
  const mute = await relay((name) => (isLine(name) ? Infinity : 0), ANY);
  mute.publish(scene);
  await chrome.open(mute.url);
  await until(`window.__draws.at(-1)?.rows.includes("${LINE_ROW}") === true`, 10000);
  const lateRow = (await draws()).find((draw) => draw.rows.includes(LINE_ROW));
  check("P4-TSL-T04 (g) 線の file の応答が返らないと、5 秒の後に行が出る", lateRow != null && lateRow.at >= 5000 && lateRow.at < 8000, JSON.stringify(lateRow));

  // (h) 陸の file だけ・地図の 3 つの file が全部読めない
  const lineOnSea = async () => ({ lines: await evaluate(drawnLines), dark: await evaluate(`document.getElementById("map-tsunami-dark") != null`), purple: near(await pixel(spot.x, spot.y), RGB.major) });
  let sunk = true;
  const landless = await relay((name) => (sunk && isPref(name) ? null : 0), ANY);
  landless.publish(scene);
  await chrome.open(landless.url);
  await until(`${rowsAre(LAND_ROW)} && ${drawnLines} > 0`, 15000);
  const afloat = await lineOnSea();
  check("P4-TSL-T04 (h) 陸の file だけが読めない: 津波の線が出て、暗い線は無く、「地図の陸を表示できません」が在る", same(afloat, { lines: 21, dark: false, purple: true }) && same(await lastRows(), [LAND_ROW]), JSON.stringify(afloat));
  sunk = false;
  await evaluate("window.__skew = 30000; true");
  await until(landOut);
  const raisedPicture = await evaluate("window.__picture()"), raisedRows = await lastRows();
  await chrome.open(landless.url);
  await until(`${landOut} && ${drawnLines} === 21`, 15000);
  const wholePicture = await evaluate("window.__picture()");
  check("P4-TSL-T04 (h) 陸の file を直すと、30 秒の後に陸が出て、線の形と前後が、初めから全部読めたページと同じ", raisedRows.length === 0 && raisedPicture === wholePicture, JSON.stringify({ raisedRows, lengths: [raisedPicture.length, wholePicture.length] }));
  const drowned = await relay((name) => (isLine(name) ? 0 : null), ANY);
  drowned.publish(scene);
  await chrome.open(drowned.url);
  await until(`${rowsAre(ALL_ROW)} && ${drawnLines} > 0`, 15000);
  const adrift = await lineOnSea();
  check("P4-TSL-T04 (h) 地図の 3 つの file が全部読めない: 津波の線が海の色の上に出て、「地図を表示できません」が在る", same(adrift, { lines: 21, dark: false, purple: true }) && same(await lastRows(), [ALL_ROW]), JSON.stringify(adrift));

  // 見本の電文の区分を写した通常の値
  const KINDS = { 53: "majorWarning", 52: "majorWarning", 51: "warning", 62: "advisory", 71: "forecast" };
  const sampleAreas = (file) => { const text = readFileSync(join(repo, `test/fixtures/${file}.xml`), "utf8");
    return [...text.slice(text.indexOf("<Forecast>"), text.indexOf("</Forecast>")).matchAll(/<Area>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>\s*<\/Area>\s*<Category>\s*<Kind>\s*<Name>[^<]*<\/Name>\s*<Code>(\d+)<\/Code>/g)].map(([, code, kind]) => [code, KINDS[kind]]); };
  const tally = (areas) => ["majorWarning", "warning", "advisory"].map((cls) => areas.filter(([, item]) => item === cls).length);

  // (i) 狭い海を挟んで大津波警報と向かい合う津波警報の海岸
  const busy = sampleAreas("32-39_12_02_250206_VTSE41");
  coastal.publishWire(withTsunami(snapshot(7, 0), busy), true);
  await chrome.open(`http://127.0.0.1:${coastal.port}/display`);
  await until(`${landOut} && ${drawnLines} === 66`, 15000);
  for (const [name, code] of [["岡山県", "560"], ["福岡県瀬戸内海沿岸", "710"]]) {
    const shores = await colorsAt(code, 0, 8);
    check(`P4-TSL-T04 (i) 大津波警報 29・津波警報 15・津波注意報 22 の日に、${name}の海岸に津波警報の色が在る`, same(tally(busy), [29, 15, 22]) && all(shores, "warning"), JSON.stringify({ tally: tally(busy), shores }));
  }

  // (j) 切り抜き: 青森県太平洋沿岸（201）と岩手県（210）が大津波警報、陸奥湾（202）は線なし
  const tohoku = sampleAreas("32-39_11_09_250206_VTSE41");
  coastal.publishWire(withTsunami(snapshot(8, 0), tohoku), true);
  await until(`window.__draws.at(-1)?.sequence === 8 && ${drawnLines} === 23`);
  const mutsu = await seaPixels("202", "201", NEARER), pacific = await colorsAt("201", 2, 5), border = await seaPixels("210", "201", "Math.min(a, b) <= 7 && Math.abs(a - b) <= 2");
  check("P4-TSL-T04 (j) 陸奥湾の海岸の方が近い海に、青森県太平洋沿岸の紫が無く、太平洋の側には在る", same(tally(tohoku), [4, 4, 15]) && mutsu.length > 0 && count(mutsu, "major") === 0 && all(pacific, "major"), JSON.stringify({ tally: tally(tohoku), pixels: mutsu.length, major: count(mutsu, "major"), pacific }));
  check("P4-TSL-T04 (j) 同じ区分が隣り合う境（岩手県と青森県太平洋沿岸）に、海の色の筋が無い", border.length > 0 && count(border, "sea") === 0 && count(border, "major") > 0, JSON.stringify({ pixels: border.length, sea: count(border, "sea"), major: count(border, "major") }));

  // (k) 線の file の sea が無い・茨城県（300）の座標だけが範囲の外
  for (const [name, change, purple] of [["sea が無い", (file) => { delete file.sea; }, true],
    ["sea の茨城県だけが範囲の外", (file) => { file.sea.features.find((item) => item.properties.code === "300").geometry = { type: "Polygon", coordinates: [[[141, 36], [156, 36], [156, 37], [141, 36]]] }; }, false]]) {
    const directory = mkdtempSync(join(work, "sea-")), file = JSON.parse(readFileSync(join(SHAPES, "tsunamiArea.overview.v1.json"), "utf8"));
    for (const shape of ["pref.overview", "forecastLocalE.overview", "forecastLocalE.anchors"]) cpSync(join(SHAPES, `${shape}.v1.json`), join(directory, `${shape}.v1.json`));
    change(file);
    writeFileSync(join(directory, "tsunamiArea.overview.v1.json"), JSON.stringify(file));
    const uncut = await serve(directory);
    servers.push(uncut);
    uncut.publishWire(withTsunami(snapshot(1, 0), tohoku), true);
    await chrome.open(`http://127.0.0.1:${uncut.port}/display`);
    await until(`${landOut} && ${drawnLines} === 23`, 15000);
    const bay = count(await seaPixels("202", "201", NEARER), "major"), state = { lines: await evaluate(drawnLines), ibaraki: await evaluate(`document.querySelector('#map-tsunami-sea > use[href="#map-tsunami-300"]')?.getAttribute("clip-path") ?? null`), rows: await evaluate(`document.querySelectorAll("#status > .row").length`) };
    check(`P4-TSL-T04 (k) ${name}: 23 予報区の線が全部在り、行は無く、陸奥湾の紫は${purple ? "在る" : "無い"}`, bay > 0 === purple && same(state, { lines: 23, ibaraki: null, rows: 0 }), JSON.stringify({ bay, state }));
  }

  // ---- 点滅を止めずに、時刻で見る。3 つのまとまり（海の側・暗い線・海岸の 2px）の見え方を、描画ごとに記録する: 1 は見える、0 は見えない、- は線が無い ----
  await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: holding });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }); // この設定でも同じに点滅する（P4-TSL-AC10 (8)）
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    window.__blinks = []; window.__marks = 0; // __marks は #map の class の替わった回数。線が無い間も、点滅の timer が残っていれば増える
    let mark = null;
    const look = () => {
      const now = document.getElementById("map")?.getAttribute("class") ?? "";
      if (now !== mark) { mark = now; window.__marks++; }
      const state = ["sea", "dark", "coast"].map((part) => { const use = document.querySelector("#map-tsunami-" + part + " > use"); return use == null ? "-" : getComputedStyle(use).visibility === "visible" ? "1" : "0"; }).join("");
      if (state !== window.__blinks.at(-1)?.state) window.__blinks.push({ at: performance.now(), state });
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  })();` });
  const stateIs = (state) => `window.__blinks.at(-1)?.state === "${state}"`;
  // 見え方が替わるまでの長さ。最後の 1 つは、まだ続いているので入れない
  const spans = async () => { const list = await evaluate("window.__blinks"); return list.slice(0, -1).map(({ state, at }, i) => [state, list[i + 1].at - at]); };
  const about = (ms, want) => Math.abs(ms - want) <= 100;
  const steady = (list) => list.length > 0 && list.every(([state, ms], i) => (state === "111" ? about(ms, 3000) : state === "000" && about(ms, 500)) && (i === 0 || state !== list[i - 1][0]));

  // (f) 線の file を待たせ、その間に解除・引き下げの値を送ってから読ませる
  for (const [name, areas] of [["全部解除", []], ["津波注意報へ引き下げ", calmed]]) {
    let give = null;
    const waiting = await relay((file) => (isLine(file) ? new Promise((done) => { give = () => done(0); }) : 0), ANY);
    waiting.publish(withTsunami(snapshot(1, 0), noto));
    await chrome.open(waiting.url);
    await until(last("draw.land && draw.sequence === 1"), 15000);
    waiting.publish(withTsunami(snapshot(2, 0), areas));
    await until("window.__draws.at(-1)?.sequence === 2");
    give();
    await sleep(5000);
    const seen = await spans(), colors = await evaluate(`[...new Set([...document.querySelectorAll("#map-tsunami-sea > use")].map((use) => use.style.stroke))]`), lines = await evaluate(drawnLines), changes = await evaluate("window.__blinks.map((item) => item.state)");
    if (areas.length === 0) check(`P4-TSL-T04 (f) 線の file を待つ間に${name}: 読めた後も、線も点滅の切り替わりも 0`, lines === 0 && same(changes, ["---"]), JSON.stringify({ lines, changes }));
    else check(`P4-TSL-T04 (f) 線の file を待つ間に${name}: 津波注意報の線だけが、点灯から始まる`, lines === 21 && same(colors, ["var(--c-tsunami-advisory)"]) && seen[0]?.[0] === "---" && steady(seen.slice(1)) && seen[1]?.[0] === "111", JSON.stringify({ lines, colors, seen }));
  }

  // (l) 能登 16:22。2 回目の点灯の途中に、区分の替わらない値を送る
  coastal.publishWire(withTsunami(snapshot(9, 0), noto), true);
  await chrome.open(`http://127.0.0.1:${coastal.port}/display`);
  await until(`${landOut} && ${stateIs("000")}`, 15000);
  await until(stateIs("111"));
  await sleep(1500);
  const from = (await evaluate("window.__blinks")).length - 1; // この点灯から後ろを数える
  coastal.publishWire(withTsunami(snapshot(10, 1), noto), true);
  await sleep(9000);
  const beat = (await spans()).slice(from);
  check("P4-TSL-T04 (l) 「動きを減らす」の設定でも、点灯 3 秒と消灯 0.5 秒（±0.1 秒）を 3 つのまとまりが同じ描画で繰り返し、区分の替わらない値では切り替わりの時刻が動かない",
    steady(beat) && beat.length >= 4 && beat[0][0] === "111" && await evaluate("window.__draws.at(-1)?.sequence === 10"), JSON.stringify(beat));
  coastal.publishWire(withTsunami(snapshot(11, 0), []), true);
  await until(stateIs("---"));
  const ended = await evaluate("[window.__blinks.length, window.__marks]");
  await sleep(4000);
  check("P4-TSL-T04 (l) 全部の解除の後は、切り替わりが無い", same(await evaluate("[window.__blinks.length, window.__marks]"), ended) && await evaluate(stateIs("---")), JSON.stringify([ended, await evaluate("[window.__blinks.length, window.__marks]")]));
  // 点いて 1 秒の所で陸の file を読ませる。残りの 2 秒の内に描けばよいので、応答の速さで揺れない
  let raise = null;
  const rising = await relay((file) => (isPref(file) ? new Promise((done) => { raise = () => done(0); }) : 0), ANY);
  rising.publish(withTsunami(snapshot(1, 0), noto));
  await chrome.open(rising.url);
  const reached = [await until(`${rowsAre(LAND_ROW)} && ${stateIs("0-0")}`, 15000), await until(stateIs("1-1"))];
  await sleep(1000);
  raise();
  reached.push(await until(landOut), await until(stateIs("000")), await until(stateIs("111")));
  const joined = (await spans()).slice(-3), [bare, whole3, dim] = joined;
  check("P4-TSL-T04 (l) 点いている間に陸の file が読めても、切り替わりの時刻は動かない（合わせて 3 秒点いて、0.5 秒消える）", reached.every(Boolean) && same(joined.map(([state]) => state), ["1-1", "111", "000"]) && about(bare[1] + whole3[1], 3000) && about(dim[1], 500), JSON.stringify({ reached, joined }));

  // P4-TSL-T06: 設定で点滅を止めた値が、消えている間に届くと、その描画で点き、点いたまま。欄の無い値に戻ると、また点滅する
  const steadied = [await until(stateIs("000"))];
  rising.publish({ ...withTsunami(snapshot(2, 0), noto), host: { failure: null, lostFrameAt: null, faults: [], tsunamiBlink: false } });
  steadied.push(await until(stateIs("111"), 400));
  const still = await evaluate("[window.__blinks.length, window.__marks]");
  await sleep(4000);
  const unmoved = await evaluate("[window.__blinks.length, window.__marks]");
  rising.publish(withTsunami(snapshot(3, 0), noto));
  steadied.push(await until(stateIs("000"), 4000));
  const resumed = await evaluate("window.__arms.at(-1) - window.__arms.at(-2)"); // 戻った時は点灯から始まる: 消えた時の timer と、その 1 つ前の timer の間が 3 秒
  check("P4-TSL-T06 設定で点滅を止めると、点いたままになり、戻すとまた点滅する", steadied.every(Boolean) && same(unmoved, still) && about(resumed, 3000), JSON.stringify({ steadied, still, unmoved, resumed }));

  // 消灯で止めて、消えている間に陸の file を読ませる
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__hold = "off";` });
  await chrome.open(rising.url);
  const parked = [await until(`${rowsAre(LAND_ROW)} && ${stateIs("0-0")}`, 15000)], offAt = await evaluate("window.__blinks.length");
  parked.push(await until("performance.now() - window.__arms.at(-1) > 100 && performance.now() - window.__arms.at(-1) < 300"));
  raise();
  parked.push(await until(landOut));
  await sleep(1200);
  const gaps = await evaluate("window.__arms.slice(1).map((at, i) => at - window.__arms[i])"); // 陸を描いた時に timer を掛け直すと、500 ミリ秒より短い間が 1 つできる
  const placed = (await evaluate("window.__blinks.map((item) => item.state)")).slice(offAt - 1);
  check("P4-TSL-T04 (l) 消えている間に陸の file が読めても、3 つのまとまりがそろって消えたままで、切り替わりの時刻は動かない", parked.every(Boolean) && same(placed, ["0-0", "000"]) && gaps.every((gap) => gap >= 490), JSON.stringify({ parked, placed, gaps }));

  // (m) 消灯で止めて見る。時計とカードを除いた画面を、同じ値から津波を除いた画面と比べる
  const shoot = async () => { await nextPaint(); return (await send("Page.captureScreenshot", { format: "png" })).data; };
  coastal.publishWire(withTsunami(eewSnapshot(12, seabed, shake), calmed), true);
  await chrome.open(`http://127.0.0.1:${coastal.port}/display`);
  await until(`${landOut} && ${stateIs("111")}`, 15000);
  await evaluate(`document.head.append(Object.assign(document.createElement("style"), { textContent: "#clock, #cards-top, #cards-middle { visibility: hidden; }" })); true`);
  const litShot = await shoot();
  await until(stateIs("000"));
  const dark = await shoot();
  coastal.publishWire(eewSnapshot(13, seabed, shake), true);
  await until("window.__draws.at(-1)?.sequence === 13");
  const plain = await shoot();
  check("P4-TSL-T04 (m) 津波注意報と予測震度 7 が重なる石川県能登: 消えている間の地図の画素が、同じ値から津波を除いた画面と全部同じ。点いている間は違う", dark === plain && litShot !== plain && await evaluate(drawnLines) === 0, JSON.stringify([litShot.length, dark.length, plain.length]));
  // 消えている間に区分の替わる値を送る。消灯に止めたまま送り、描いた 1 秒後に止めるのをやめる。前の時刻のまま続く形では、点くのが 1 秒より後になる
  const steps = [["津波注意報から 20:30 発表の区分へ", calmed, eased], ["1 つの予報区だけ、津波警報から区分の分からない番号へ", eased, eased.map(([code, cls]) => [code, code === "360" ? "unknown" : cls])]];
  for (const [i, [name, before, after]] of steps.entries()) {
    const sequence = 14 + 2 * i;
    coastal.publishWire(withTsunami(snapshot(sequence, 0), before), true);
    await chrome.open(`http://127.0.0.1:${coastal.port}/display`);
    await until(`${landOut} && ${stateIs("000")}`, 15000);
    coastal.publishWire(withTsunami(snapshot(sequence + 1, 0), after), true);
    await until(`window.__draws.at(-1)?.sequence === ${sequence + 1}`);
    await sleep(1000);
    await evaluate("window.__hold = null; true");
    await sleep(4500);
    const drawnAt = (await draws()).find((draw) => draw.sequence === sequence + 1).at, list = await evaluate("window.__blinks"), first = list.findIndex(({ at, state }) => state === "111" && at >= drawnAt - 20), next = list[first + 1];
    const stroke = await evaluate(`document.querySelector('#map-tsunami-sea > use[href="#map-tsunami-360"]')?.style.stroke ?? null`);
    check(`P4-TSL-T04 (m) 消えている間に${name}: その描画で全部が点き、次に消えるのは 3 秒の後`, first >= 0 && list[first].at - drawnAt <= 100 && next?.state === "000" && about(next.at - list[first].at, 3000) && stroke === "var(--c-tsunami-warning)", JSON.stringify({ drawnAt, list, stroke }));
  }

  // ---- P4-DSC-T06 契約境界（P4-DSC-AC02・AC03）: 届いた表示スケールで、地図・上の中央の行・「予測震度」・津波の線が一緒に替わる。frame は差し替えない ----
  const zoomed = await serve(SHAPES);
  servers.push(zoomed);
  let zoomTurn = 0;
  const HOST = { failure: null, lostFrameAt: null, faults: [] };
  const zoomTo = async (scale, base, extra = {}) => { zoomed.publishWire({ ...base(++zoomTurn), ...extra, host: { ...(extra.host ?? HOST), scale } }, true); return until(`window.__draws.at(-1)?.sequence === ${zoomTurn}`); };
  const round1 = (values) => values.map((value) => Math.round(value * 10) / 10);
  const labelled = (sequence) => eewSnapshot(sequence, report, [["161", 5]]);
  zoomed.publishWire({ ...labelled(++zoomTurn), host: { ...HOST, scale: 100 } }, true);
  await chrome.open(`http://127.0.0.1:${zoomed.port}/display`);
  await until(`${landOut} && document.querySelector(".map-name") != null`, 15000);
  const mapSpots = `({ labels: [...document.querySelectorAll(".map-label")].map((t) => [t.textContent, Number(t.getAttribute("x")), Number(t.getAttribute("y"))]),
    cross: document.querySelector("#map g[transform^='translate']").getAttribute("transform").match(/-?[0-9.]+/g).map(Number), name: ["left", "top"].map((key) => parseFloat(document.querySelector(".map-name").style[key])) })`;
  const spots100 = await evaluate(mapSpots); // 最終受信は画面の時計から取る。日付が替わる所で、行に月日が付かないように
  const lostRow = { host: { ...HOST, failure: "network", lostFrameAt: await evaluate("Date.now()") }, connection: { state: "reconnecting" } };
  await zoomTo(90, labelled);
  const spots90 = await evaluate(mapSpots);
  // 期待の値は、地図の部品（P4-MAP-T01〜T07 が見た物）に 90% の全体図と列の端を渡した物
  const want90 = await evaluate(`(async () => { const map = await import("/display/map.js"), load = async (name) => (await fetch("/display/map/" + name + ".v1.json")).json(), view = map.overviewView(90), [x, y] = map.project(132.4, 33.2);
    const out = map.forecastLayer({ paints: [["161", 5]], reports: [${JSON.stringify(bungo)}], cards: 1, columnEdges: { left: 522, right: 1398 } }, view, map.readShapes(await load("forecastLocalE.overview")), map.readAnchors(await load("forecastLocalE.anchors")), map.readShapes(await load("pref.overview")));
    return { labels: out.map.flatMap((item) => (item.label == null ? [] : [[item.label.text, item.label.x, item.label.y]])), cross: [view.scale * x + view.tx, view.scale * y + view.ty], name: [out.marks[0].label.x, out.marks[0].label.y] }; })()`);
  const flat = ({ labels, cross, name }) => [labels.map(([text]) => text), round1([...labels.flatMap(([, x, y]) => [x, y]), ...cross, ...name])];
  check("P4-DSC-T06 100 → 90 で、161 の「5弱」が出て、字・× 印・名札が 90% の全体図の場所になる", spots100.labels.length === 0 && same(flat(spots90)[0], ["5弱"]) && same(flat(spots90), flat(want90)), JSON.stringify({ spots100, spots90, want90 }));

  const rowBox = `(() => { const r = document.querySelector("#status .row").getBoundingClientRect(); return [r.left, r.top, r.height, r.left + r.width / 2]; })()`;
  await zoomTo(80, (sequence) => withTsunami(snapshot(sequence, 0), noto), lostRow);
  const besides = [await until(`${drawnLines} === 21`), round1(await evaluate(rowBox)).slice(0, 3)];
  await zoomTo(80, labelled, lostRow);
  const centred = [round1(await evaluate(rowBox)).slice(1), await evaluate(`document.getElementById("map-title").getBoundingClientRect().top`)];
  check("P4-DSC-T06 80% の「切断中」の行は、津波の線が在る間は左の端 480、無くなると中央 960 に戻り、「予測震度」の上端は 86.4", same(besides, [true, [480, 32, 38.4]]) && same(centred[0], [32, 38.4, 960]) && Math.abs(centred[1] - 86.4) < 0.05, JSON.stringify({ besides, centred }));

  // 線が消えている間（消灯に止める）に、予報区と区分は同じまま、表示スケールだけを替える
  await zoomTo(100, (sequence) => withTsunami(snapshot(sequence, 0), noto));
  await evaluate(`window.__hold = "off"; true`);
  const dimmed = await until(stateIs("000"), 8000), armsFrom = await evaluate("window.__arms.length");
  await until("performance.now() - window.__arms.at(-1) > 100 && performance.now() - window.__arms.at(-1) < 300");
  const shapesNow = `({ line: document.getElementById("map-tsunami-360").getAttribute("d"), cut: document.querySelector("#map-tsunami-cut-360 path").getAttribute("d") })`;
  const shapesAt = (scale) => evaluate(`(async () => { const map = await import("/display/map.js"), file = map.readLines(await (await fetch("/display/map/tsunamiArea.overview.v1.json")).json()), view = map.overviewView(${scale});
    return { line: map.linePaths(file, view).get("360"), cut: map.shapePaths(file.sea, view).find((item) => item.code === "360").d }; })()`);
  const line100 = await evaluate(shapesNow);
  await zoomTo(80, (sequence) => withTsunami(snapshot(sequence, 0), noto));
  const line80 = await evaluate(shapesNow);
  await sleep(1200);
  const armGaps = await evaluate(`window.__arms.slice(${armsFrom - 1}).map((at, i, list) => (i === 0 ? 500 : at - list[i - 1]))`);
  check("P4-DSC-T06 消えている間に 100 → 80 と替えると、線と切り抜きの形が 80% の全体図の座標に替わり、消えたままで、点け直す時刻は替わらない",
    dimmed && same(line100, await shapesAt(100)) && same(line80, await shapesAt(80)) && line80.line !== line100.line && await evaluate(stateIs("000")) && armGaps.length > 2 && armGaps.every((gap) => gap >= 490), JSON.stringify({ dimmed, armGaps, lengths: [line100.line.length, line80.line.length] }));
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
