// P4-DISPLAY-SHELL-001（S0）DOM の入口。ここだけが DOM・EventSource・performance・timer を触る（P4-DS-AC01 (1)）。
// 描くのは screenFrame が返した値だけで、行の字と矩形を DOM の側で作らない（P4-DS-AC08 (2)）。

import type { ShellClientState, ShellColumn, ShellDrawCard, ShellFrame, ShellMapShapes, ShellRect, ShellRow, ShellState, ShellText } from "../../../contracts/p4-display-shell.types";
import type { ShellPart } from "../../../contracts/p4-shell-types.types";
import { acceptSnapshot, checkLink, checkMap, heartbeatCounts } from "./client.js";
import { arrangeFrame, receiveShell, screenFrame, tsunamiAreas } from "./frame.js";
import { layerSize, reduceShell, titleTop } from "./layout.js"; import { eewLevels } from "./eew-cards.js"; import { stationReports, tsunamiLevels } from "./tsunami-cards.js"; import { answerStations, askStations, followStations, NO_STATIONS, type StationAsk, type StationState } from "./stations.js"; import { arrivePages, firstTsunami, jumps, nextPages, onStations, pressPages, returned, settlePages, stationsMoved, unseen, unseenWarnings, type PagePress, type PageState } from "./pages.js"; import { arrivals, riverArrivals, rainArrivals, tsunamiArrivals, volcanoArrivals, warningArrivals, type SeenQuakes, type SeenRivers, type SeenTsunami, type SeenVolcanoes, type SeenWarnings } from "./arrivals.js"; // P4-SCENE-001（行を足さない書き方）
import { COLORS, LAYOUT, REGION_LINE, TOKEN_CLASS } from "./tokens.js"; import type { AreaAnchorTable, AreaShapeLayer, TsunamiLineLayer } from "../../../contracts/p4-gis-assets.types"; import type { MapView } from "../../../contracts/p4-map.types"; import { linePaths, overviewView, project, readAnchors, readLines, readPref, readShapes, shapePaths } from "./map.js"; // P4-MAP-001: 地図の層（行を足さない書き方）
import { clockText } from "./time.js"; import { canSet, GEAR, IDLE_TICKS, MAP_SOURCES, SETTING_WORDS, SETTINGS } from "./settings-panel.js"; import { addsWarning } from "./warning-cards.js"; import { recentVolcanoes } from "./volcano-cards.js";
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
    if (typeof value === "number") put(`--${prefix}`, prefix === "dim" || prefix === "letter-spacing" ? String(value) : `${value}px`);
    else if (typeof value === "object" && value !== null && !Array.isArray(value))
      for (const [key, inner] of Object.entries(value)) walk(prefix === "" ? kebab(key) : `${prefix}-${kebab(key)}`, inner);
    else if (typeof value === "string") put(`--${prefix}`, value);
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
// ページの番号と秒（P4-SCENE-001）。替えるのは 1 秒ごとの処理（turnPages）と押下（pressPage）と、新着を描く直前（render の settlePages、P4-SC3-AC03 (1)）だけで、受信の処理は新着を足すだけ（P4-SCN-AC02 (4)）
// shell とは別に持つ。shell は替わると描く前の押下を捨てる印を兼ねるので、番号を入れると 12 秒ごとに押下が効かなくなる（P4-SCN-D-STATE）
let pages: PageState = { left: null, right: null, eew: null, tsunami: null }; let seenTsunami: SeenTsunami = null, seenWarnings: SeenWarnings | null = null, seenRivers: SeenRivers | null = null, seenRains: ReadonlySet<string> | null = null, seenVolcanoes: SeenVolcanoes | null = null; let seen: SeenQuakes | null = null; // seen は見た地震の番号（P4-SC3-AC02）
const shownPages = () => ({ page: { left: pages.left?.page ?? 0, right: pages.right?.page ?? 0 }, stopped: { left: pages.left?.stopped != null, right: pages.right?.stopped != null }, innerPage: Object.fromEntries([pages.eew, pages.tsunami].flatMap((turn) => (turn == null ? [] : [[turn.id, turn.page]]))), lit: [...(pages.news?.lit ?? []), ...(pages.tsunamiNews?.lit ?? []), ...(pages.warningNews?.lit ?? [])].map((item) => item.id) });
let day = clockText(Date.now(), false).date, volcanoDay = ""; /* 24 時間に満たない火山の組（P4-VCC-AC03 (3)） */ let frame: ShellFrame | null = null, frameLevels: ReturnType<typeof eewLevels> = new Map(); // frameLevels は frame を描いた値の段。受けただけの値の段を使うと、段が下がって上がる間に 1 秒の処理が重なり、1 ページ目へ戻らない（P4-SCN-AC03 (1)）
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
let clipKey = ""; const CLIP = layerSize(50); // 切り抜きの外枠（clipMiddle）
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

// ページの操作（P4-SC2-AC05）。押した相手はこの表で引く。id は、描き直しで要素を作り直した後に、キーで選んでいた操作を戻すため。点の id にはカードの id を入れ、別の地震のカードの点へは戻さない
const presses = new WeakMap<Element, PagePress>();
function pressNode(press: PagePress, id: string, name: string, inner: HTMLElement): HTMLButtonElement {
  const node = Object.assign(document.createElement("button"), { type: "button", className: `fx-press is-${press.kind}`, id: `press-${press.kind}-${id}` });
  node.setAttribute("aria-label", name);
  node.append(inner);
  presses.set(node, press);
  return node;
}
function dotNode(text: ShellText, page: number, card: string): HTMLElement {
  const node = pressNode({ kind: "dot", page }, `${card}-${page}`, `${page + 1} ページ目`, textNode(text));
  if (text.token === "eew-dot-on") node.setAttribute("aria-current", "page");
  return node;
}

// live は、ページの操作を押せるカードの id で、押せない間は null（P4-SC2-D-DIM）
function partNode(part: ShellPart, live: string | null): HTMLElement {
  switch (part.kind) {
    case "text": return live != null && part.token === "quake-arrived" ? pressNode({ kind: "arrived", column: "left" }, "left", "新着のページへ移る", textNode(part)) : textNode(part);
    case "group": {
      const span = document.createElement("span");
      const name = tokenClass(part.token);
      if (name != null) span.className = name;
      span.append(...part.texts.map((text, page) => (live != null && part.token === "eew-dots" ? dotNode(text, page, live) : textNode(text))));
      return span;
    }
  }
}

