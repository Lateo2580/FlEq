// P4-DISPLAY-SHELL-001（S0）DOM の入口。ここだけが DOM・EventSource・performance・timer を触る（P4-DS-AC01 (1)）。
// 描くのは screenFrame が返した値だけで、行の字と矩形を DOM の側で作らない（P4-DS-AC08 (2)）。

import type { ShellClientState, ShellDrawCard, ShellFrame, ShellMapShapes, ShellRect, ShellRow, ShellState, ShellText } from "../../../contracts/p4-display-shell.types";
import type { ShellPart } from "../../../contracts/p4-shell-types.types";
import { acceptSnapshot, checkLink, checkMap, heartbeatCounts } from "./client.js";
import { receiveShell, screenFrame } from "./frame.js";
import { reduceShell } from "./layout.js"; import { eewLevels } from "./eew-cards.js"; import { nextPages, type PageState } from "./pages.js"; // P4-SCENE-001（行を足さない書き方）
import { COLORS, LAYOUT, REGION_LINE, TOKEN_CLASS } from "./tokens.js"; import type { AreaAnchorTable, AreaShapeLayer } from "../../../contracts/p4-gis-assets.types"; import type { MapDisplayScale, MapView } from "../../../contracts/p4-map.types"; import { overviewView, project, readAnchors, readPref, readShapes, shapePaths } from "./map.js"; // P4-MAP-001: 地図の層（行を足さない書き方）
import { clockText } from "./time.js";
// ---- 破棄の表（R52）: 購読は全部ここに登録して張り、まとめて外す ----
const live = new Set<() => void>();
function track(release: () => void): () => void {
  live.add(release);
  return () => { live.delete(release); };
}
// 返す関数は、ページを離れる前に外すとき（接続の張り直し）に使う
function listen(target: EventTarget, type: string, handler: (event: Event) => void): () => void {
  target.addEventListener(type, handler);
  const remove = () => target.removeEventListener(type, handler);
  const drop = track(remove);
  return () => { drop(); remove(); };
}
function teardown(): void {
  for (const release of [...live]) { live.delete(release); release(); }
}

function requireElement(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (node == null) throw new Error(`missing element #${id}`);
  return node;
}
const screenEl = requireElement("screen");
const topEl = requireElement("cards-top");
const middleEl = requireElement("cards-middle");
const clockEl = requireElement("clock");
const clockDate = requireElement("clock-date");
const clockTime = requireElement("clock-time");
const clockSec = requireElement("clock-sec");
// 起動の時に 1 回だけ、tokens.ts の値を CSS の変数へ入れる（P4-DS-AC01 (5)）
function cssVariables(): void {
  const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  const put = (name: string, value: string) => document.documentElement.style.setProperty(name, value);
  const walk = (prefix: string, value: unknown): void => {
    if (typeof value === "number") put(`--${prefix}`, prefix === "dim" ? String(value) : `${value}px`);
    else if (typeof value === "object" && value !== null && !Array.isArray(value))
      for (const [key, inner] of Object.entries(value)) walk(prefix === "" ? kebab(key) : `${prefix}-${kebab(key)}`, inner);
  };
  walk("", LAYOUT);
  for (const [name, color] of Object.entries(COLORS)) put(`--c-${name}`, color);
}

// 画面の大きさを読むのは、起動の時と resize の handler だけ（P4-DS-AC11 (3)）
let scale = 1;
function readViewport(): void {
  scale = Math.min(window.innerWidth / LAYOUT.screen.w, window.innerHeight / LAYOUT.screen.h);
  screenEl.style.transform = `scale(${scale})`;
}

// ---- 状態 ----
let client: ShellClientState = { snapshot: null, unsupported: false, changed: [], detail: null };
let shell: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
// ページの番号と秒（P4-SCENE-001）。替えるのは 1 秒ごとの処理（turnPages）だけで、描く処理と受信の処理は読むだけ（P4-SCN-AC02 (4)）
// shell とは別に持つ。shell は替わると描く前の押下を捨てる印を兼ねるので、番号を入れると 12 秒ごとに押下が効かなくなる（P4-SCN-D-STATE）
let pages: PageState = { left: null, right: null, eew: null };
const shownPages = () => ({ page: { left: pages.left?.page ?? 0, right: pages.right?.page ?? 0 }, innerPage: pages.eew == null ? {} : { [pages.eew.id]: pages.eew.page } });
let frame: ShellFrame | null = null, frameLevels: ReturnType<typeof eewLevels> = new Map(); // frameLevels は frame を描いた値の段。受けただけの値の段を使うと、段が下がって上がる間に 1 秒の処理が重なり、1 ページ目へ戻らない（P4-SCN-AC03 (1)）
// 接続（P4-SCREEN-RECONNECT-001）。時刻はブラウザの単調な時計で、heardAt の 0 はページを開いた時（P4-SR-AC01 (3)）
let link: Readonly<{ source: EventSource; end: () => void }> | null = null;
let heardAt = 0, linkedAt = 0, silent = false;
// E04 の印は版ごとに 2 つ増えるので、直近 MARK_KEEP 版だけ残す（72 時間の稼働で印が増え続けるのを防ぐ）
const MARK_KEEP = 64;
// 版の名前は streamId と sequence の両方で作る（host の起動し直しで streamId が替わり、sequence は 1 から振り直されるため。掃除が新しい stream の印を消さない）
const received: string[] = [];
const painted: string[] = [];
const markName = (kind: "received" | "painted", version: string) => `fleq:s0:${kind}:${version}`;

