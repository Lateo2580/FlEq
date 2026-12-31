import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { AreaAnchorTable, AreaCodeTable, AreaShapeLayer, CityTsunamiTable } from "../../contracts/p4-gis-assets.types";
import areaJson from "../../assets/gis/area-codes.v1.json";
import tsunamiJson from "../../assets/gis/tsunami-region.v1.json";
import { overviewView, project, readShapes } from "../../src/display/screen/map";

const areaCodes: AreaCodeTable = areaJson;
const tsunamiRegion: CityTsunamiTable = tsunamiJson;
const manifest = JSON.parse(readFileSync("reconstruction/assets/gis/manifest.json", "utf8"));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
// 形の file は大きいので import せず fs で読む
const readShape = (path: string): AreaShapeLayer => JSON.parse(readFileSync(path, "utf8"));

type Point = [number, number];
type LineFeature = { properties: { code: string }; geometry: { type: "LineString"; coordinates: Point[] } | { type: "MultiLineString"; coordinates: Point[][] } };
type SeaFeature = { properties: { code: string }; geometry: { type: "Polygon"; coordinates: Point[][] } | { type: "MultiPolygon"; coordinates: Point[][][] } };
// 線の地物と、それを切る面。rings は予報区ごとの面の輪
function readTsunami() {
  const file: { features: LineFeature[]; sea: { features: SeaFeature[] } } = JSON.parse(readFileSync(manifest.layers.tsunamiArea.outputs.overview.path, "utf8"));
  const rings = new Map(file.sea.features.map(({ properties, geometry: g }) => [properties.code, g.type === "Polygon" ? g.coordinates : g.coordinates.flat()]));
  return { lines: file.features, sea: file.sea, rings };
}