function rowNode(row: ShellRow, live: string | null): HTMLElement {
  const node = document.createElement("div");
  const name = tokenClass(row.token);
  node.className = name != null ? `row ${name}` : "row";
  node.style.height = px(row.height);
  node.append(...row.texts.map((part) => partNode(part, live)));
  return node;
}

function markNode(card: ShellDrawCard, live: boolean): HTMLElement | null {
  const mark = card.mark;
  if (mark == null) return null;
  const node = document.createElement("div");
  node.className = `mark ${mark.at}`;
  const label = (text: string) => textNode({ kind: "text", text, token: null });
  if (mark.stopped != null) node.append(label(mark.stopped));
  if (mark.resume != null) node.append(pressNode({ kind: "resume", column: card.column }, card.column, mark.resume, label(mark.resume)));
  // 出すのは右の列が見えている間だけなので、いつも押せる（P4-WNA-AC06 (2)）
  if (mark.arrived != null) node.append(pressNode({ kind: "arrived", column: card.column }, card.column, "新着のページへ移る", textNode({ kind: "text", text: mark.arrived, token: "quake-arrived" })));
  node.append(live ? pressNode({ kind: "next", column: card.column }, card.column, `次のページへ進めて止める、今は ${mark.text}`, label(mark.text)) : label(mark.text));
  return node;
}

// 中間の層は cover（最上層のカードの矩形）の中を描かない（AC06 (9)）。layout は読まず、frame の矩形から切り抜きの字を作る。座標は縮める前の px。外枠は層より小さいとカードの下端と右端を切るので、いちばん広い 50% の層の大きさにする（P4-DSC-AC03 (8)）
function clipMiddle(cover: readonly ShellRect[]): void {
  const hole = (r: ShellRect) => `M${r.x} ${r.y}h${r.w}v${r.h}h${-r.w}Z`;
  const key = cover.length === 0 ? "none" : `path(evenodd, "M0 0H${CLIP.w}V${CLIP.h}H0Z ${cover.map(hole).join(" ")}")`;
  if (key === clipKey) return;
  clipKey = key;
  middleEl.style.clipPath = key === "none" ? "none" : key;
}

function drawCards(cards: readonly ShellDrawCard[], open: boolean): void {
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
    const live = !card.dimmed && !open;
    const key = `${live}|${rowsKey(card.rows)}\u0004${card.mark == null ? "" : `${card.mark.text}|${card.mark.at}|${card.mark.stopped}|${card.mark.resume}|${card.mark.arrived}`}`;
    if (key !== entry.key) {
      entry.key = key;
      const children: HTMLElement[] = card.rows.map((row) => rowNode(row, live ? card.id : null));
      const mark = markNode(card, live);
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
  statusEl.replaceChildren(...status.map((row) => rowNode(row, null)));
  screenEl.append(statusEl);
}

function render(first: readonly ShellColumn[] = []): void {
  const now = Date.now();
  const next = composeFrame(now, first);
  // キーで選んでいる操作。マウスで押した物は戻さない（枠を出さない、P4-SC2-AC05 (6)）
  const chosen = document.querySelector("button:focus-visible")?.id;
  clipMiddle(next.cover);
  drawCards(next.cards, next.shell.open); drawNames(next.cards);
  const { rect } = next.clock, k = next.scale / 100; // 大きさは index.html が --k で縮める。場所はここで縮めた後の px にする（P4-DSC-AC03 (1)）
  screenEl.style.setProperty("--k", String(k));
  clockEl.style.left = px(rect.x * k); clockEl.style.top = px(rect.y * k); clockEl.style.width = px(rect.w); clockEl.style.height = px(rect.h);
  // 時計の字は frame の年月日・時分・秒を数字の箱へ入れるだけ
  writeClock(next.clock);
  drawStatus(next.status); alignStatus(next.statusLeft); drawMore(next.more, k); drawResume(next.resumeLeft, k); drawGear(next.gear, k); drawPanel();
  if (chosen != null && document.activeElement?.id !== chosen) document.getElementById(chosen)?.focus({ preventScroll: true });
  drawMap(next);
  for (const item of next.diagnostics) {
    // 作れなかったカードは登録と番目ごとに 1 回、地図は 1 回（P4-EMAP-AC04 (5)）。例外の字や理由を鍵に入れると、長時間の表示で増え続ける（P4-SCF-RES-01）
    const key = item.reason === "cardSourceOverMax" ? `${item.reason}:${item.entry}:${item.returned}:${item.max}` : item.reason === "mapThrew" ? item.reason : `card:${item.entry}:${item.index}`;
    if (!loggedDiagnostics.has(key)) { loggedDiagnostics.add(key); console.warn(item.reason, item); }
  }
  frame = next; frameLevels = new Map([...eewLevels(client.snapshot), ...tsunamiLevels(client.snapshot)]); stationsShown = onStations(pages, next, next.stationsFrom);
  // E04: 描いた後の最初の paint に印を置く（P4-DS-AC12）
  const version = received.pop();
  // 描く前に合流して消えた版の received は消す
  for (const skipped of received.splice(0)) performance.clearMarks(markName("received", skipped));
  if (version != null) {
    painted.push(version);
    const old = painted.length > MARK_KEEP ? painted.shift() : undefined;
    if (old != null) { performance.clearMarks(markName("received", old)); performance.clearMarks(markName("painted", old)); }
    const mark = () => { performance.mark(markName("painted", version)); }; nextPaint(first.length > 0 ? () => nextPaint(mark) : mark); // コマの外で描いた時は、次のコマの処理が、画面へ出るより先に走る
  }
}

let frameRelease: (() => void) | null = null;
function requestFrame(): void {
  if (frameRelease != null) return;
  const id = requestAnimationFrame(() => { const drop = frameRelease; frameRelease = null; drop?.(); render(); });
  const drop = track(() => cancelAnimationFrame(id));
  frameRelease = () => { drop(); cancelAnimationFrame(id); };
}
function nextPaint(task: () => void): void {
  const id = requestAnimationFrame(() => { drop(); task(); });
  const drop = track(() => cancelAnimationFrame(id));
}

// ---- 地図の層（P4-MAP-001）。形の要素は区切りの時と、その後に形の file を読めた時だけ作り（P4-MRT-AC07 (6)）、frame が替わっても塗りの token と印だけを替える（P4-MAP-RES-02） ----
const SVG_NS = "http://www.w3.org/2000/svg";
const mapEl = requireElement("map");
const mapMarksEl = requireElement("map-marks");
let mapView: MapView | null = null, mapOrder = "";
type MapFiles = { pref: AreaShapeLayer | null; areas: AreaShapeLayer | null; anchors: AreaAnchorTable | null }; type MapLayers = { land: SVGPathElement; regions: SVGGElement; top: SVGGElement;
  outside: SVGGElement; inside: SVGGElement; labels: SVGGElement; links: SVGGElement; region: Map<string, { group: SVGGElement; path: SVGPathElement }> };
let mapLayers: MapLayers | null = null; const mapFiles: MapFiles = { pref: null, areas: null, anchors: null }; // 読めた file（読めたらページを閉じるまで持つ）
let mapTitleEl: HTMLElement | null = null;
const svg = <K extends keyof SVGElementTagNameMap>(name: K, attributes: Readonly<Record<string, string | number>> = {}): SVGElementTagNameMap[K] => {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
};
// 色は COLORS にある token だけ（表に無い token は塗らない）
const mapColor = (token: string): string | null => (Object.hasOwn(COLORS, token) ? `var(--c-${token})` : null);

// 読めていない形の file を、組（landSet・lineSet）ごとに取る（P4-MAP-RES-01、P4-MRT-AC02 (1)）。区切りの前に読めた物は、持つだけで出さない。次の組は watchMap が始める
async function loadMap(set: MapSet): Promise<void> {
  const controller = new AbortController();
  const drop = track(() => controller.abort());
  set.loading = controller; set.askedAt = performance.now();
  const load = async ({ name, unread, take }: MapFile): Promise<void> => {
    if (!unread()) return;
    const response = await fetch(`/display/map/${name}.v1.json`, { signal: controller.signal });
    if (response.ok) take(await response.json()); else await response.body?.cancel(); // 失敗の本文が終わらないと、要求が次の組まで残る（P4-MRT-AC02 (2)）
    if (unread()) throw new Error(`${name}: ${response.status}`);
    if (set.shown) showMap(set);
  };
  const results = await Promise.allSettled(set.files.map(load)); // 1 つが読めなくても、残りの結果が出そろうまでが 1 組（P4-MRT-AC02 (2)）
  const failed = results.flatMap((result) => (result.status === "rejected" ? [String(result.reason)] : []));
  if (!set.shown && !controller.signal.aborted) showMap(set, failed); // ページを離れた後は描かない
  drop();
  set.loading = null;
}

// 層の順: 陸 → 塗り（段 9 でない区域）→ 県境と海岸 → 震度 7 の外側の枠 → 段 9 の塗り（外側の枠の内の半分と、段 9 どうしの境の枠を隠す）→ 段 9 の境の線と内側の枠 → 区域の字 → × 印。震度 7 の枠は県境の線に覆わせない（表 §3 の 4）。段 9 でない区域は陸の形で切り抜き、区域の境の線を海の上に出さない（P4-COLOR-AC03 (e)）。津波の線は placeLines が間に入れる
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
  mapView = null; mapOrder = ""; placeLines();
}

