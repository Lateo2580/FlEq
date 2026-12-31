// P4-TSUNAMI-LINE-001: 津波予報区の線（tsunamiArea.overview）から、「どの海が、どの予報区の海岸にいちばん近いか」の面を作る。
// 画面は、津波の線の海の側をこの面で切る。置き場は線の file の一番外の欄 sea。build-shapes.mjs が線の形と一緒に書く。
// 近さは、投影の後の画面の上のまっすぐな距離（間の陸も数える）。長さの単位は viewBox の 1 で、表示スケール 100% の 1.0735px。
// 直に node で回すと、zip が無くても、置いてある線の形から sea だけを作り直す。manifest は書かない（sha256 と大きさを標準出力に出す）。
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const STEP = 0.25; // 升の辺
const REACH = 9.5; // 海岸から広げる距離。100% の 8px（7.45）より広く取る
const OVERLAP = 1; // 隣の形と重ねる升の数（斜めも含む）
const TOLERANCE = 1; // 境を間引く幅（升）。OVERLAP を越えると、隣の形との間に隙間ができる
const GEO_BOUNDS = [120, 20, 155, 46]; // 画面が形の file を受ける範囲（P4-MRT-AC01 (1)）
const MAX_BYTES = 100000;
const MAX_POINTS = 5000;

const fail = (message) => {
  throw new Error(`[build-tsunami-sea] ${message}`);
};
const round5 = (v) => Math.round(v * 1e5) / 1e5;

// manifest の mainProjection（正角円錐図法）の、経緯度 → viewBox と、その逆
function conic({ type, parallels, rotate, center, scale, translate }) {
  if (type !== "conicConformal") fail(`mainProjection の type が ${type}`);
  const rad = Math.PI / 180;
  const t = (phi) => Math.tan((Math.PI / 2 + phi) / 2);
  const [p0, p1] = parallels.map((d) => d * rad);
  const n = Math.log(Math.cos(p0) / Math.cos(p1)) / Math.log(t(p1) / t(p0));
  const f = (Math.cos(p0) * t(p0) ** n) / n;
  const raw = (l, p) => [(f / t(p) ** n) * Math.sin(n * l), f - (f / t(p) ** n) * Math.cos(n * l)];
  const [cx, cy] = raw(center[0] * rad, center[1] * rad);
  return {
    project([lon, lat]) {
      const [x, y] = raw((lon + rotate[0]) * rad, lat * rad);
      return [translate[0] + scale * (x - cx), translate[1] - scale * (y - cy)];
    },
    invert([px, py]) {
      const x = (px - translate[0]) / scale + cx;
      const y = f - ((translate[1] - py) / scale + cy);
      const phi = 2 * Math.atan((f / Math.hypot(x, y)) ** (1 / n)) - Math.PI / 2;
      return [round5(Math.atan2(x, y) / n / rad - rotate[0]), round5(phi / rad)];
    },
  };
}

// 升ごとに、中心からいちばん近い線の予報区の添字（REACH より遠い升は -1）。等しい時は先の予報区
function nearest(areas, x0, y0, w, h) {
  const r = REACH / STEP;
  const owner = new Int16Array(w * h).fill(-1);
  const best = new Float64Array(w * h).fill(r ** 2);
  areas.forEach(({ lines }, k) => {
    for (const line of lines) {
      const cells = line.map(([x, y]) => [(x - x0) / STEP, (y - y0) / STEP]);
      for (let i = 1; i < cells.length; i++) {
        const [ax, ay] = cells[i - 1];
        const [bx, by] = cells[i];
        const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
        for (let cy = Math.floor(Math.min(ay, by) - r); cy <= Math.max(ay, by) + r; cy++) {
          for (let cx = Math.floor(Math.min(ax, bx) - r); cx <= Math.max(ax, bx) + r; cx++) {
            const px = cx + 0.5;
            const py = cy + 0.5;
            const s = len2 === 0 ? 0 : ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2;
            // 端は端の点そのもので測る。2 つの予報区が端の点を共有する所で、丸めの差で升が混ざらない
            const qx = s <= 0 ? ax : s >= 1 ? bx : ax + (bx - ax) * s;
            const qy = s <= 0 ? ay : s >= 1 ? by : ay + (by - ay) * s;
            const d = (px - qx) ** 2 + (py - qy) ** 2;
            if (d < best[cy * w + cx]) {
              best[cy * w + cx] = d;
              owner[cy * w + cx] = k;
            }
          }
        }
      }
    }
  });
  return owner;
}

// 升の集まりの外周の輪（升の角の座標）。塗った側をいつも同じ側に見て回るので、外周と穴は向きが逆になる
function rings(cells, w) {
  const next = new Map(); // 角の番号 → 次の角の並び
  const edge = (a, b) => (next.has(a) ? next.get(a).push(b) : next.set(a, [b]));
  for (const i of [...cells].sort((a, b) => a - b)) {
    if (!cells.has(i - w)) edge(i, i + 1);
    if (!cells.has(i + 1)) edge(i + 1, i + 1 + w);
    if (!cells.has(i + w)) edge(i + 1 + w, i + w);
    if (!cells.has(i - 1)) edge(i + w, i);
  }
  const out = [];
  for (const [start, list] of next) {
    while (list.length > 0) {
      const ring = [];
      let p = start;
      do {
        ring.push([p % w, Math.floor(p / w)]);
        p = next.get(p).pop();
      } while (p !== start);
      out.push(ring);
    }
  }
  return out;
}