// ---- 描画 ----
type Drawn = { node: HTMLElement; key: string };
let clipKey = "";
const drawn = new Map<string, Drawn>();
const loggedDiagnostics = new Set<string>();
let statusEl: HTMLElement | null = null;

// 描画の鍵（P4-ST-AC03 (3)）。字と token は「長さ:字」、null は長さを持たない「-」で並べ、区切りの字を含む字どうしでも鍵が重ならない
const keyOf = (value: string | null): string => (value == null ? "-" : `${value.length}:${value}`);
function partKey(part: ShellPart): string {
  switch (part.kind) {
    case "text": return `t${keyOf(part.token)}${keyOf(part.text)}`;
    case "group": return `g${keyOf(part.token)}${part.texts.length}:${part.texts.map((text) => keyOf(text.token) + keyOf(text.text)).join("")}`;
  }
}
const rowsKey = (rows: readonly ShellRow[]): string => rows.map((row) => `${row.height}|${keyOf(row.token)}${row.texts.map(partKey).join("")}`).join("");
const px = (value: number): string => `${value}px`;
// class は tokens.ts の固定表の値だけ。表に無い token には付けない（P4-DS-AC09 (1)）
const tokenClass = (token: string | null): string | null => (token != null && Object.hasOwn(TOKEN_CLASS, token) ? TOKEN_CLASS[token] : null);

function textNode(text: ShellText): HTMLElement {
  const span = document.createElement("span");
  span.textContent = text.text;
  const name = tokenClass(text.token);
  if (name != null) span.className = name;
  return span;
}

function partNode(part: ShellPart): HTMLElement {
  switch (part.kind) {
    case "text": return textNode(part);
    case "group": {
      const span = document.createElement("span");
      const name = tokenClass(part.token);
      if (name != null) span.className = name;
      span.append(...part.texts.map(textNode));
      return span;
    }
  }
}

function rowNode(row: ShellRow): HTMLElement {
  const node = document.createElement("div");
  const name = tokenClass(row.token);
  node.className = name != null ? `row ${name}` : "row";
  node.style.height = px(row.height);
  node.append(...row.texts.map(partNode));
  return node;
}

function markNode(card: ShellDrawCard): HTMLElement | null {
  const mark = card.mark;
  if (mark == null) return null;
  const node = document.createElement("div");
  node.className = `mark ${mark.at}`;
  const label = document.createElement("span");
  label.textContent = mark.text;
  node.append(label);
  if (mark.dots) for (let i = 0; i < mark.pages; i++) {
    const dot = document.createElement("span");
    dot.className = i === mark.page ? "dot on" : "dot";
    node.append(dot);
  }
  return node;
}

// 中間の層は cover（最上層のカードの矩形）の中を描かない（AC06 (9)）。layout は読まず、frame の矩形から切り抜きの字を作る
function clipMiddle(cover: readonly ShellRect[]): void {
  const hole = (r: ShellRect) => `M${r.x} ${r.y}h${r.w}v${r.h}h${-r.w}Z`;
  const key = cover.length === 0 ? "none" : `path(evenodd, "M0 0H${LAYOUT.screen.w}V${LAYOUT.screen.h}H0Z ${cover.map(hole).join(" ")}")`;
  if (key === clipKey) return;
  clipKey = key;
  middleEl.style.clipPath = key === "none" ? "none" : key;
}