describe("P4-GIS 形と区域の表", () => {
  // P4-GIS-T04（acceptance: AC06・AC07・AC08・AC09・AC11）
  it("発注 2 の生成物の sha256 と件数が manifest と一致する", () => {
    const outputs: { path: string; sha256: string }[] = [manifest.areaCodes.output, manifest.tsunamiRegion.output, manifest.membership.output];
    for (const [id, layer] of Object.entries<{
      expectedCodeCount: number;
      knownGapsAndExclusions: { kind: string }[];
      outputs: Record<"overview" | "zoom" | "anchors", { path: string; sha256: string }>;
    }>(manifest.layers)) {
      outputs.push(layer.outputs.overview, layer.outputs.zoom, layer.outputs.anchors);
      const codes = layer.expectedCodeCount - layer.knownGapsAndExclusions.filter((e) => e.kind === "gap").length;
      for (const lod of ["overview", "zoom"] as const) {
        expect(new Set(readShape(layer.outputs[lod].path).features.map((f) => f.properties.code)).size, `${id} ${lod}`).toBe(codes);
      }
      const anchors: AreaAnchorTable = JSON.parse(readFileSync(layer.outputs.anchors.path, "utf8"));
      expect(anchors.anchors.length, `${id} anchors`).toBe(codes);
    }
    for (const o of outputs) expect(sha(readFileSync(o.path)), o.path).toBe(o.sha256);

    expect({
      prefecture: areaCodes.prefecture.length,
      weatherPrefecture: areaCodes.weatherPrefecture.length,
      weatherPrimary: areaCodes.weatherPrimary.length,
      weatherGroup: areaCodes.weatherGroup.length,
      weatherCity: areaCodes.weatherCity.length,
      floodCity: areaCodes.floodCity.length,
    }).toEqual(manifest.areaCodes.expectedCodeCount);
    expect(tsunamiRegion.rows.length).toBe(manifest.tsunamiRegion.expectedCodeCount.rows);
    const membership = JSON.parse(readFileSync(manifest.membership.output.path, "utf8"));
    expect({ city: membership.city.length, forecastLocalE: membership.forecastLocalE.length }).toEqual(manifest.membership.expectedCodeCount);
  });

  // P4-GIS-T05（regression: 旧築の build で港区・江東区が消え、大田区が欠片になった、p4-gis-assets-sources.md §7.2）
  it("市区町村の両方の LOD に港区・江東区・大田区があり、面積が向きを直した元の 0.5 倍以上", () => {
    // 経緯度の平面の面積（輪の符号つき面積の絶対値の和、度²）
    const ringArea = (ring: number[][]) => Math.abs(ring.reduce((s, [x, y], i) => s + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0)) / 2;
    type Geometry = { type: "Polygon"; coordinates: number[][][] } | { type: "MultiPolygon"; coordinates: number[][][][] };
    const rings = (g: Geometry) => (g.type === "Polygon" ? g.coordinates : g.coordinates.flat());
    const source: Record<string, number> = { "1310300": 2.0763e-3, "1310800": 4.4025e-3, "1311100": 6.1962e-3 };
    for (const lod of ["overview", "zoom"] as const) {
      const features: { properties: { code: string }; geometry: Geometry }[] = JSON.parse(readFileSync(manifest.layers.city.outputs[lod].path, "utf8")).features;
      for (const [code, area] of Object.entries(source)) {
        const mine = features.filter((f) => f.properties.code === code);
        expect(mine.length, `${lod} ${code}`).toBeGreaterThan(0);
        const sum = mine.flatMap((f) => rings(f.geometry)).reduce((s, r) => s + ringArea(r), 0);
        expect(sum, `${lod} ${code}`).toBeGreaterThanOrEqual(area * 0.5);
      }
    }
  });

  // P4-TSL-T05（契約境界: 津波の線を切る面。66 予報区・閉じた輪・画面が受ける座標の範囲・上限）
  it("津波予報区の線の file の sea に、線と同じ 66 予報区の面が在る", () => {
    const { lines, sea, rings } = readTsunami();
    expect(sea.features.map((f) => f.properties.code)).toEqual(lines.map((f) => f.properties.code));
    expect(new Set(rings.keys()).size).toBe(66);
    expect(readShapes(sea), "画面の読み戻しが受ける形と範囲").not.toBeNull();
    const all = [...rings.values()].flat();
    for (const ring of all) expect(ring.at(-1)).toEqual(ring[0]);
    expect(all.flat().length).toBeLessThanOrEqual(5000);
    expect(Buffer.byteLength(JSON.stringify(sea))).toBeLessThanOrEqual(100000);
  });

  // P4-TSL-T05（受入条件 AC02 (6)(7): 海岸から 8px 以内の海は、いちばん近い予報区の面だけに入る）
  it("sea の面は、100% の画面で海岸から 8px 以内の点を、いちばん近い予報区に分ける", () => {
    const { lines, rings } = readTsunami();
    const view = overviewView(100);
    const px = ([lon, lat]: Point): Point => { const [x, y] = project(lon, lat); return [view.scale * x + view.tx, view.scale * y + view.ty]; };
    const seaPx = [...rings].map(([code, list]) => ({ code, list: list.map((ring) => ring.map(px)) }));
    const segments = lines.flatMap(({ properties: { code }, geometry: g }) =>
      (g.type === "LineString" ? [g.coordinates] : g.coordinates).flatMap((line) => line.map(px).slice(1).map((b, i) => ({ code, a: px(line[i]), b }))));
    const inside = ([x, y]: Point, list: Point[][]) => list.some((ring) => ring.reduce((odd, [xi, yi], i) => {
      const [xj, yj] = ring[(i + 1) % ring.length];
      return yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi ? !odd : odd;
    }, false));
    const wrong: string[] = [];
    // [西, 南, 東, 北]: 青森県のまわり・富山湾・伊勢湾の入口・瀬戸内海
    for (const [w, s, e, n] of [[139.7, 40.3, 141.8, 41.7], [136.6, 36.7, 137.7, 37.5], [136.6, 34.2, 137.4, 34.9], [132.2, 33.8, 134.6, 34.7]]) {
      const [x0, y1] = px([w, s]), [x1, y0] = px([e, n]);
      const near = segments.filter(({ a, b }) => Math.max(a[0], b[0]) > x0 - 10 && Math.min(a[0], b[0]) < x1 + 10 && Math.max(a[1], b[1]) > y0 - 10 && Math.min(a[1], b[1]) < y1 + 10);
      let seen = 0;
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const byArea = new Map<string, number>();
        for (const { code, a, b } of near) {
          const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
          const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
          byArea.set(code, Math.min(byArea.get(code) ?? Infinity, Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy)));
        }
        const [first, second] = [...byArea].sort((p, q) => p[1] - q[1]);
        if (first == null || first[1] > 8) continue;
        seen++;
        const hit = seaPx.filter(({ list }) => inside([x, y], list)).map(({ code }) => code);
        // 2 つの海岸までの差が 2px より小さい所は、境の重なりの内なので、近い 2 つのどちらかに入ればよい
        const ok = second != null && second[1] - first[1] < 2 ? hit.includes(first[0]) || hit.includes(second[0]) : hit.length === 1 && hit[0] === first[0];
        if (!ok) wrong.push(`${Math.round(x)},${Math.round(y)} 近いのは ${first[0]}、入るのは ${hit}`);
      }
      expect(seen).toBeGreaterThan(100);
    }
    expect(wrong).toEqual([]);
  });
});