const signedArea = (ring) => ring.reduce((s, [x, y], i) => s + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0) / 2;

// 輪の間引き（Douglas-Peucker）。始点と、そこからいちばん遠い点で 2 つに分けて行う
function simplify(ring) {
  const away = (p) => Math.hypot(p[0] - ring[0][0], p[1] - ring[0][1]);
  const far = ring.reduce((m, p, i) => (away(p) > away(ring[m]) ? i : m), 0);
  const run = (pts) => {
    const [ax, ay] = pts[0];
    const [bx, by] = pts.at(-1);
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
    let at = -1;
    let max = TOLERANCE;
    for (let i = 1; i < pts.length - 1; i++) {
      // 線分までの距離。直線までで測ると、端を越えて戻る凸凹が落ちる
      const [x, y] = pts[i];
      const s = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2));
      const d = Math.hypot(x - ax - (bx - ax) * s, y - ay - (by - ay) * s);
      if (d > max) {
        at = i;
        max = d;
      }
    }
    return at < 0 ? [pts[0]] : [...run(pts.slice(0, at + 1)), ...run(pts.slice(at))];
  };
  return [...run(ring.slice(0, far + 1)), ...run([...ring.slice(far), ring[0]])];
}

// lineFeatures は津波予報区の線の地物。返すのは、同じコードの面の地物の集まり
export function buildTsunamiSea(lineFeatures, mainProjection) {
  const { project, invert } = conic(mainProjection);
  const areas = lineFeatures.map(({ properties, geometry: g }) => ({
    code: properties.code,
    lines: (g.type === "LineString" ? [g.coordinates] : g.coordinates).map((line) => line.map(project)),
  }));
  if (new Set(areas.map((a) => a.code)).size !== areas.length) fail("同じ予報区の線の地物が 2 つ在る");

  const all = areas.flatMap((a) => a.lines.flat());
  const span = (axis) => all.reduce(([lo, hi], p) => [Math.min(lo, p[axis]), Math.max(hi, p[axis])], [Infinity, -Infinity]);
  const [left, right] = span(0);
  const [top, bottom] = span(1);
  const margin = REACH + 4 * STEP; // 広げた先と重ねる升が、升目の端に届かない幅
  const x0 = left - margin;
  const y0 = top - margin;
  const w = Math.ceil((right + margin - x0) / STEP);
  const h = Math.ceil((bottom + margin - y0) / STEP);

  const cells = areas.map(() => new Set());
  nearest(areas, x0, y0, w, h).forEach((k, i) => {
    if (k < 0) return;
    for (let dy = -OVERLAP; dy <= OVERLAP; dy++) for (let dx = -OVERLAP; dx <= OVERLAP; dx++) cells[k].add(i + dy * w + dx);
  });

  let points = 0;
  const features = areas.map(({ code }, k) => {
    const polygons = rings(cells[k], w).map((ring) => {
      // shortcut: 今の海岸に穴は無い。海岸の形が替わってここで止まったら、穴を外周の多角形へ入れる
      if (signedArea(ring) < 0) fail(`${code} の形に穴がある`);
      const lonLat = simplify(ring).map(([x, y]) => invert([x * STEP + x0, y * STEP + y0]));
      if (lonLat.length < 3) fail(`${code} の輪がつぶれた`);
      for (const [lon, lat] of lonLat) {
        if (!(lon >= GEO_BOUNDS[0] && lon <= GEO_BOUNDS[2] && lat >= GEO_BOUNDS[1] && lat <= GEO_BOUNDS[3])) fail(`${code} の座標 ${lon},${lat} が範囲の外`);
      }
      points += lonLat.length + 1;
      return [[...lonLat, lonLat[0]]];
    });
    if (polygons.length === 0) fail(`${code} の形が空`);
    const geometry = polygons.length === 1 ? { type: "Polygon", coordinates: polygons[0] } : { type: "MultiPolygon", coordinates: polygons };
    return { type: "Feature", properties: { code }, geometry };
  });
  const sea = { type: "FeatureCollection", features };
  const bytes = Buffer.byteLength(JSON.stringify(sea));
  if (bytes > MAX_BYTES || points > MAX_POINTS) fail(`sea の ${bytes} byte・${points} 点が上限を越えた`);
  return sea;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const assetsDir = join(dirname(fileURLToPath(import.meta.url)), "../../assets/gis");
  const path = join(assetsDir, "shapes/tsunamiArea.overview.v1.json");
  const { type, features } = JSON.parse(readFileSync(path, "utf8")); // 今の sea は捨てて作り直す
  const { mainProjection } = JSON.parse(readFileSync(join(assetsDir, "manifest.json"), "utf8")).projection;
  const text = JSON.stringify({ type, features, sea: buildTsunamiSea(features, mainProjection) }) + "\n";
  writeFileSync(path, text);
  console.log(JSON.stringify({ sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text) }));
}