function drawCards(cards: readonly ShellDrawCard[]): void {
  const topCount = cards.filter((card) => card.layer === "top").length;
  let topIndex = 0, middleIndex = 0;
  const seen = new Set<string>();
  for (const card of cards) {
    seen.add(card.id);
    let entry = drawn.get(card.id);
    if (entry == null) {
      const node = document.createElement("div");
      entry = { node, key: "" };
      drawn.set(card.id, entry);
    }
    // 最上層と中間の層は別の container。層が替わったカードは移す
    const container = card.layer === "top" ? topEl : middleEl;
    if (entry.node.parentElement !== container) container.append(entry.node);
    const key = `${rowsKey(card.rows)}\u0004${card.mark == null ? "" : `${card.mark.text}|${card.mark.dots}|${card.mark.at}`}`;
    if (key !== entry.key) {
      entry.key = key;
      const children: HTMLElement[] = card.rows.map(rowNode);
      const mark = markNode(card);
      if (mark != null) { if (card.mark?.at === "head") children[0]?.firstElementChild?.after(mark); else children.push(mark); } // 左の列は見出しの字と件数の間（P4-QCD-AC01 (4)）
      entry.node.replaceChildren(...children);
    }
    const cardClass = tokenClass(card.token);
    entry.node.className = `${card.dimmed ? "card dim" : "card"}${cardClass != null ? ` ${cardClass}` : ""}`;
    entry.node.style.left = px(card.rect.x);
    entry.node.style.top = px(card.rect.y);
    entry.node.style.width = px(card.rect.w);
    entry.node.style.height = px(card.rect.h);
    entry.node.style.zIndex = String(card.layer === "top" ? topCount - topIndex++ : 1 + middleIndex++);
  }
  for (const [id, entry] of drawn) if (!seen.has(id)) { entry.node.remove(); drawn.delete(id); }
}

function drawStatus(status: readonly ShellRow[]): void {
  if (status.length === 0) { statusEl?.remove(); statusEl = null; return; }
  statusEl ??= Object.assign(document.createElement("div"), { id: "status" });
  statusEl.replaceChildren(...status.map(rowNode));
  screenEl.append(statusEl);
}

function render(): void {
  const now = Date.now();
  const next = screenFrame({ state: client, nowMs: now, ...shownPages(), shell, silent, map: mapShapes() });
  clipMiddle(next.cover);
  drawCards(next.cards);
  const { rect } = next.clock;
  clockEl.style.left = px(rect.x); clockEl.style.top = px(rect.y); clockEl.style.width = px(rect.w); clockEl.style.height = px(rect.h);
  // 時計の字は frame の年月日・時分・秒を数字の箱へ入れるだけ
  writeClock(next.clock);
  drawStatus(next.status); drawMore(next.more);
  drawMap(next);
  for (const item of next.diagnostics) {
    // 作れなかったカードは登録と番目ごとに 1 回、地図は 1 回（P4-EMAP-AC04 (5)）。例外の字や理由を鍵に入れると、長時間の表示で増え続ける（P4-SCF-RES-01）
    const key = item.reason === "cardSourceOverMax" ? `${item.reason}:${item.entry}:${item.returned}:${item.max}` : item.reason === "mapThrew" ? item.reason : `card:${item.entry}:${item.index}`;
    if (!loggedDiagnostics.has(key)) { loggedDiagnostics.add(key); console.warn(item.reason, item); }
  }
  frame = next; frameLevels = eewLevels(client.snapshot);
  // E04: 描いた後の最初の paint に印を置く（P4-DS-AC12）
  const version = received.pop();
  // 描く前に合流して消えた版の received は消す
  for (const skipped of received.splice(0)) performance.clearMarks(markName("received", skipped));
  if (version != null) {
    painted.push(version);
    const old = painted.length > MARK_KEEP ? painted.shift() : undefined;
    if (old != null) { performance.clearMarks(markName("received", old)); performance.clearMarks(markName("painted", old)); }
    nextPaint(() => { performance.mark(markName("painted", version)); });
  }
}

let frameRelease: (() => void) | null = null;
function requestFrame(): void {
  if (frameRelease != null) return;
  const id = requestAnimationFrame(() => { const drop = frameRelease; frameRelease = null; drop?.(); render(); });
  const drop = track(() => cancelAnimationFrame(id));
  frameRelease = drop;
}
function nextPaint(task: () => void): void {
  const id = requestAnimationFrame(() => { drop(); task(); });
  const drop = track(() => cancelAnimationFrame(id));
}

// ---- 地図の層（P4-MAP-001）。形の要素は区切りの時と、その後に形の file を読めた時だけ作り（P4-MRT-AC07 (6)）、frame が替わっても塗りの token と印だけを替える（P4-MAP-RES-02） ----
const SVG_NS = "http://www.w3.org/2000/svg";
const mapEl = requireElement("map");
const mapMarksEl = requireElement("map-marks");
// 表示スケール（DS-SCALE-05）。値を届ける契約が決まるまでは 100（P4-MAP-AC02 (5)、Q-MAP-SCALE-SOURCE）
let mapScale: MapDisplayScale = 100;
let mapView: MapView | null = null, mapOrder = "";
type MapFiles = { pref: AreaShapeLayer | null; areas: AreaShapeLayer | null; anchors: AreaAnchorTable | null }; type MapLayers = { land: SVGPathElement; regions: SVGGElement; top: SVGGElement;
  outside: SVGGElement; inside: SVGGElement; labels: SVGGElement; links: SVGGElement; region: Map<string, { group: SVGGElement; path: SVGPathElement }> };
