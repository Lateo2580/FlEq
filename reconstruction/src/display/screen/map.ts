// P4-MAP-001（M0 発注 1）地図の純粋な部品。投影・全体図の view・緊急地震速報の予測の地図・表示種別×段の表を持つ。
// DOM と形の file の取得は main.ts だけが行う（P4-MAP-AC01 (1)）。値の出どころは表 p4-map-tables.md。

import type { ShellMapMark, ShellMapPaint } from "../../../contracts/p4-display-shell.types";
import type { AreaAnchorTable, AreaGeometry, AreaShapeLayer, TsunamiLineLayer } from "../../../contracts/p4-gis-assets.types";
import type { TsunamiUnkeyedRow } from "../../../contracts/p4-display-wire.types"; import type { MapDisplayScale, MapForecastInput, MapForecastLayer, MapForecastReport, MapKindRow, MapView } from "../../../contracts/p4-map.types";
import { LAYOUT } from "./tokens.js";

// ---- 投影（P4-MAP-AC02）。G0 の manifest.projection.mainProjection と同じ値（T02 が manifest と照らす）。insets は読まない（P4-MAP-D-INSETS） ----
const MAIN_PROJECTION = { type: "conicConformal", parallels: [30, 40], rotate: [-137, 0, 0], center: [0, 36], scale: 1800, translate: [500, 320] } as const;
const RAD = Math.PI / 180;
const tanHalf = (phi: number): number => Math.tan((Math.PI / 2 + phi) / 2);
const PHI0 = MAIN_PROJECTION.parallels[0] * RAD, PHI1 = MAIN_PROJECTION.parallels[1] * RAD;
const CONE = Math.log(Math.cos(PHI0) / Math.cos(PHI1)) / Math.log(tanHalf(PHI1) / tanHalf(PHI0));
const RADIUS = (Math.cos(PHI0) * Math.pow(tanHalf(PHI0), CONE)) / CONE;
// d3 の conicConformal の式を頂点にだけ当てる（図の道具も頂点だけを写した。日本の経度の範囲では経度の折り返しは起きない）
function conic(lambda: number, phi: number): readonly [number, number] {
  const r = RADIUS / Math.pow(tanHalf(phi), CONE);
  return [r * Math.sin(CONE * lambda), RADIUS - r * Math.cos(CONE * lambda)];
}
const ORIGIN = conic(MAIN_PROJECTION.center[0] * RAD, MAIN_PROJECTION.center[1] * RAD);

// 経緯度を mainProjection の viewBox の座標へ写す
function project(lon: number, lat: number): readonly [number, number] {
  const [x, y] = conic((lon + MAIN_PROJECTION.rotate[0]) * RAD, lat * RAD);
  return [MAIN_PROJECTION.translate[0] + MAIN_PROJECTION.scale * (x - ORIGIN[0]), MAIN_PROJECTION.translate[1] - MAIN_PROJECTION.scale * (y - ORIGIN[1])];
}

// pref.overview.v1.json の全部の頂点を project で写した外接 [x0, y0, x1, y1]（T02 が file から計算して照らす）。
// overviewView は表示スケールだけで決まる（AC02 (3)）ので、形を読まずにこの値を使う。
const PREF_BOUNDS = [94.22836807131637, 3.5375776346884322, 764.904262332248, 687.5114997721332] as const;

// 全体図（表 §3 の 1）: 外接を左右の列の間の箱へ縦横の比を変えずに最大に収め、中央に置く
function overviewView(scale: MapDisplayScale): MapView {
  const k = scale / 100, column = LAYOUT.screen.w - LAYOUT.right.x;
  const x0 = column * k + LAYOUT.map.pad, x1 = LAYOUT.screen.w - column * k - LAYOUT.map.pad, y0 = LAYOUT.edge, y1 = LAYOUT.screen.h - LAYOUT.edge;
  const [bx0, by0, bx1, by1] = PREF_BOUNDS, w = bx1 - bx0, h = by1 - by0;
  const s = Math.min((x1 - x0) / w, (y1 - y0) / h);
  return { scale: s, tx: x0 + (x1 - x0 - w * s) / 2 - s * bx0, ty: y0 + (y1 - y0 - h * s) / 2 - s * by0 };
}

// ---- 形の file の読み戻し（P4-MAP-AC03 (5)）。G0 の形でないか、日本の範囲の外の座標（P4-MRT-AC01 (1)）が在れば null。確かめた値を項目ごとに組み立てて返す ----
type Point = readonly [number, number];
type Polygon = readonly (readonly Point[])[];
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value != null && !Array.isArray(value);
const point = (value: unknown): Point | null =>
  Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "number" && value[0] >= 120 && value[0] <= 155 && value[1] >= 20 && value[1] <= 46 ? [value[0], value[1]] : null;