// view が替わった時だけ、同じ要素の d を書き直す
function shapeMap(layers: MapLayers, view: MapView): void {
  if (mapFiles.pref != null) layers.land.setAttribute("d", shapePaths(mapFiles.pref, view).map((item) => item.d).join(""));
  if (mapFiles.areas != null) for (const { code, d } of shapePaths(mapFiles.areas, view)) layers.region.get(code)?.path.setAttribute("d", d);
  mapView = view;
}

function drawMap(next: ShellFrame): void {
  const layers = mapLayers;
  const view = overviewView(next.scale);
  if (layers != null && !sameView(mapView, view)) shapeMap(layers, view);
  drawTitle(next.mapTitle, titleTop(next.status, next.scale)); drawLines(next.map, view);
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
      const token = `eq-${mark.letter.toLowerCase()}`;
      if (!mark.label.training) name.style.borderColor = mapColor(token) ?? "";
      name.append(textNode({ kind: "text", text: mark.letter, token })); // カードの札と同じ class（DS-MAP-17）
    }
    if (mark.label.training) name.append(Object.assign(document.createElement("span"), { className: "map-training", textContent: "訓練" }));
    name.append(Object.assign(document.createElement("span"), { textContent: mark.label.text }));
    names.push(name);
  }
  layers.links.replaceChildren(...shapes);
  mapMarksEl.replaceChildren(...names, ...(mapTitleEl == null ? [] : [mapTitleEl]));
}

// 札「予測震度」（表 §3 の 7）: 上の中央。状態の行が出ている間は、一番下の行の下端＋16px（P4-SN-AC04 (5)）
function drawTitle(title: string | null, top: number): void {
  if (title == null) { mapTitleEl?.remove(); mapTitleEl = null; return; }
  mapTitleEl ??= Object.assign(document.createElement("div"), { id: "map-title" });
  mapTitleEl.textContent = title;
  mapTitleEl.style.top = px(top);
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
    if (frame == null) return; const today = clockText(at, false).date, recent = client.snapshot == null ? "" : recentVolcanoes(client.snapshot, at); if (today !== day || recent !== volcanoDay) { day = today; volcanoDay = recent; syncShell(); requestFrame(); } // 日付が替わると津波のカードの高さが替わりうるので、受信と同じに扱う（P4-TCD-AC07 (3)）。時刻だけの形の時計は年月日が空なので、時計の字とは別に比べる
    const clock = clockText(at, frame.clock.rect.w === LAYOUT.clock.sixW);
    const changed = clock.date !== clockDate.textContent || clock.time !== ownText(clockTime);
    writeClock(clock); const last = pages; const turned = turnPages(frame);
    const back = returned(last, pages); if (back.length > 0) renderNow(back); else if (changed || turned) requestFrame();
  }, 1000 - (((now % 1000) + 1000) % 1000) + 20);
  const drop = track(() => clearTimeout(id));
}