let mapLayers: MapLayers | null = null, mapLoading: AbortController | null = null, mapAskedAt = 0, mapShown = false; const mapFiles: MapFiles = { pref: null, areas: null, anchors: null }; // 動いている組・組を始めた時刻（単調な時計）・区切った印（P4-MRT-AC01 (3)）・読めた file（読めたらページを閉じるまで持つ）
let mapTitleEl: HTMLElement | null = null;
const svg = <K extends keyof SVGElementTagNameMap>(name: K, attributes: Readonly<Record<string, string | number>> = {}): SVGElementTagNameMap[K] => {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
};
// 色は COLORS にある token だけ（表に無い token は塗らない）
const mapColor = (token: string): string | null => (Object.hasOwn(COLORS, token) ? `var(--c-${token})` : null);

// 読めていない形の file を 1 組で取る（P4-MAP-RES-01、P4-MRT-AC02 (1)）。区切りの前に読めた物は、持つだけで出さない。次の組は watchMap が始める
async function loadMap(): Promise<void> {
  const controller = new AbortController();
  const drop = track(() => controller.abort());
  mapLoading = controller; mapAskedAt = performance.now();
  const load = async <K extends keyof MapFiles>(key: K, name: string, read: (value: unknown) => MapFiles[K]): Promise<void> => {
    if (mapFiles[key] != null) return;
    const response = await fetch(`/display/map/${name}.v1.json`, { signal: controller.signal }), shape = response.ok ? read(await response.json()) : (await response.body?.cancel(), null); // 失敗の本文が終わらないと、要求が次の組まで残る（P4-MRT-AC02 (2)）
    if (shape == null) throw new Error(`${name}: ${response.status}`);
    mapFiles[key] = shape;
    if (mapShown) showMap();
  };
  const results = await Promise.allSettled([load("pref", "pref.overview", readPref), load("areas", "forecastLocalE.overview", readShapes), load("anchors", "forecastLocalE.anchors", readAnchors)]); // 1 つが読めなくても、残りの結果が出そろうまでが 1 組（P4-MRT-AC02 (2)）
  const failed = results.flatMap((result) => (result.status === "rejected" ? [String(result.reason)] : []));
  if (!mapShown && !controller.signal.aborted) showMap(failed); // ページを離れた後は描かない
  drop();
  mapLoading = null;
}

// 層の順: 陸 → 塗り（段 9 でない区域）→ 県境と海岸 → 震度 7 の外側の枠 → 段 9 の塗り（外側の枠の内の半分と、段 9 どうしの境の枠を隠す）→ 段 9 の境の線と内側の枠 → 区域の字 → × 印。震度 7 の枠は県境の線に覆わせない（表 §3 の 4）。段 9 でない区域は陸の形で切り抜き、区域の境の線を海の上に出さない（P4-COLOR-AC03 (e)）
// 読めた file だけで作る。後から読めた時も全部を作り直すので、読めた順で中身が変わらない（P4-MRT-AC03 (2)）
function buildMap(): void {
  const n = LAYOUT.map.hatch;
  const pattern = svg("pattern", { id: "map-hatch", patternUnits: "userSpaceOnUse", width: n.line + n.gap, height: n.line + n.gap, patternTransform: "rotate(45)" });
  pattern.append(svg("rect", { id: "map-hatch-ground", width: n.line + n.gap, height: n.line + n.gap }), svg("rect", { id: "map-hatch-line", width: n.line, height: n.line + n.gap }));
  const land = svg("path", { id: "map-land-shape" });
  const clip = svg("clipPath", { id: "map-land-clip" });
  clip.append(svg("use", { href: "#map-land-shape" }));
  const defs = svg("defs");
  defs.append(pattern, clip);
  const fill = svg("use", { id: "map-land", href: "#map-land-shape" });
  const regions = svg("g", { id: "map-regions", ...landClip() }), outside = svg("g"), top = svg("g", { id: "map-regions-7" }), inside = svg("g");
  // 県境は 2px の線を陸の形で切り抜き、海岸は内側の半分（1px）だけが残る（表 §3 の 3）
  const lines = svg("use", { id: "map-lines", href: "#map-land-shape", "clip-path": "url(#map-land-clip)" });
  const labels = svg("g"), links = svg("g");
  const region = new Map<string, { group: SVGGElement; path: SVGPathElement }>();
  for (const code of new Set(mapFiles.areas?.features.map((feature) => feature.properties.code))) {
    const group = svg("g", { display: "none" }), path = svg("path", { id: `map-area-${code}` });
    group.append(path);
    regions.append(group);
    region.set(code, { group, path });
  }
  defs.append(land);
  mapEl.setAttribute("viewBox", `0 0 ${LAYOUT.screen.w} ${LAYOUT.screen.h}`);
  mapEl.replaceChildren(defs, fill, regions, lines, outside, top, inside, labels, links);
  mapLayers = { land, regions, top, outside, inside, labels, links, region };
  mapView = null; mapOrder = "";
}