function ring(value: unknown, min = 3): Point[] | null {
  if (!Array.isArray(value) || value.length < min) return null;
  const out: Point[] = [];
  for (const item of value) { const p = point(item); if (p == null) return null; out.push(p); }
  return out;
}
function polygon(value: unknown): Polygon | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: Point[][] = [];
  for (const item of value) { const r = ring(item); if (r == null) return null; out.push(r); }
  return out;
}
// geometry の多角形の並び（Polygon は 1 つ、MultiPolygon は複数）。G0 の形の層は面だけ（manifest の geometryType）
function polygons(geometry: AreaGeometry["geometry"]): Polygon[] | null {
  if (geometry.type === "Polygon") { const p = polygon(geometry.coordinates); return p == null ? null : [p]; }
  if (geometry.type !== "MultiPolygon" || geometry.coordinates.length === 0) return null;
  const out: Polygon[] = [];
  for (const item of geometry.coordinates) { const p = polygon(item); if (p == null) return null; out.push(p); }
  return out;
}

function readShapes(value: unknown, parts: (geometry: AreaGeometry["geometry"]) => readonly unknown[] | null = polygons): AreaShapeLayer | null {
  if (!isRecord(value) || value.type !== "FeatureCollection" || !Array.isArray(value.features) || value.features.length === 0) return null;
  const features: AreaGeometry[] = [];
  for (const item of value.features) {
    if (!isRecord(item) || !isRecord(item.properties) || !isRecord(item.geometry)) return null;
    const code = item.properties.code, type = item.geometry.type, coordinates = item.geometry.coordinates;
    if (typeof item.type !== "string" || typeof code !== "string" || typeof type !== "string" || !Array.isArray(coordinates)) return null;
    const geometry = { type, coordinates };
    if (parts(geometry) == null) return null;
    features.push({ type: item.type, properties: { code }, geometry });
  }
  return { type: value.type, features };
}

function readAnchors(value: unknown): AreaAnchorTable | null {
  if (!isRecord(value) || typeof value.schemaVersion !== "number" || typeof value.layer !== "string" || !Array.isArray(value.anchors) || value.anchors.length === 0) return null;
  const anchors: AreaAnchorTable["anchors"][number][] = [];
  for (const item of value.anchors) {
    // bounds は G0 の [西, 南, 東, 北]。代表点と同じく、数でない要素や余分な要素があれば形の file ごと拒む
    if (!isRecord(item) || typeof item.code !== "string" || !Array.isArray(item.bounds) || item.bounds.length !== 4) return null;
    const anchor = point(item.anchor), low = point(item.bounds.slice(0, 2)), high = point(item.bounds.slice(2));
    if (anchor == null || low == null || high == null) return null;
    anchors.push({ code: item.code, anchor: [anchor[0], anchor[1]], bounds: [low[0], low[1], high[0], high[1]] });
  }
  return { schemaVersion: value.schemaVersion, layer: value.layer, anchors };
}

// ---- 区域ごとの写した形（コードごとに地物を合わせる）。同じ形の object からは 1 回だけ作る ----
type Area = Readonly<{ polygons: readonly Polygon[]; box: readonly [number, number, number, number]; size: number }>;
// 無いと、frame を組むたびに全部の頂点を写し直す（188 区域で数万点）
const areaCache = new WeakMap<AreaShapeLayer, ReadonlyMap<string, Area>>();
function areasOf(shape: AreaShapeLayer): ReadonlyMap<string, Area> {
  const cached = areaCache.get(shape);
  if (cached != null) return cached;
  const work = new Map<string, { polygons: Polygon[]; box: [number, number, number, number]; size: number }>();
  for (const feature of shape.features) {
    const list = polygons(feature.geometry);
    if (list == null) continue;
    const entry = work.get(feature.properties.code) ?? { polygons: [], box: [Infinity, Infinity, -Infinity, -Infinity], size: 0 };
    work.set(feature.properties.code, entry);
    for (const rings of list) {
      const projected = rings.map((r) => r.map(([lon, lat]) => project(lon, lat)));
      entry.polygons.push(projected);
      // 面積は穴を引いた多角形の面積（AC04 (2)、外接の面積ではない）
      projected.forEach((r, i) => { entry.size += (i === 0 ? 1 : -1) * Math.abs(shoelace(r)); });
      for (const [x, y] of projected[0]) {
        entry.box[0] = Math.min(entry.box[0], x); entry.box[1] = Math.min(entry.box[1], y); entry.box[2] = Math.max(entry.box[2], x); entry.box[3] = Math.max(entry.box[3], y);
      }
    }
  }
  areaCache.set(shape, work);
  return work;
}
function shoelace(r: readonly Point[]): number {
  let sum = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) sum += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return sum / 2;
}