function boot(): void {
  cssVariables();
  readViewport();
  listen(window, "resize", readViewport);
  // 押した点は、窓の倍率と、いま描いている frame の表示スケールで割って縮める前の座標にし、その frame と一緒に reduceShell へ渡す（P4-DSC-AC05 (4)）
  listen(window, "pointerdown", (event) => {
    // 右ボタンの押下で、気付かないまま列が止まらないようにする（P4-SC2-D-LEFT-ONLY）
    if (!(event instanceof PointerEvent) || frame == null || (event.pointerType === "mouse" && event.button !== 0)) return;
    // キーで選んだ操作をそのまま押すと、枠が残る。選択を外してから、ブラウザに押した物として選ばせる（P4-SC2-AC05 (6)）
    if (pressSettings(event.target, true) || pressPage(event.target, true)) return;
    const k = frame.scale / 100, next = reduceShell(shell, { kind: "press", frame, x: event.clientX / scale / k, y: event.clientY / scale / k, name: event.target instanceof Element ? event.target.closest<HTMLElement>(".fx-namebox")?.dataset.card : undefined });
    if (next !== shell) { shell = next; requestFrame(); }
  });
  // キーの押下だけ。マウスと指は pointerdown で済んでいて、その後の click は detail が 1 以上（P4-SC2-AC05 (3)(6)）
  listen(window, "click", (event) => { if (event instanceof MouseEvent && event.detail === 0 && !pressSettings(event.target)) pressPage(event.target); });
  listen(window, "pagehide", teardown);
  // 隠れた tab の時計は遅れるので、前に出た時は次の 1 秒を待たない（P4-SR-AC02 (3)）
  listen(document, "visibilitychange", () => { if (document.visibilityState !== "visible") return; checkNow(); if (blinkStop != null) blink(true); }); // 点滅は点灯から（P4-TSL-AC10 (7)）
  connect();
  armClock(Date.now());
  for (const set of [landSet, lineSet]) void loadMap(set);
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
  if (next.silent !== silent) { silent = next.silent; requestFrame(); } watchMap(now); runStations(stations);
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
    const last = client; client = next; followSettings(last); try { followReports(last); } catch { /* 津波の観測の見出しが壊れていても、同じ値の緊急地震速報と取消を描く（P4-SET-AC04 (3)） */ }
    if (accepted != null) { noteArrivals(); forgetReload(); performance.mark(markName("received", accepted), { startTime: receivedAt }); received.push(accepted); }
    // 描画の止まる間（隠れた tab）も印を溜めない
    const dropped = received.length > MARK_KEEP ? received.shift() : undefined;
    if (dropped != null) performance.clearMarks(markName("received", dropped));
    // snapshot を採るたびに sync を当てる（合流しない。D3）。client が変わった受信は shell を新しい object にし、次に描くまで押下を止める（P4-EFR-AC02、DS-LAYER-23）
    syncShell();
    requestFrame();
  });
  link = { source, end: () => { dropClose(); close(); offHeartbeat(); offSnapshot(); } };
}

// 時計の上の件数の箱（P4-EEW2-AC08 (2)）。出さない間は外す
let moreEl: HTMLElement | null = null;
function drawMore(more: ShellFrame["more"], k: number): void {
  if (more == null) { moreEl?.remove(); moreEl = null; return; }
  moreEl ??= Object.assign(document.createElement("div"), { className: "fx-clock-more" });
  moreEl.textContent = more.text;
  moreEl.style.left = px(more.rect.x * k); moreEl.style.top = px(more.rect.y * k); moreEl.style.width = px(more.rect.w); moreEl.style.height = px(more.rect.h);
  screenEl.append(moreEl);
}

// 「地震の送りを再開」（P4-SC2-AC03 (3)）。描くたびに要素を置き直すと、キーで選んだ事が外れる
let resumeEl: HTMLElement | null = null;
function drawResume(resume: ShellFrame["resumeLeft"], k: number): void {
  if (resume == null) { resumeEl?.remove(); resumeEl = null; return; }
  if (resumeEl == null) {
    resumeEl = pressNode({ kind: "resume", column: "left" }, "left", resume.text, textNode({ kind: "text", text: resume.text, token: null }));
    screenEl.append(resumeEl);
  }
  resumeEl.style.left = px(resume.x * k); resumeEl.style.top = px(resume.y * k);
}

// 陸を描く形と同じ組を frame へ渡す（P4-EMAP-AC05 (3)）。区切りの前なら null（P4-MRT-AC01 (4)）
function mapShapes(): ShellMapShapes | null {
  return landSet.shown ? { ...mapFiles } : null;
}

// 陸で切り抜く属性。陸の形が無い間に付けると、塗りが全部切り落とされる（P4-MRT-D-CLIP）
function landClip(): Readonly<Record<string, string>> {
  return mapFiles.pref == null ? {} : { "clip-path": "url(#map-land-clip)" };
}

// 一緒に区切り、一緒に取り直す形の file の組。loading は動いている要求、askedAt は組を始めた時刻（単調な時計）、shown は区切った印（P4-MRT-AC01 (3)）、wanted は次の組を始めてよいか
type MapFile = Readonly<{ key: string; name: string; unread: () => boolean; take: (value: unknown) => void }>;
type MapSet = { loading: AbortController | null; askedAt: number; shown: boolean; readonly log: string; readonly build: () => void; readonly wanted: () => boolean; readonly files: readonly MapFile[] };
const landSet: MapSet = { loading: null, askedAt: 0, shown: false, log: "mapShapesUnavailable", build: buildMap, wanted: () => true, files: [
  { key: "pref", name: "pref.overview", unread: () => mapFiles.pref == null, take: (value) => { mapFiles.pref = readPref(value); } },
  { key: "areas", name: "forecastLocalE.overview", unread: () => mapFiles.areas == null, take: (value) => { mapFiles.areas = readShapes(value); } },
  { key: "anchors", name: "forecastLocalE.anchors", unread: () => mapFiles.anchors == null, take: (value) => { mapFiles.anchors = readAnchors(value); } }] };
// 津波の線の file は別の組にする。同じ組だと、線の失敗と遅れが陸に、陸の失敗が線に及ぶ（P4-TSL-AC05 (2)）
let lineFile: TsunamiLineLayer | null = null;
const lineSet: MapSet = { loading: null, askedAt: 0, shown: false, log: "tsunamiLinesUnavailable", build: buildLines, wanted: () => tsunamiAreas(client).length > 0, files: [
  { key: "lines", name: "tsunamiArea.overview", unread: () => lineFile == null, take: (value) => { lineFile = readLines(value); } }] };