// view が替わった時だけ、同じ要素の d を書き直す
function shapeMap(layers: MapLayers, view: MapView): void {
  if (mapFiles.pref != null) layers.land.setAttribute("d", shapePaths(mapFiles.pref, view).map((item) => item.d).join(""));
  if (mapFiles.areas != null) for (const { code, d } of shapePaths(mapFiles.areas, view)) layers.region.get(code)?.path.setAttribute("d", d);
  mapView = view;
}

function drawMap(next: ShellFrame): void {
  const layers = mapLayers;
  const view = overviewView(mapScale);
  if (layers != null && (mapView == null || mapView.scale !== view.scale || mapView.tx !== view.tx || mapView.ty !== view.ty)) shapeMap(layers, view);
  drawTitle(next.mapTitle, next.status);
  if (layers == null) return;
  const painted = new Map(next.map.filter((item) => item.layer === "forecastLocalE").map((item) => [item.code, item] as const));
  const outside: SVGElement[] = [], inside: SVGElement[] = [], owns: SVGElement[] = [], labels: SVGElement[] = [], edge = LAYOUT.map.int7.edge, line = LAYOUT.map.int7.line;
  for (const [code, { group }] of layers.region) {
    const item = painted.get(code), color = item == null ? null : item.hatch ? "url(#map-hatch)" : mapColor(item.token);
    group.setAttribute("display", color == null ? "none" : "inline");
    group.style.fill = color ?? ""; group.style.stroke = item == null ? "" : item.int7Edge != null ? "none" : REGION_LINE[item.token] ?? "";
    const href = `#map-area-${code}`;
    // 震度 7 の枠（表 §3 の 4）: 外側は外へ int-7-edge → ink-dark、内側は境から ink-dark → int-7-edge。段 9 の区域の境の線は g に置かず、自分の形で切り抜いた use で内側の 0.5px だけに引き（陸の形でも切り、海の上に出さない。P4-COLOR-AC03 (e)）、枠はその手前（P4-COLOR-D-INT7-LINE=C）
    if (item?.int7Edge === "outside") outside.push(svg("use", { href, class: "map-int7-line", "stroke-width": 2 * (edge + line) }), svg("use", { href, class: "map-int7-edge", "stroke-width": 2 * edge }));
    if (item?.int7Edge != null) {
      const clip = svg("clipPath", { id: `map-clip-${code}` }), own = svg("use", { href, fill: "none", "stroke-width": LAYOUT.map.region, "clip-path": `url(#map-clip-${code})` });
      clip.append(svg("use", { href })); own.style.stroke = REGION_LINE[item.token] ?? ""; owns.push(own);
      inside.push(clip, ...(item.int7Edge === "inside" ? [svg("use", { href, class: "map-int7-edge", "stroke-width": 2 * (edge + line), "clip-path": `url(#map-clip-${code})` }),
        svg("use", { href, class: "map-int7-line", "stroke-width": 2 * line, "clip-path": `url(#map-clip-${code})` })] : []));
    }
    if (item?.label != null) {
      const text = svg("text", { class: "map-label", x: item.label.x, y: item.label.y });
      text.style.fill = mapColor(item.label.token) ?? "";
      text.textContent = item.label.text;
      labels.push(text);
    }
  }
  // 塗った区域を軽い段から順に重ね、違う段の境に重い段の線を残す（P4-COLOR-AC03 (b)）。段 9 は #map-regions-7 へ。並びが替わった時だけ動かす（毎秒の描き直しで DOM を触らない）
  const ranks = Object.keys(REGION_LINE), order = [...painted.values()].sort((a, b) => ranks.indexOf(a.token) - ranks.indexOf(b.token)), key = order.map((item) => `${item.code}:${item.int7Edge ?? ""}`).join();
  if (key !== mapOrder) { mapOrder = key; for (const item of order) { const group = layers.region.get(item.code)?.group; if (group != null) (item.int7Edge != null ? layers.top : layers.regions).append(group); } }
  layers.outside.replaceChildren(...outside);
  if (owns.length > 0) { const ashore = svg("g", landClip()); ashore.append(...owns); inside.unshift(ashore); } layers.inside.replaceChildren(...inside); // 陸で切るまとまりは全部の区域で 1 つ。区域ごとに作ると、描く時間が震度 7 の区域の数だけ延びる（P4-EMAP-D-CLIP）
  layers.labels.replaceChildren(...labels);
  drawMarks(layers, next.marks, view);
}