// 区域ごとの path の d（画面の px）。main.ts が起動の時と view が替わった時だけ使う（形の要素は作り直さない、P4-MAP-RES-02）
function shapePaths(shape: AreaShapeLayer, view: MapView): readonly Readonly<{ code: string; d: string }>[] {
  const fix = (n: number) => Math.round(n * 100) / 100;
  return [...areasOf(shape)].map(([code, area]) => ({ code, d: area.polygons.map((rings) => rings.map((r) =>
    `M${r.map(([x, y]) => `${fix(view.scale * x + view.tx)} ${fix(view.scale * y + view.ty)}`).join("L")}Z`).join("")).join("") }));
}

// ---- 予測の地図（P4-MAP-AC04〜AC06） ----
type Box = Readonly<{ x0: number; y0: number; x1: number; y1: number }>;
const boxAt = (cx: number, cy: number, w: number, h: number): Box => ({ x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 });
const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const LETTERS = "ABCDEF";

// 表 §2 の 1〜12 行（段 1〜9、0、−1、−2）から塗りの token と字を引く。段 10・ほかの数は null（AC04 (1)）
function forecastRow(level: number): MapKindRow | null {
  if (!Number.isInteger(level)) return null;
  const no = level >= 1 && level <= 9 ? level : level === 0 ? 10 : level === -1 ? 11 : level === -2 ? 12 : null;
  return no == null ? null : MAP_KINDS[no - 1];
}
// 字の幅（表 §3 の 8）。「1」だけ狭く、2 字の段は 2 字の幅。glyph は字の間 0 の値なので、字の間を字の数だけ足す（P4-LS-AC05）
const glyphWidth = (text: string): number => (text === "1" ? LAYOUT.map.glyph.one : text.length === 1 ? LAYOUT.map.glyph.digit : LAYOUT.map.glyph.pair) + text.length * LAYOUT.letterSpacing * LAYOUT.map.glyph.size;
// 字の色（表 §2 の入力の例、DS-MAP-05・06）
const INK_ON = new Set(["int-3", "int-6p", "int-7"]);

// 名札の箱の幅と高さ（表 §3 の 6）。shortcut: 字の幅は 1 字 30px に字の間を足して数える（半角の字も全角の幅）。半角を含む震源名が出たら字の表で数える
function nameSize(text: string, lettered: boolean, training: boolean): readonly [number, number] {
  const n = LAYOUT.map.name, chars = [...text].length * (1 + LAYOUT.letterSpacing) * n.text;
  if (lettered) {
    // shortcut: letter の札の大きさは地震の札 fx-eq を仮に当てた（DS-OPEN-129・Pi の段で決め直す）
    const inner = n.eq.left + n.eq.chip + n.eq.gap + (training ? n.training.chip + n.training.gap : 0) + chars + n.eq.right;
    return [inner + 2 * n.eq.border, n.eq.top + n.eq.chipH + n.eq.bottom + 2 * n.eq.border];
  }
  return [training ? n.training.chip + n.training.gap + chars + n.training.right + 2 * n.border : chars + 2 * n.pad + 2 * n.border, n.line + 2 * n.border];
}