const linesRead = (): boolean | null => (lineSet.shown ? lineFile != null : null);
const unreadFiles = (set: MapSet): string[] => set.files.flatMap(({ key, unread }) => (unread() ? [key] : []));

// 区切りの時と、その後に file が読めた時に、読めた分の要素を作って描き直す（P4-MRT-AC01 (3)・AC03 (1)）。記録するのは、区切りで読めていない file が在る時の 1 回だけ
function showMap(set: MapSet, reason?: unknown): void {
  const unread = unreadFiles(set);
  if (!set.shown && unread.length > 0) console.warn(set.log, unread, reason);
  set.shown = true;
  if (unread.length < set.files.length) set.build();
  requestFrame();
}

// 毎秒の確かめで、動いている組の遅れと打ち切り、次の組の始めを見る（P4-MRT-AC02）
function watchMap(now: number): void {
  for (const set of [landSet, lineSet]) {
    const next = checkMap(now - set.askedAt, unreadFiles(set).length === 0 ? "ready" : set.loading != null ? "loading" : "failed");
    if (next.failed && !set.shown) showMap(set, "slow");
    if (next.abort) set.loading?.abort();
    if (next.ask && set.wanted()) void loadMap(set);
  }
}

// ---- 津波の線（P4-TSUNAMI-LINE-001）。形の path と切り抜きは予報区ごとに 1 つで、海の側・暗い線・海岸の 2px がそれを use で引く（P4-TSL-RES-02） ----
// 線の太さと、そのうち陸の側に置く幅。大津波警報を陸の側にも置くと、能登半島の陸の色が残らない（P4-TSL-D-SHAPE）。並びは奥から手前の順（P4-TSL-D-ORDER）
const { tsunami: LINE } = LAYOUT.map;
const LINE_WIDTHS: Readonly<Record<string, readonly [width: number, inland: number]>> = {
  "tsunami-advisory": [LINE.advisory, LINE.inland], "tsunami-warning": [LINE.warning, LINE.inland], "tsunami-major": [LINE.major, 0] };
type LineArea = Readonly<{ path: SVGPathElement; cut: SVGPathElement | null; sea: SVGUseElement; dark: SVGUseElement; coast: SVGUseElement }>;
type LineLayers = { shapedFor: MapView | null; key: string; readonly file: TsunamiLineLayer; readonly defs: SVGDefsElement; readonly sea: SVGGElement; readonly dark: SVGGElement; readonly coast: SVGGElement; readonly area: ReadonlyMap<string, LineArea> };
let lineLayers: LineLayers | null = null;
const sameView = (a: MapView | null, b: MapView): boolean => a != null && a.scale === b.scale && a.tx === b.tx && a.ty === b.ty;

function buildLines(): void {
  const file = lineFile;
  if (file == null) return;
  const cuts = new Set(file.sea.features.map((feature) => feature.properties.code)), area = new Map<string, LineArea>();
  const defs = svg("defs"), group = (id: string, attributes = {}) => svg("g", { id, class: "map-tsunami", ...attributes });
  for (const code of new Set(file.features.map((feature) => feature.properties.code))) {
    const path = svg("path", { id: `map-tsunami-${code}` }), cut = cuts.has(code) ? svg("path") : null, use = (attributes = {}) => svg("use", { href: `#map-tsunami-${code}`, ...attributes });
    defs.append(path);
    if (cut != null) { const clip = svg("clipPath", { id: `map-tsunami-cut-${code}` }); clip.append(cut); defs.append(clip); }
    area.set(code, { path, cut, sea: use(cut == null ? {} : { "clip-path": `url(#map-tsunami-cut-${code})` }), dark: use(), coast: use() }); // 切る面の無い予報区は、切らずに出す（P4-TSL-D-CUT-MISSING）
  }
  lineLayers = { shapedFor: null, key: "", file, defs, sea: group("map-tsunami-sea"), dark: group("map-tsunami-dark", { "clip-path": "url(#map-land-clip)" }), coast: group("map-tsunami-coast"), area };
}

// 海の側は陸より奥、暗い線は震度 7 の枠より奥、海岸の 2px は枠より手前（P4-TSL-D-ORDER）。陸と線のどちらが先に読めても、同じ並びになる。
// 暗い線は陸の形が在る間だけ置く。地図の要素が無い間に置くと、切り抜きの指す先が無く、海の上に出る。線が 1 本も無い間は、線の要素を地図に置かない
function placeLines(): void {
  if (lineLayers == null) return;
  const { defs, sea, dark, coast, key } = lineLayers;
  if (key === "") { for (const node of [defs, sea, dark, coast]) node.remove(); return; }
  if (mapLayers == null) { mapEl.append(defs, sea, coast); return; }
  mapEl.firstElementChild?.after(defs, sea);
  if (mapFiles.pref != null) mapLayers.outside.before(dark);
  mapLayers.labels.before(coast);
}

// 点の座標は view が替わった時だけ、出す予報区・色・太さ・前後は、線の出る予報区か区分が替わった時だけ書く（P4-TSL-AC06 (1)）
function drawLines(paints: ShellFrame["map"], view: MapView): void {
  const lines = lineLayers;
  if (lines == null) return;
  if (!sameView(lines.shapedFor, view)) {
    for (const [code, d] of linePaths(lines.file, view)) lines.area.get(code)?.path.setAttribute("d", d);
    for (const { code, d } of shapePaths(lines.file.sea, view)) lines.area.get(code)?.cut?.setAttribute("d", d);
    lines.shapedFor = view;
  }
  // 津波警報と区分の分からない番号は同じ色なので、色でなく届いた区分で比べる（P4-TSL-AC10 (4)）
  const tokens = new Map(paints.filter((item) => item.layer === "tsunamiArea" && lines.area.has(item.code)).map((item) => [item.code, item.token] as const)), steady = client.snapshot?.host?.tsunamiBlink === false; // 設定で点滅を止めた（P4-TSL-AC11）
  const key = tokens.size === 0 ? "" : `${steady} ${tsunamiAreas(client).filter(([code]) => tokens.has(code)).join(" ")}`;
  if (key === lines.key) return;
  lines.key = key;
  const ranks = Object.keys(LINE_WIDTHS), uses: Record<"sea" | "dark" | "coast", SVGUseElement[]> = { sea: [], dark: [], coast: [] };
  for (const [code, token] of [...tokens].sort(([, a], [, b]) => ranks.indexOf(a) - ranks.indexOf(b))) {
    const area = lines.area.get(code), [width, inland] = LINE_WIDTHS[token];
    if (area == null) continue;
    // 線の中央は海岸の線なので、片側に見せる幅の 2 倍を引く。海の側の線のうち陸の側の半分は、陸の下になる
    for (const [part, side] of [["sea", width - inland], ["dark", inland + LINE.dark], ["coast", inland]] as const) {
      if (side === 0) continue;
      area[part].setAttribute("stroke-width", String(2 * side));
      if (part !== "dark") area[part].style.stroke = mapColor(token) ?? "";
      uses[part].push(area[part]);
    }
  }
  for (const part of ["sea", "dark", "coast"] as const) lines[part].replaceChildren(...uses[part]);
  placeLines();
  if (key !== "" && !steady) { blink(true); return; }
  blinkStop?.(); mapEl.classList.remove("is-tsunami-off");
}