// × 印・つなぐ線（SVG）と名札（HTML）。名札の位置は frame の値のまま（表 §3 の 6）
function drawMarks(layers: MapLayers, marks: ShellFrame["marks"], view: MapView): void {
  // 腕の端は丸めた線の端（半径 ring/2）が箱 56px の辺に届く所。DS の .fx-epicenter と図の道具の × 印（腕 ±16・線の端 round）に合わせる
  const m = LAYOUT.map.mark, arm = (m.box - m.ring) / 2;
  const cross = `M${-arm} ${-arm}L${arm} ${arm}M${arm} ${-arm}L${-arm} ${arm}`;
  const shapes: SVGElement[] = [], names: HTMLElement[] = [];
  for (const mark of marks) {
    const [ex, ey] = project(mark.lon, mark.lat);
    const x = view.scale * ex + view.tx, y = view.scale * ey + view.ty;
    if (mark.label != null) shapes.push(svg("line", { class: "map-link", x1: x, y1: y, x2: mark.label.x, y2: mark.label.y }));
    const g = svg("g", { transform: `translate(${x} ${y})`, fill: "none", "stroke-linecap": "round" });
    // 縁は内から ink-dark・ink、芯は token（表 §3 の 5）
    for (const [token, width] of [["ink", m.ring], ["ink-dark", m.halo], [mark.token, m.core]] as const) {
      const path = svg("path", { d: cross, "stroke-width": width });
      path.style.stroke = mapColor(token) ?? "";
      g.append(path);
    }
    shapes.push(g);
    if (mark.label == null) continue;
    const name = document.createElement("div");
    name.className = `map-name${mark.letter != null ? " eq" : ""}${mark.label.training ? " training" : ""}`;
    name.style.left = px(mark.label.x);
    name.style.top = px(mark.label.y);
    if (mark.letter != null) {
      const color = mapColor(`eq-${mark.letter.toLowerCase()}`) ?? "";
      if (!mark.label.training) name.style.borderColor = color;
      const chip = Object.assign(document.createElement("span"), { className: "map-eq", textContent: mark.letter });
      chip.style.background = color;
      name.append(chip);
    }
    if (mark.label.training) name.append(Object.assign(document.createElement("span"), { className: "map-training", textContent: "訓練" }));
    name.append(Object.assign(document.createElement("span"), { textContent: mark.label.text }));
    names.push(name);
  }
  layers.links.replaceChildren(...shapes);
  mapMarksEl.replaceChildren(...names, ...(mapTitleEl == null ? [] : [mapTitleEl]));
}

// 札「予測震度」（表 §3 の 7）: 上の中央。状態の行が出ている間は、一番下の行の下端＋16px（P4-SN-AC04 (5)）
function drawTitle(title: string | null, status: readonly ShellRow[]): void {
  if (title == null) { mapTitleEl?.remove(); mapTitleEl = null; return; }
  mapTitleEl ??= Object.assign(document.createElement("div"), { id: "map-title" });
  mapTitleEl.textContent = title;
  mapTitleEl.style.top = px(status.length === 0 ? LAYOUT.status.top
    : status.reduce((bottom, row) => bottom + LAYOUT.status.gap + row.height, LAYOUT.status.top - LAYOUT.status.gap) + LAYOUT.map.title.below);
  if (mapTitleEl.parentNode !== mapMarksEl) mapMarksEl.append(mapTitleEl);
}

// ---- 時計の数字の箱（P4-DS4-D-DIGIT-DOM）: 数字 1 字ごとに .fx-d の箱、数字でない字（「/」「:」「時刻不明」）は箱の外の text node ----
const shapeOf = (text: string): string => text.replace(/[0-9]/g, "0");
// 子のうち #clock-sec を除いた子の字を連ねた字（P4-DS4-D-TIME-COMPARE）。textContent は秒の字も含むので使わない
const ownText = (el: HTMLElement): string => [...el.childNodes].filter((node) => node !== clockSec).map((node) => node.textContent ?? "").join("");