// 画面の px の箱が形の層の区域に掛かるか。外接で先に絞る
function hitsLand(box: Box, areas: ReadonlyMap<string, Area>, view: MapView): boolean {
  const b: Box = { x0: (box.x0 - view.tx) / view.scale, y0: (box.y0 - view.ty) / view.scale, x1: (box.x1 - view.tx) / view.scale, y1: (box.y1 - view.ty) / view.scale };
  for (const area of areas.values()) {
    if (area.box[0] > b.x1 || area.box[2] < b.x0 || area.box[1] > b.y1 || area.box[3] < b.y0) continue;
    for (const rings of area.polygons) if (polygonHitsBox(rings, b)) return true;
  }
  return false;
}
function polygonHitsBox(rings: Polygon, b: Box): boolean {
  let inside = false;
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [ax, ay] = r[j], [px, py] = r[i];
    if (segmentHitsBox(ax, ay, px, py, b)) return true;
    // 箱の中心が多角形の中にあるか（偶奇、穴を含む）。辺が箱に掛からず箱が丸ごと陸の中にある場合
    if ((ay > cy) !== (py > cy) && cx < ((px - ax) * (cy - ay)) / (py - ay) + ax) inside = !inside;
  }
  return inside;
}
// 線分を箱で切る（Liang–Barsky）。端が箱の中にある場合も含む
function segmentHitsBox(ax: number, ay: number, px: number, py: number, b: Box): boolean {
  let t0 = 0, t1 = 1;
  const dx = px - ax, dy = py - ay;
  for (const [p, q] of [[-dx, ax - b.x0], [dx, b.x1 - ax], [-dy, ay - b.y0], [dy, b.y1 - ay]] as const) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

// 画面の下の端を越える名札だけを、全部を下へ置いた後で上げる（P4-EMAP-AC09）。置きながら上げると、収まっていた後の名札を押して × 印を隠させる。
// 返すのは、上げた名札の番号と箱の中心の y。上の端まで空きが無い名札は入らない。marks は区域の字と全部の × 印の箱
function raiseNames(boxes: readonly Box[], marks: readonly Box[], onLand: (box: Box) => boolean): ReadonlyMap<number, number> {
  const { gap } = LAYOUT.map.name, bottom = LAYOUT.screen.h, grow = (box: Box): Box => ({ ...box, y0: box.y0 - gap, y1: box.y1 + gap });
  const blocks = [...marks, ...boxes.filter((box) => box.y1 <= bottom).map(grow)], raised = new Map<number, number>();
  // 壊れた値で報が 6 件を越えても、探しは 6 枚 × 画面の高さの px 数まで
  const over = boxes.flatMap((box, i) => (box.y1 > bottom ? [i] : [])).slice(0, LETTERS.length);
  for (const i of over) {
    const { x0, x1, y0, y1 } = boxes[i], h = y1 - y0;
    for (let top = bottom - gap - h; top >= 0;) {
      const box = { x0, x1, y0: top, y1: top + h }, hit = blocks.find((item) => overlaps(item, box));
      if (hit == null && !onLand(box)) { raised.set(i, top + h / 2); blocks.push(grow(box)); break; }
      top = Math.min(top - 1, hit == null ? top : hit.y0 - h); // 端数の丸めで同じ相手に当たり直しても、1px は進む
    }
  }
  return raised;
}

// land は pref の形。名札が陸に掛かるかを見るのに使う（forecastLocalE の区域に無い北方領土も陸に数える）
function forecastLayer(input: MapForecastInput, view: MapView, shape: AreaShapeLayer, anchors: AreaAnchorTable, land: AreaShapeLayer): MapForecastLayer {
  const areas = areasOf(shape), prefs = areasOf(land);
  const anchorOf = new Map(anchors.anchors.map((item) => [item.code, item.anchor] as const));
  // 同じコードは大きい段で 1 つ（0 と −1 なら 0、AC04 (1)）。表に無い段と形の層に無いコードは入れない
  const levels = new Map<string, number>();
  for (const [code, level] of input.paints) {
    if (forecastRow(level) == null || !areas.has(code)) continue;
    const before = levels.get(code);
    if (before == null || level > before) levels.set(code, level);
  }
  const codes = [...levels.keys()].sort();

  // 区域の字（AC04 (2)）: 段 1〜9 で外接に字が収まる区域。強い段 → 写した面積の広い方 → コードの小さい方の順に置き、重なる字は置かない
  const fits = codes.flatMap((code) => {
    const level = levels.get(code) ?? 0, row = forecastRow(level), area = areas.get(code), anchor = anchorOf.get(code);
    if (level < 1 || row == null || area == null || anchor == null) return [];
    const width = glyphWidth(row.level);
    if ((area.box[2] - area.box[0]) * view.scale < width || (area.box[3] - area.box[1]) * view.scale < LAYOUT.map.glyph.size) return [];
    const [ax, ay] = project(anchor[0], anchor[1]);
    const x = view.scale * ax + view.tx, y = view.scale * ay + view.ty;
    return [{ code, level, size: area.size, text: row.level, token: row.token ?? "", x, y, box: boxAt(x, y, width, LAYOUT.map.glyph.size) }];
  }).sort((a, b) => b.level - a.level || b.size - a.size || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const labels = new Map<string, (typeof fits)[number]>();
  // 全組の比べは区域の数（forecastLocalE の 188）までなので O(n²) のままにする。forecastLayer を呼ぶのは、描く 1 回に 1 度と、受信した時にもう 1 度まで（P4-EMAP-RES-01）
  for (const fit of fits) if (![...labels.values()].some((placed) => overlaps(placed.box, fit.box))) labels.set(fit.code, fit);

  const map: ShellMapPaint[] = codes.map((code) => {
    const level = levels.get(code) ?? 0, row = forecastRow(level), area = areas.get(code), label = labels.get(code);
    const short = area == null ? 0 : Math.min(area.box[2] - area.box[0], area.box[3] - area.box[1]) * view.scale;
    return { layer: "forecastLocalE", code, token: row?.token ?? "", hatch: level < 0,
      label: label == null ? null : { text: label.text, x: label.x, y: label.y, token: INK_ON.has(label.token) ? "ink" : "ink-dark" },
      // 震度 7 の枠（AC06 (2)）: 丸めない外接の短い辺で比べる
      int7Edge: level !== 9 ? null : short < LAYOUT.map.int7.small ? "outside" : "inside" };
  });

  // × 印と名札（AC05）: detectOnly・assumed の報と震央の無い報は出さない。letter の順に置く
  const lettered = input.cards >= 2, n = LAYOUT.map.name;
  const shown = input.reports.filter((report): report is MapForecastReport & { epi: NonNullable<MapForecastReport["epi"]> } => !report.detectOnly && !report.assumed && report.epi != null)
    .sort((a, b) => LETTERS.indexOf(a.letter) - LETTERS.indexOf(b.letter) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const placed: Box[] = [];
  const textBoxes = [...labels.values()].map((label) => label.box);
  const at = (epi: NonNullable<MapForecastReport["epi"]>): readonly [number, number] => { const [x, y] = project(epi.lon, epi.lat); return [view.scale * x + view.tx, view.scale * y + view.ty]; };
  const laid: ShellMapMark[] = shown.map((report) => {
    const token = report.training ? "ink-muted" : lettered ? `eq-${report.letter.toLowerCase()}` : "epicenter";
    const base = { id: report.id, lat: report.epi.lat, lon: report.epi.lon, token, kind: "eewEpicenter" as const, letter: lettered ? report.letter : null };
    if (report.name == null) return { ...base, label: null };
    const [w, h] = nameSize(report.name, lettered, report.training);
    const [mx, my] = at(report.epi);
    // x（表 §3 の 6 (c)）: × 印の x を中心に、列の端から 16px 内側へ寄せる
    let cx = mx;
    if (cx + w / 2 > input.columnEdges.right - n.column) cx = input.columnEdges.right - n.column - w / 2;
    if (cx - w / 2 < input.columnEdges.left + n.column) cx = input.columnEdges.left + n.column + w / 2;
    // y: × 印の下端＋40px。直前の名札と重なるならその下端＋8px（(b)）。ほかの名札に掛かればその下端＋8px、陸か区域の字に掛かれば 1px ずつ下げる（仮の形、DS-OPEN-125）
    let cy = my + LAYOUT.map.mark.box / 2 + n.below + h / 2;
    const previous = placed.at(-1);
    if (previous != null && overlaps(boxAt(cx, cy, w, h), previous)) cy = previous.y1 + n.gap + h / 2;
    // 区域・県の形と字は限られた範囲にあり、cy は毎回 1px 以上増えるので、その下端を越えれば必ず抜ける（名札は 6 枚まで・1 枚あたり地図の高さの px 数ほどの回数）
    for (;;) {
      const box = boxAt(cx, cy, w, h), other = placed.find((item) => overlaps(item, box));
      if (other != null) { cy = other.y1 + n.gap + h / 2; continue; }
      if (!textBoxes.some((item) => overlaps(item, box)) && !hitsLand(box, areas, view) && !hitsLand(box, prefs, view)) break;
      cy += 1;
    }
    placed.push(boxAt(cx, cy, w, h));
    return { ...base, label: { text: report.name, x: cx, y: cy, training: report.training } };
  });
  const crosses = shown.map((report) => boxAt(...at(report.epi), LAYOUT.map.mark.box, LAYOUT.map.mark.box));
  const raised = raiseNames(placed, [...textBoxes, ...crosses], (box) => hitsLand(box, areas, view) || hitsLand(box, prefs, view));
  let named = 0; // placed と raised は、名札の在る報だけの順
  const marks = laid.map((mark) => (mark.label == null ? mark : { ...mark, label: { ...mark.label, y: raised.get(named++) ?? mark.label.y } }));

  // 札「予測震度」（AC06 (1)）: 塗りがあるか、訓練でない報の × 印があるとき
  return { map, marks, title: map.length > 0 || shown.some((report) => !report.training) ? "予測震度" : null };
}

// ---- 陸の file の読み戻し ----
// 陸の file だけは、都道府県の番号 01〜47 が全部在る事も確かめる（P4-MRT-AC01 (1)）。無いと、県の欠けた陸が後から読めた時に、もう出ている塗りを切り落とす
function readPref(value: unknown): AreaShapeLayer | null {
  const shape = readShapes(value), codes = new Set(shape?.features.map((feature) => feature.properties.code));
  return Array.from({ length: 47 }, (_, i) => String(i + 1).padStart(2, "0")).every((code) => codes.has(code)) ? shape : null;
}

// ---- 全部の表示種別×段の表（表 §2 の 86 行、P4-MAP-AC10）。T09 が表の行と照らす ----
const MAP_KINDS: readonly MapKindRow[] = [
  { no: 1, kind: "緊急地震速報の予測震度", level: "1", target: "forecastLocalE", token: "int-1", status: "paint", order: 1, question: null },
  { no: 2, kind: "緊急地震速報の予測震度", level: "2", target: "forecastLocalE", token: "int-2", status: "paint", order: 2, question: null },
  { no: 3, kind: "緊急地震速報の予測震度", level: "3", target: "forecastLocalE", token: "int-3", status: "paint", order: 3, question: null },
  { no: 4, kind: "緊急地震速報の予測震度", level: "4", target: "forecastLocalE", token: "int-4", status: "paint", order: 4, question: null },
  { no: 5, kind: "緊急地震速報の予測震度", level: "5弱", target: "forecastLocalE", token: "int-5m", status: "paint", order: 5, question: null },
  { no: 6, kind: "緊急地震速報の予測震度", level: "5強", target: "forecastLocalE", token: "int-5p", status: "paint", order: 6, question: null },
  { no: 7, kind: "緊急地震速報の予測震度", level: "6弱", target: "forecastLocalE", token: "int-6m", status: "paint", order: 7, question: null },
  { no: 8, kind: "緊急地震速報の予測震度", level: "6強", target: "forecastLocalE", token: "int-6p", status: "paint", order: 8, question: null },
  { no: 9, kind: "緊急地震速報の予測震度", level: "7", target: "forecastLocalE", token: "int-7", status: "paint", order: 9, question: null },
  { no: 10, kind: "緊急地震速報の予測震度", level: "0", target: "forecastLocalE", token: "line-region", status: "paint", order: null, question: null },
  { no: 11, kind: "緊急地震速報の予測震度", level: "不明（−1）", target: "forecastLocalE", token: "line-region", status: "paint", order: null, question: null },
  { no: 12, kind: "緊急地震速報の予測震度", level: "表外（−2）", target: "forecastLocalE", token: "line-region", status: "paint", order: null, question: null },
  { no: 13, kind: "観測の震度", level: "1", target: "city", token: "int-1", status: "paint", order: 1, question: null },
  { no: 14, kind: "観測の震度", level: "2", target: "city", token: "int-2", status: "paint", order: 2, question: null },
  { no: 15, kind: "観測の震度", level: "3", target: "city", token: "int-3", status: "paint", order: 3, question: null },
  { no: 16, kind: "観測の震度", level: "4", target: "city", token: "int-4", status: "paint", order: 4, question: null },
  { no: 17, kind: "観測の震度", level: "5弱", target: "city", token: "int-5m", status: "paint", order: 5, question: null },
  { no: 18, kind: "観測の震度", level: "5強", target: "city", token: "int-5p", status: "paint", order: 6, question: null },
  { no: 19, kind: "観測の震度", level: "6弱", target: "city", token: "int-6m", status: "paint", order: 7, question: null },
  { no: 20, kind: "観測の震度", level: "6強", target: "city", token: "int-6p", status: "paint", order: 8, question: null },
  { no: 21, kind: "観測の震度", level: "7", target: "city", token: "int-7", status: "paint", order: 9, question: null },
  { no: 22, kind: "観測の震度", level: "0", target: "city", token: null, status: "undecided", order: null, question: "Q-MAP-LATER" },
  { no: 23, kind: "観測の震度", level: "不明（−1）", target: "city", token: null, status: "undecided", order: null, question: "Q-MAP-LATER" },
  { no: 24, kind: "長周期地震動の観測", level: "階級1", target: "forecastLocalE", token: "int-3", status: "paint", order: 1, question: null },
  { no: 25, kind: "長周期地震動の観測", level: "階級2", target: "forecastLocalE", token: "int-5m", status: "paint", order: 2, question: null },
  { no: 26, kind: "長周期地震動の観測", level: "階級3", target: "forecastLocalE", token: "int-6m", status: "paint", order: 3, question: null },
  { no: 27, kind: "長周期地震動の観測", level: "階級4", target: "forecastLocalE", token: "int-6p", status: "paint", order: 4, question: null },
  { no: 28, kind: "長周期地震動の観測", level: "0", target: "forecastLocalE", token: null, status: "undecided", order: null, question: "Q-MAP-LATER" },
  { no: 29, kind: "長周期地震動の観測", level: "不明（−1）", target: "forecastLocalE", token: null, status: "undecided", order: null, question: "Q-MAP-LATER" },
  { no: 30, kind: "津波予報", level: "大津波警報", target: "tsunamiArea", token: "tsunami-major", status: "paint", order: 3, question: null },
  { no: 31, kind: "津波予報", level: "津波警報", target: "tsunamiArea", token: "tsunami-warning", status: "paint", order: 2, question: null },
  { no: 32, kind: "津波予報", level: "津波注意報", target: "tsunamiArea", token: "tsunami-advisory", status: "paint", order: 1, question: null },
  { no: 33, kind: "津波予報", level: "表に無いコード", target: "tsunamiArea", token: "tsunami-warning", status: "paint", order: 2, question: null },
  { no: 34, kind: "津波予報", level: "津波予報（若干の海面変動）", target: "tsunamiArea", token: null, status: "undecided", order: null, question: "Q-MAP-LATER" },
  { no: 35, kind: "津波予報", level: "解除", target: "tsunamiArea", token: null, status: "noPaint", order: null, question: null },
  { no: 36, kind: "津波予報", level: "なし", target: "tsunamiArea", token: null, status: "noPaint", order: null, question: null },
  { no: 37, kind: "津波の観測", level: "予報区ごとの最大の高さ", target: "tsunamiArea", token: null, status: "undecided", order: null, question: "Q-MAP-LATER" },
  { no: 38, kind: "気象の警報・注意報", level: "レベル5（警戒レベルの無い特別警報を含む）", target: "weatherCity", token: "lv5", status: "paint", order: 4, question: null },
  { no: 39, kind: "気象の警報・注意報", level: "レベル4", target: "weatherCity", token: "lv4", status: "paint", order: 3, question: null },
  { no: 40, kind: "気象の警報・注意報", level: "レベル3", target: "weatherCity", token: "lv3", status: "paint", order: 2, question: null },
  { no: 41, kind: "気象の警報・注意報", level: "警戒レベルの無い警報", target: "weatherCity", token: "lv3", status: "paint", order: 2, question: null },
  { no: 42, kind: "気象の警報・注意報", level: "レベル2", target: "weatherGroup", token: null, status: "valueOnly", order: 1, question: null },
  { no: 43, kind: "気象の警報・注意報", level: "警戒レベルの無い注意報", target: "weatherGroup", token: null, status: "valueOnly", order: 1, question: null },
  { no: 44, kind: "高潮", level: "高潮予報区間", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 45, kind: "土砂災害警戒情報", level: "L2", target: "-", token: null, status: "undecided", order: null, question: "DS-OPEN-98" },
  { no: 46, kind: "土砂災害警戒情報", level: "L3", target: "-", token: null, status: "undecided", order: null, question: "DS-OPEN-98" },
  { no: 47, kind: "土砂災害警戒情報", level: "L4", target: "-", token: null, status: "undecided", order: null, question: "DS-OPEN-98" },
  { no: 48, kind: "土砂災害警戒情報", level: "L5", target: "-", token: null, status: "undecided", order: null, question: "DS-OPEN-98" },
  { no: 49, kind: "土砂災害警戒情報", level: "段なし", target: "-", token: null, status: "undecided", order: null, question: "DS-OPEN-98" },
  { no: 50, kind: "指定河川洪水予報", level: "L2", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 51, kind: "指定河川洪水予報", level: "L3", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 52, kind: "指定河川洪水予報", level: "L4", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 53, kind: "指定河川洪水予報", level: "L5", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 54, kind: "指定河川洪水予報", level: "0", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 55, kind: "指定河川洪水予報", level: "段なし", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 56, kind: "噴火警報・噴火警戒レベル", level: "レベル2", target: "point", token: null, status: "valueOnly", order: 2, question: null },
  { no: 57, kind: "噴火警報・噴火警戒レベル", level: "レベル3", target: "point", token: null, status: "valueOnly", order: 3, question: null },
  { no: 58, kind: "噴火警報・噴火警戒レベル", level: "レベル4", target: "point", token: null, status: "valueOnly", order: 4, question: null },
  { no: 59, kind: "噴火警報・噴火警戒レベル", level: "レベル5", target: "point", token: null, status: "valueOnly", order: 5, question: null },
  { no: 60, kind: "噴火警報・噴火警戒レベル", level: "区分 22", target: "point", token: null, status: "valueOnly", order: null, question: null },
  { no: 61, kind: "噴火警報・噴火警戒レベル", level: "区分 23", target: "point", token: null, status: "valueOnly", order: null, question: null },
  { no: 62, kind: "噴火警報・噴火警戒レベル", level: "区分 24", target: "point", token: null, status: "valueOnly", order: null, question: null },
  { no: 63, kind: "噴火警報・噴火警戒レベル", level: "区分 25", target: "point", token: null, status: "valueOnly", order: null, question: null },
  { no: 64, kind: "噴火警報・噴火警戒レベル", level: "区分 36", target: "point", token: null, status: "valueOnly", order: null, question: null },
  { no: 65, kind: "噴火警報・噴火警戒レベル", level: "表に無いコード", target: "point", token: null, status: "undecided", order: null, question: "Q-MAP-LATER" },
  { no: 66, kind: "噴火速報", level: "1 段", target: "-", token: null, status: "undecided", order: null, question: "DS-OPEN-98" },
  { no: 67, kind: "降灰予報", level: "ballistic", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 68, kind: "降灰予報", level: "ash", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 69, kind: "降灰予報", level: "unknown", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 70, kind: "竜巻注意情報", level: "注意情報", target: "-", token: null, status: "undecided", order: null, question: "DS-OPEN-98" },
  { no: 71, kind: "竜巻注意情報", level: "目撃", target: "-", token: null, status: "undecided", order: null, question: "DS-OPEN-98" },
  { no: 72, kind: "記録的短時間大雨情報", level: "1 段", target: "-", token: null, status: "undecided", order: null, question: "DS-OPEN-98" },
  { no: 73, kind: "台風の暴風域に入る確率", level: "1 段", target: "-", token: null, status: "undecided", order: null, question: "DS-OPEN-98" },
  { no: 74, kind: "台風", level: "暴風域", target: "circle", token: null, status: "valueOnly", order: null, question: null },
  { no: 75, kind: "台風", level: "強風域", target: "circle", token: null, status: "valueOnly", order: null, question: null },
  { no: 76, kind: "台風", level: "予報円", target: "circle", token: null, status: "valueOnly", order: null, question: null },
  { no: 77, kind: "台風", level: "暴風警戒域", target: "circle", token: "lv3", status: "paint", order: null, question: null },
  { no: 78, kind: "緊急地震速報の予測の長周期地震動階級", level: "0", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 79, kind: "緊急地震速報の予測の長周期地震動階級", level: "1", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 80, kind: "緊急地震速報の予測の長周期地震動階級", level: "2", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 81, kind: "緊急地震速報の予測の長周期地震動階級", level: "3", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 82, kind: "緊急地震速報の予測の長周期地震動階級", level: "4", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 83, kind: "緊急地震速報の予測の長周期地震動階級", level: "不明（−1）", target: "-", token: null, status: "noPaint", order: null, question: null },
  { no: 84, kind: "観測の震度", level: "表外（−2）", target: "city", token: null, status: "undecided", order: null, question: "Q-MAP-LATER" },
  { no: 85, kind: "長周期地震動の観測", level: "表外（−2）", target: "forecastLocalE", token: null, status: "undecided", order: null, question: "Q-MAP-LATER" },
  { no: 86, kind: "緊急地震速報の予測の長周期地震動階級", level: "表外（−2）", target: "-", token: null, status: "noPaint", order: null, question: null },
];

// ---- 津波予報区の線の file（P4-TSUNAMI-LINE-001）----
function lineStrings(geometry: AreaGeometry["geometry"]): Point[][] | null {
  const list = geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : [];
  const out: Point[][] = [];
  for (const item of list) { const line = ring(item, 2); if (line == null) return null; out.push(line); }
  return out.length === 0 ? null : out;
}
// 線は 1 つでも合わなければ file ごと拒む。切る面 sea は予報区ごとに読み、合わない予報区だけを除く（その線は切らずに出す。P4-TSL-AC05 (3)(6)）
function readLines(value: unknown): TsunamiLineLayer | null {
  const lines = readShapes(value, lineStrings), sea = isRecord(value) && isRecord(value.sea) ? value.sea : {};
  const cuts: readonly unknown[] = Array.isArray(sea.features) ? sea.features : [];
  return lines == null ? null : { ...lines, sea: { type: lines.type, features: cuts.flatMap((item) => readShapes({ ...sea, features: [item] })?.features ?? []) } };
}
// 予報区ごとの path の d（画面の px）。file の点を省かない（P4-TSL-AC02 (5)）
function linePaths(shape: AreaShapeLayer, view: MapView): ReadonlyMap<string, string> {
  const fix = (n: number) => Math.round(n * 100) / 100, paths = new Map<string, string>();
  for (const { properties: { code }, geometry } of shape.features) for (const line of lineStrings(geometry) ?? []) {
    const points = line.map(([lon, lat]) => { const [x, y] = project(lon, lat); return `${fix(view.scale * x + view.tx)} ${fix(view.scale * y + view.ty)}`; });
    paths.set(code, `${paths.get(code) ?? ""}M${points.join("L")}`);
  }
  return paths;
}

// ---- 津波の区分の色と重さ。津波の線（frame.ts）と津波のカードが同じ物を読む（P4-TCD-AC09 (6)） ----
type TsunamiClass = TsunamiUnkeyedRow["k"];
// 区分から引く、表示種別の表 p4-map-tables.md §2 の行の番号（P4-TSL-AC01 (2)）
const TSUNAMI_ROW: Readonly<Record<TsunamiClass, number>> = { majorWarning: 30, warning: 31, advisory: 32, unknown: 33, forecast: 34, released: 35, none: 36 };
const lineToken = (cls: TsunamiClass): string | null => MAP_KINDS[TSUNAMI_ROW[cls] - 1]?.token ?? null;
const lineWeight = (cls: TsunamiClass): number => MAP_KINDS[TSUNAMI_ROW[cls] - 1]?.order ?? 0;

export { MAP_KINDS, forecastLayer, linePaths, lineToken, lineWeight, overviewView, project, readAnchors, readLines, readPref, readShapes, shapePaths };