// 点滅（P4-TSL-AC10）。timer 1 つが #map の class だけを替え、消えている間の見え方は index.html が決める。3 つのまとまりを別々に替えると、消える瞬間がずれる
let blinkStop: (() => void) | null = null;
function blink(lit: boolean): void {
  blinkStop?.();
  mapEl.classList.toggle("is-tsunami-off", !lit);
  const id = setTimeout(() => blink(!lit), lit ? LINE.on : LINE.off);
  const drop = track(() => clearTimeout(id));
  blinkStop = () => { drop(); clearTimeout(id); blinkStop = null; };
}

// 1 秒ごとの処理 1 回分だけページを進め、出すページか、止めた印が替わったかを返す（P4-SCN-AC01 (5)、P4-SC2-AC06 (2)）。
// 比べる前の側は、画面に出ている番号。描く側が越えた番号を先に丸めているので、覚えた番号と比べると、見た目の替わらない描き直しが増える
// 左の列に、ページごとに高さの違うカードを入れる契約は、送った後に receiveShell と同じ「覆いで戻す判定」を当てる（今の左の列は津波と地震 24時間で、津波のカードは中のどのページも同じ高さ〔P4-TCD-AC05 (6)〕、地震のカードはどのページも同じ高さなので、覆いは送りで替わらない。P4-SCN-D-SHELL）
function turnPages(shown: ShellFrame): boolean {
  const closed = panel != null && ++panelIdle >= IDLE_TICKS; if (closed) closePanel(); const last = pages, before = shownPages().stopped, inner = (turn: PageState["eew"]) => (turn == null ? 1 : shown.innerPageCount[turn.id] ?? 1), counts = { ...shown.pageCount, eew: inner(last.eew), tsunami: inner(last.tsunami) };
  // 1 ページ目へ戻す時は、まだ描いていない値の段も見た事にする。描いた後に、同じ観測でもう 1 度戻らない（P4-TSA-AC05 (3)）
  const back = stationsBack; pages = nextPages(last, shown, back ? new Map([...frameLevels, ...tsunamiLevels(client.snapshot)]) : frameLevels, back); stationsBack = false;
  const { stopped } = shownPages();
  // 1 ページに減った列の「停止中」は、減った画面を描いた時に消えている
  return closed /* 枠の間は替えなかった右の列を、次の値を待たずに描く（P4-WNA-AC07 (2)） */ || last.warningNews?.lit.length !== pages.warningNews?.lit.length || last.news?.lit.length !== pages.news?.lit.length || last.tsunamiNews?.lit.length !== pages.tsunamiNews?.lit.length || (back && pages.tsunamiNews != null) /* 戻る前は明るくしていないので、番号が同じでも描き直す */ || (["left", "right"] as const).some((key) => shown.pageCount[key] > 1 && before[key] !== stopped[key]) || (["left", "right", "eew", "tsunami"] as const).some((key) => Math.min(last[key]?.page ?? 0, counts[key] - 1) !== Math.min(pages[key]?.page ?? 0, counts[key] - 1)); // 見えていない右の列は、越えた番号を直さない
}

// ページの操作の上の押下なら、ページだけを替えて真を返す。新しい値を受けてから描くまでの間は、何も替えない（P4-SC2-AC05 (4)(5)）
function pressPage(target: EventTarget | null, pointer = false): boolean {
  const node = target instanceof Element ? target.closest("button") : null, press = node == null ? undefined : presses.get(node);
  if (press == null) return false; if (pointer && document.activeElement instanceof HTMLElement) document.activeElement.blur(); // 描くより先。後だと、描き直しが選択を新しいボタンへ戻す
  if (!pointer && panel != null && "column" in press && press.column === "right") return true; if (frame != null && frame.shell === shell) { pages = pressPages(pages, frame, frameLevels, press); const at = jumps(press); if (at.length > 0) renderNow(at); else requestFrame(); } // 前の条件: 設定の枠の裏の右の列を、キーで見えないまま進めない（P4-SET-AC06 (1)）
  return true;
}

// 上の中央の行を寄せる・中央へ戻す（P4-DSC-AC03 (10)）。left は寄せる時の左の端
function alignStatus(left: number | null): void {
  if (statusEl == null) return;
  statusEl.className = left == null ? "" : "is-left";
  statusEl.style.left = left == null ? "" : px(left);
}

// 縦書きの名前の箱（P4-CVN-AC02 (6)）。中間の層の、どのカードよりも手前。押した点で手前に在れば、card に入れた id のカードの押下になる（P4-RNB-D-PRESS）
function drawNames(cards: readonly ShellDrawCard[]): void {
  for (const node of [...middleEl.children]) if (node.className === "fx-namebox") node.remove();
  for (const { id, nameBox } of cards) {
    if (nameBox == null) continue;
    const node = Object.assign(document.createElement("div"), { className: "fx-namebox" }), { rect } = nameBox;
    node.dataset.card = id; node.append(...nameBox.texts.map(textNode));
    Object.assign(node.style, { left: px(rect.x), top: px(rect.y), width: px(rect.w), height: px(rect.h), zIndex: String(cards.length + 1) });
    middleEl.append(node);
  }
}