// 形（数字を 0 に置き換えた字）が今の DOM と同じなら字の違う箱の text node だけを書き、違えば子を作り直す。textContent に書くと中の箱と秒の span が消える
function writeDigits(el: HTMLElement, text: string): void {
  const parts = text.match(/[0-9]|[^0-9]+/g) ?? [];
  if (shapeOf(ownText(el)) === shapeOf(text)) {
    const nodes = [...el.childNodes].filter((node) => node !== clockSec);
    parts.forEach((part, i) => { const digit = nodes[i]?.firstChild; if (digit instanceof Text && digit.data !== part) digit.data = part; });
    return;
  }
  const made = parts.map((part): Node => {
    if (!/[0-9]/.test(part)) return document.createTextNode(part);
    const box = document.createElement("span");
    box.className = "fx-d";
    box.append(part);
    return box;
  });
  el.replaceChildren(...made, ...(clockSec.parentNode === el ? [clockSec] : []));
}

// 年月日が空なら #clock-date の子を全部外して :empty を効かせる（D-DATE-EMPTY）。「時刻不明」の間は秒の span を外す（P4-DS4-AC02 (1)）
function writeClock(clock: ReturnType<typeof clockText>): void {
  writeDigits(clockDate, clock.date);
  const withSec = clock.sec !== "";
  if (withSec !== (clockSec.parentNode === clockTime)) clockTime.replaceChildren(...(withSec ? [clockSec] : []));
  writeDigits(clockTime, clock.time);
  writeDigits(clockSec, clock.sec);
}

// 時計の tick（P4-DS4-AC03）: 秒の境目の 20ms 後に 1 本。字は毎回 Date.now() から作り、前の tick の字を覚えない。
// 年月日か時分が今の DOM と違えば 3 つを書いて全体を描き直し、同じなら字の違う箱だけを書く。時刻だけの形かは frame.ts の clockRect が選んだ幅で読む。
// 余りは 0〜999 にそろえる（JS の % は負の数で負の余りを返し、1970 年より前で秒の境目を 1 つ飛ばす）
function armClock(now: number): void {
  const id = setTimeout(() => {
    drop();
    const at = Date.now();
    armClock(at);
    checkNow();
    if (frame == null) return;
    const clock = clockText(at, frame.clock.rect.w === LAYOUT.clock.sixW);
    const changed = clock.date !== clockDate.textContent || clock.time !== ownText(clockTime);
    writeClock(clock); const turned = turnPages(frame);
    if (changed || turned) requestFrame();
  }, 1000 - (((now % 1000) + 1000) % 1000) + 20);
  const drop = track(() => clearTimeout(id));
}

function boot(): void {
  cssVariables();
  readViewport();
  listen(window, "resize", readViewport);
  // 押した点は画面の倍率で割って 1920×1080 の座標にし、いま描いている frame と一緒に reduceShell へ渡す
  listen(window, "pointerdown", (event) => {
    if (!(event instanceof PointerEvent) || frame == null) return;
    const next = reduceShell(shell, { kind: "press", frame, x: event.clientX / scale, y: event.clientY / scale });
    if (next !== shell) { shell = next; requestFrame(); }
  });
  listen(window, "pagehide", teardown);
  // 隠れた tab の時計は遅れるので、前に出た時は次の 1 秒を待たない（P4-SR-AC02 (3)）
  listen(document, "visibilitychange", () => { if (document.visibilityState === "visible") checkNow(); });
  connect();
  armClock(Date.now());
  void loadMap();
  requestFrame();
}

function heard(at: number): void {
  heardAt = at;
  if (silent) { silent = false; requestFrame(); }
}

// 短い切断の再接続はブラウザに任せ、無受信か、ブラウザが諦めて閉じた時だけ張り直す（P4-SR-AC02）
function checkNow(): void {
  const now = performance.now();
  const next = checkLink(now - heardAt, now - linkedAt, link?.source.readyState === EventSource.CLOSED);
  if (next.relink) connect();
  if (next.silent !== silent) { silent = next.silent; requestFrame(); } watchMap(now);
}

// 版違いの読み直し（P4-SR-AC04）。印は、読める値を採る前の 2 回目を止める。印を持てないブラウザでは、止められないので読み直さない
const RELOADED = "fleq:reloaded";
function reloadOnce(): void {
  try {
    if (sessionStorage.getItem(RELOADED) != null) return;
    sessionStorage.setItem(RELOADED, "1");
  } catch { return; }
  location.reload();
}
function forgetReload(): void {
  try { sessionStorage.removeItem(RELOADED); } catch { /* 印を持てないブラウザ */ }
}

function connect(): void {
  link?.end();
  linkedAt = performance.now();
  const source = new EventSource("/api/display/wire/events");
  const close = () => source.close();
  const dropClose = track(close);
  const offHeartbeat = listen(source, "heartbeat", (event) => {
    if (event instanceof MessageEvent && heartbeatCounts(event.data)) heard(performance.now());
  });
  const offSnapshot = listen(source, "snapshot", (event) => {
    const receivedAt = performance.now();
    heard(receivedAt); // 読めない値と同じ番号の再送も、届いた事には数える（P4-SR-AC01 (1)）
    if (!(event instanceof MessageEvent) || typeof event.data !== "string") return;
    const next = acceptSnapshot(client, event.data);
    if (next === client) return;
    if (next.unsupported && !client.unsupported) reloadOnce();
    const accepted = next.snapshot != null && next.snapshot !== client.snapshot ? `${next.snapshot.streamId}:${next.snapshot.sequence}` : null;
    client = next;
    if (accepted != null) { forgetReload(); performance.mark(markName("received", accepted), { startTime: receivedAt }); received.push(accepted); }
    // 描画の止まる間（隠れた tab）も印を溜めない
    const dropped = received.length > MARK_KEEP ? received.shift() : undefined;
    if (dropped != null) performance.clearMarks(markName("received", dropped));
    // snapshot を採るたびに sync を当てる（合流しない。D3）。client が変わった受信は shell を新しい object にし、次に描くまで押下を止める（P4-EFR-AC02、DS-LAYER-23）
    shell = { ...receiveShell({ state: client, nowMs: Date.now(), ...shownPages(), shell, silent, map: mapShapes() }) };
    requestFrame();
  });
  link = { source, end: () => { dropClose(); close(); offHeartbeat(); offSnapshot(); } };
}

// 時計の上の件数の箱（P4-EEW2-AC08 (2)）。出さない間は外す
let moreEl: HTMLElement | null = null;
function drawMore(more: ShellFrame["more"]): void {
  if (more == null) { moreEl?.remove(); moreEl = null; return; }
  moreEl ??= Object.assign(document.createElement("div"), { className: "fx-clock-more" });
  moreEl.textContent = more.text;
  moreEl.style.left = px(more.rect.x); moreEl.style.top = px(more.rect.y); moreEl.style.width = px(more.rect.w); moreEl.style.height = px(more.rect.h);
  screenEl.append(moreEl);
}

// 陸を描く形と同じ組を frame へ渡す（P4-EMAP-AC05 (3)）。区切りの前なら null（P4-MRT-AC01 (4)）
function mapShapes(): ShellMapShapes | null {
  return mapShown ? { scale: mapScale, ...mapFiles } : null;
}

// 陸で切り抜く属性。陸の形が無い間に付けると、塗りが全部切り落とされる（P4-MRT-D-CLIP）
function landClip(): Readonly<Record<string, string>> {
  return mapFiles.pref == null ? {} : { "clip-path": "url(#map-land-clip)" };
}

const unreadMap = (): string[] => Object.entries(mapFiles).flatMap(([key, shape]) => (shape == null ? [key] : []));

// 区切りの時と、その後に file が読めた時に、読めた分の要素を作って描き直す（P4-MRT-AC01 (3)・AC03 (1)）。記録するのは、区切りで読めていない file が在る時の 1 回だけ
function showMap(reason?: unknown): void {
  const unread = unreadMap();
  if (!mapShown && unread.length > 0) console.warn("mapShapesUnavailable", unread, reason);
  mapShown = true;
  if (unread.length < 3) buildMap();
  requestFrame();
}

// 毎秒の確かめで、動いている組の遅れと打ち切り、次の組の始めを見る（P4-MRT-AC02）
function watchMap(now: number): void {
  const next = checkMap(now - mapAskedAt, unreadMap().length === 0 ? "ready" : mapLoading != null ? "loading" : "failed");
  if (next.failed && !mapShown) showMap("slow");
  if (next.abort) mapLoading?.abort();
  if (next.ask) void loadMap();
}

// 1 秒ごとの処理 1 回分だけページを進め、出すページが替わったかを返す（P4-SCN-AC01 (5)）。
// 比べる前の側は、画面に出ている番号。描く側が越えた番号を先に丸めているので、覚えた番号と比べると、見た目の替わらない描き直しが増える
// 左の列に、ページごとに高さの違うカードを入れる契約は、送った後に receiveShell と同じ「覆いで戻す判定」を当てる（今の左の列は地震 24時間の 1 枚で、どのページも同じ高さなので、覆いは送りで替わらない。P4-SCN-D-SHELL）
function turnPages(shown: ShellFrame): boolean {
  const last = pages, counts = { ...shown.pageCount, eew: last.eew == null ? 1 : shown.innerPageCount[last.eew.id] ?? 1 };
  pages = nextPages(last, shown, frameLevels);
  return (["left", "right", "eew"] as const).some((key) => Math.min(last[key]?.page ?? 0, counts[key] - 1) !== (pages[key]?.page ?? 0));
}

boot();