// 新しい値を受けた時と、日付が替わった時（P4-TCD-AC07 (3)）
function syncShell(): void { shell = { ...receiveShell({ state: client, nowMs: Date.now(), ...shownPages(), shell, silent, map: mapShapes(), tsunamiLines: linesRead(), stations: stations.tables }) }; }

// ---- 津波の観測点の表（P4-TSUNAMI-STATIONS-001）。順と状態は stations.ts が決め、ここは要求を出して止めるだけ ----
const STATIONS_SLOW_MS = 5_000;
let stations: StationState = NO_STATIONS, stationsRequest: AbortController | null = null;
// stationsShown は最後に描いた画面が観測点のページだった印、stationsBack はその時に見出しの組が替わったか、最初の海岸の観測が出た印。番号を替えるのは次の 1 秒の処理だけ（P4-TSS-D-RETURN-WHEN）
let stationsShown = false, stationsBack = false;

// 要求が替わった時だけ、前の要求を打ち切って次を出す
function runStations(next: StationState): void {
  const { asking } = stations;
  stations = askStations(next, performance.now());
  if (stations.asking === asking) return;
  stationsRequest?.abort();
  if (stations.asking != null) void loadStations(stations.asking);
}

async function loadStations(ask: StationAsk): Promise<void> {
  const controller = new AbortController(), drop = track(() => controller.abort()), signal = AbortSignal.any([controller.signal, AbortSignal.timeout(STATIONS_SLOW_MS)]);
  stationsRequest = controller;
  let body: unknown = null;
  try {
    const { id, revision, page, streamId } = ask, query = new URLSearchParams({ streamId, unit: client.snapshot?.current.tsunami.unit ?? "", part: "stations", id, revision, page: String(page) });
    const response = await fetch(`/api/display/wire/detail?${query}`, { signal });
    if (response.ok) body = await response.json(); else await response.body?.cancel(); // 失敗の本文を終わらせる（loadMap と同じ）
  } catch { /* 通信の失敗・時間切れ・読めない本文は null のまま */ }
  drop();
  if (controller.signal.aborted) return; // 打ち切った要求と、ページを離れた後は、次も出さない
  const { tables } = stations;
  runStations(answerStations(stations, ask, body));
  if (stations.tables !== tables) { syncShell(); requestFrame(); } // カードの高さが替わりうるので、受信と同じに扱う（P4-TSS-AC03 (3)）
}

// 値を受けた時。last は受ける前の状態
function followReports(last: ShellClientState): void {
  // 前の値と今の値を、同じ読み方で比べる
  const reportsOf = ({ snapshot, unsupported }: ShellClientState) => (unsupported ? [] : stationReports(snapshot)), reports = reportsOf(client);
  stationsBack ||= stationsMoved(stationsShown, reportsOf(last), reports); runStations(followStations(stations, client.snapshot?.streamId ?? "", reports));
}

// ---- 新着（P4-SCENE-003）----
// 採った値 1 つに 1 回だけ通す（P4-SC3-AC02 (6)）
function noteArrivals(): void {
  if (client.snapshot == null) return;
  const found = arrivals(seen, client.snapshot, client.changed.includes("earthquake"), Date.now());
  seen = found.seen; pages = arrivePages(pages, found);
  const sea = tsunamiArrivals(seenTsunami, client.snapshot, client.changed.includes("tsunami"));
  seenTsunami = sea.seen; stationsBack ||= sea.coast; pages = sea.first ? firstTsunami(pages) : arrivePages(pages, sea, "tsunamiNews");
  const warned = warningArrivals(seenWarnings, client.snapshot), rained = rainArrivals(seenRains, client.snapshot);
  seenWarnings = warned.seen; seenRains = rained.seen; pages = arrivePages(pages, { fresh: [...warned.fresh, ...rained.fresh], gone: [...warned.gone, ...rained.gone] }, "warningNews"); // 大雨の組も、気象の組と同じ並びに入る（P4-HRC-AC05 (2)）
  const flooded = riverArrivals(seenRivers, client.snapshot);
  seenRivers = flooded.seen; pages = arrivePages(pages, flooded, "warningNews");
  const erupted = volcanoArrivals(seenVolcanoes, client.snapshot);
  seenVolcanoes = erupted.seen; pages = arrivePages(pages, erupted, "warningNews"); volcanoDay = recentVolcanoes(client.snapshot, Date.now());
}

// 地図の無い仮の画面で、新着のページと明るい行を決め、替わった時だけ組み直す。地図を含む画面は最後に 1 度だけ作る（P4-EMAP-AC06 (2)）。列の割りは paginateMemo が使い回す（P4-SC3-RES-02）
function composeFrame(nowMs: number, first: readonly ShellColumn[]): ShellFrame {
  const inputOf = (arrived: boolean, arrivedRight: boolean) => ({ state: client, nowMs, ...shownPages(), arrived, arrivedRight, panel: panel != null, shell, silent, map: mapShapes(), tsunamiLines: linesRead(), stations: stations.tables });
  const last = pages, waiting = frame != null && unseen(last, frame), waitingRight = frame != null && unseenWarnings(last, frame), input = inputOf(waiting, waitingRight), trial = arrangeFrame(input);
  pages = settlePages(last, frame, trial, first, stationsBack, last.tsunamiNews == null ? -1 : tsunamiLevels(client.snapshot).get("tsunami:normal"));
  const arrived = unseen(pages, trial), arrivedRight = unseenWarnings(pages, trial);
  return pages.left === last.left && pages.tsunami?.page === last.tsunami?.page && pages.news?.lit === last.news?.lit && pages.tsunamiNews?.lit === last.tsunamiNews?.lit && arrived === waiting
    && pages.right === last.right && pages.warningNews?.lit === last.warningNews?.lit && arrivedRight === waitingRight ? screenFrame(input, trial) : screenFrame(inputOf(arrived, arrivedRight));
}

// その場で描く（P4-SC3-AC06 (3)）。予約した描画は取り消す
function renderNow(first: readonly ShellColumn[]): void { frameRelease?.(); frameRelease = null; render(first); }

// ---- 設定の歯車と枠（P4-SETTINGS-REGION-001）----
const SETTINGS_PATH = "/api/display/settings", SAVE_SLOW_MS = 5_000;
// ほかのページに埋め込まれた画面では出さない（P4-SET-AC04 (3c)）
const embedded = window.parent !== window;
let panel: "top" | "source" | null = null, panelIdle = 0, panelKey = "";
let panelEl: HTMLElement | null = null, gearEl: HTMLElement | null = null;
// saving は送っている 1 件の項目で、枠を閉じても続く。note は終わった要求の字（P4-SET-AC05 (4)(5)）
let saving: string | null = null, note: Readonly<{ key: string; word: string }> | null = null;
const settingActs = new WeakMap<Element, () => void>();

function settingButton(id: string, act: () => void, ...inner: (Node | string)[]): HTMLButtonElement {
  const node = Object.assign(document.createElement("button"), { type: "button", id: `set-${id}`, className: "fx-press fx-set" });
  node.append(...inner);
  settingActs.set(node, act);
  return node;
}
function settingBox(name: string, ...inner: (Node | string)[]): HTMLElement {
  const node = Object.assign(document.createElement("div"), { className: name });
  node.append(...inner);
  return node;
}

function drawGear(gear: ShellFrame["gear"], k: number): void {
  if (gear == null || embedded) { gearEl?.remove(); gearEl = null; return; }
  if (gearEl == null) {
    const icon = svg("svg", { viewBox: "0 0 24 24" });
    icon.append(svg("circle", { cx: 12, cy: 12, r: 3.2 }), svg("path", { d: GEAR, transform: "translate(0 -.4) scale(1 .985)" }));
    gearEl = settingButton("gear", () => { if (panel == null) panel = "top"; else closePanel(); }, icon);
    gearEl.setAttribute("aria-label", "設定");
    gearEl.classList.add("fx-gear");
    screenEl.append(gearEl);
  }
  Object.assign(gearEl.style, { left: px(gear.x * k), top: px(gear.y * k), width: px(gear.w), height: px(gear.h) });
}

// 描くのを待たずに消す。描く時に閉じると、続けて届いた 2 つの値で緊急地震速報のカードが出て消えた事を見落とす（P4-SET-AC04 (3)）
function closePanel(): void {
  panelEl?.remove();
  panel = panelEl = note = null;
}

function drawPanel(): void {
  if (embedded || !canSet(client)) closePanel(); // 受けた時の処理が途中で止まっても、緊急地震速報のカードの上に枠を描かない
  if (panel == null) return;
  const { snapshot } = client, key = JSON.stringify([panel, saving, note, ...SETTINGS.map((item) => item.now(snapshot))]);
  if (panelEl == null) { panelEl = Object.assign(document.createElement("div"), { id: "settings" }); screenEl.append(panelEl); }
  else if (key === panelKey) return;
  panelKey = key;
  if (panel === "source") {
    panelEl.replaceChildren(settingBox("fx-set-head", settingBox("fx-set-name", "地図の出典"), settingButton("back", () => { panel = "top"; }, "戻る")), ...MAP_SOURCES.map((text) => settingBox("fx-set-source", text)));
    return;
  }
  panelEl.replaceChildren(settingBox("fx-set-head", settingBox("fx-set-name", "設定"), settingButton("close", closePanel, "閉じる")), ...SETTINGS.map((item) => {
    const now = item.now(snapshot), choices = item.choices.map(([value, text]) => {
      const node = settingButton(`${item.key}-${value}`, () => { if (saving == null) void saveSetting(item.key, value); }, text);
      node.setAttribute("aria-pressed", String(value === now));
      node.setAttribute("aria-disabled", String(saving != null)); // disabled にすると、キーで選んでいた事が外れる
      return node;
    });
    return settingBox("fx-set-item", settingBox("fx-set-title", item.title), settingBox(`fx-set-choices${choices.length > 2 ? " is-three" : ""}`, ...choices),
      settingBox("fx-set-word", saving === item.key ? SETTING_WORDS.saving : note?.key === item.key ? note.word : ""));
  }), settingBox("fx-set-item is-one", settingBox("fx-set-title", "地図の出典"), settingButton("source", () => { panel = "source"; }, "見る")));
}

// 歯車か枠の上の押下なら真を返し、後ろのカードへ通さない。受けてから描くまでの間は、何も替えない（P4-SET-AC04 (6)(8)）
function pressSettings(target: EventTarget | null, pointer = false): boolean {
  if (!(target instanceof Element) || target.closest("#settings, #set-gear") == null) return false;
  if (pointer && document.activeElement instanceof HTMLElement) document.activeElement.blur(); // pressPage と同じ
  if (frame == null || frame.shell !== shell) return true;
  if (shell.open) shell = reduceShell(shell, { kind: "press", frame, x: -1, y: -1 }); // 開いたカードの外の押下（同 (6)）
  const button = target.closest("button"), act = button == null ? undefined : settingActs.get(button);
  panelIdle = -1; // 押した後の最初の処理を 0 と数える（ページを止める操作と同じ）
  if (act != null && panel === "top") note = null; // 出典のページで押しても、まだ見せていない字は残す
  act?.();
  requestFrame();
  return true;
}

// 終わった要求の返事は後から来ない（5 秒で打ち切る）。打ち切っても、届いた要求の保存は FlEq の側で続く（P4-SET-AC05 (5)(5b)）
async function saveSetting(key: string, value: number | boolean): Promise<void> {
  const controller = new AbortController(), drop = track(() => controller.abort());
  let word: string | null = SETTING_WORDS.unknown;
  saving = key;
  try {
    const response = await fetch(SETTINGS_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(SAVE_SLOW_MS)]) });
    await response.text(); // 途中で切れた返事は、返事が無いのと同じに数える
    word = response.ok ? null : SETTING_WORDS.refused;
  } catch { /* 繋がらない・時間切れ・途中で切れた */ }
  drop();
  if (controller.signal.aborted) return; // ページを離れた後は描かない
  saving = null;
  if (panel == null) return; // 枠を閉じている間に終わった要求の字は、後で開いても出さない
  if (word != null) note = { key, word };
  requestFrame();
}

// 値を受けた時。last は受ける前の状態。ほかの処理の例外で閉じ損ねないよう、受けた時の処理の最初に呼ぶ
function followSettings(last: ShellClientState): void {
  if (!canSet(client) || (panel != null && addsWarning(last, client))) closePanel(); // 後ろは P4-WCD-AC11
  const item = SETTINGS.find(({ key }) => key === note?.key);
  if (note?.word === SETTING_WORDS.unknown && item?.now(last.snapshot) !== item?.now(client.snapshot)) note = null;
}

boot();
