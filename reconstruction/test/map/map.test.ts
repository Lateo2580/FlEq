import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { DisplayPaint } from "../../contracts/p4-display-wire.types";
import type { MapDisplayScale, MapForecastInput, MapForecastReport, MapView } from "../../contracts/p4-map.types";
import { MAP_KINDS, forecastLayer, linePaths, overviewView, project, readAnchors, readLines, readPref, readShapes, shapePaths } from "../../src/display/screen/map";

const GIS = join(__dirname, "../../assets/gis");
const json = (name: string): unknown => JSON.parse(readFileSync(join(GIS, name), "utf8"));
const required = <T>(value: T | null): T => { if (value == null) throw new Error("G0 の形でない"); return value; };
const pref = required(readShapes(json("shapes/pref.overview.v1.json")));
const shape = required(readShapes(json("shapes/forecastLocalE.overview.v1.json")));
const anchors = required(readAnchors(json("shapes/forecastLocalE.anchors.v1.json")));
const manifest = JSON.parse(readFileSync(join(GIS, "manifest.json"), "utf8"));
const SCALES: readonly MapDisplayScale[] = [100, 90, 80, 70, 60, 50];

// 頂点の列（geometry の入れ子を平らにする）
const points = (coordinates: readonly unknown[]): [number, number][] => coordinates.flatMap((item): [number, number][] =>
  Array.isArray(item) && typeof item[0] === "number" && typeof item[1] === "number" ? [[item[0], item[1]]] : Array.isArray(item) ? points(item) : []);
const toScreen = (view: MapView, lon: number, lat: number): [number, number] => { const [x, y] = project(lon, lat); return [view.scale * x + view.tx, view.scale * y + view.ty]; };
// 表 §3 の 1 の箱
const frameBox = (scale: MapDisplayScale) => { const k = scale / 100; return { x0: 580 * k + 20, x1: 1920 - 580 * k - 20, y0: 40, y1: 1040 }; };
const columns = (scale: MapDisplayScale) => ({ left: 580 * scale / 100, right: 1920 - 580 * scale / 100 });

type Report = MapForecastReport;
const report = (id: string, letter: Report["letter"], extra: Partial<Report> = {}): Report =>
  ({ id: `normal/${id}`, letter, detectOnly: false, assumed: false, training: false, epi: { lat: 33.2, lon: 132.4 }, name: "豊後水道", ...extra });
const input = (paints: readonly DisplayPaint[], reports: readonly Report[] = [], cards = reports.length, scale: MapDisplayScale = 100): MapForecastInput =>
  ({ paints, reports, cards, columnEdges: columns(scale) });
const layer = (value: MapForecastInput, scale: MapDisplayScale = 100) => forecastLayer(value, overviewView(scale), shape, anchors, pref);
const paintOf = (out: ReturnType<typeof layer>, code: string) => out.map.find((item) => item.code === code);

// 陸の判定は試験の側で独立に持つ（箱の中の 2px ごとの点が区域か県の多角形の中にあるか、偶奇は層ごと）。県の形は北方領土を含む
function onLand(view: MapView, box: { x0: number; y0: number; x1: number; y1: number }): boolean {
  const layers = [shape, pref].map((layer) => layer.features.flatMap((feature) => {
    const c = feature.geometry.coordinates;
    const polys = feature.geometry.type === "Polygon" ? [c] : c;
    return polys.flatMap((poly) => (Array.isArray(poly) ? poly : []).map((r) => points(Array.isArray(r) ? r : []).map(([lon, lat]) => toScreen(view, lon, lat))));
  }));
  for (let x = box.x0; x <= box.x1; x += 2) for (let y = box.y0; y <= box.y1; y += 2) for (const rings of layers) {
    let inside = false;
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++)
      if ((r[i][1] > y) !== (r[j][1] > y) && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
    if (inside) return true;
  }
  return false;
}
// 名札の箱（label の x・y は箱の中心）。大きさは表 §3 の 6 の式に字の間を足した値で、1 件 131.2×41.5（「豊後水道」、P4-LS-AC05）を照らす
const nameBox = (label: { x: number; y: number }, w: number, h: number) => ({ x0: label.x - w / 2, y0: label.y - h / 2, x1: label.x + w / 2, y1: label.y + h / 2 });

describe("P4-MAP-T02 投影と全体図（AC02）", () => {
  it("project(137, 36) は (500, 320)、経度で x が増え緯度で y が減る、manifest の mainProjection の式と一致", () => {
    const [x, y] = project(137, 36);
    expect(x).toBeCloseTo(500, 9);
    expect(y).toBeCloseTo(320, 9);
    expect(project(138, 36)[0]).toBeGreaterThan(500);
    expect(project(137, 37)[1]).toBeLessThan(320);
    // manifest の値から Lambert 正角円錐図法（球）の式で独立に写す
    const m = manifest.projection.mainProjection;
    expect(m.type).toBe("conicConformal");
    const rad = Math.PI / 180, t = (phi: number) => Math.tan(Math.PI / 4 + phi / 2);
    const [p1, p2] = m.parallels.map((d: number) => d * rad);
    const n = Math.log(Math.cos(p1) / Math.cos(p2)) / Math.log(t(p2) / t(p1)), f = (Math.cos(p1) * t(p1) ** n) / n;
    const rho = (phi: number) => f / t(phi) ** n, lambda0 = -m.rotate[0] + m.center[0], rho0 = rho(m.center[1] * rad);
    for (const [lon, lat] of [...manifest.projection.referencePoints, [122.93, 24.45], [153.98, 24.28], [148.9, 45.5]]) {
      const theta = n * (lon - lambda0) * rad;
      const expected = [m.translate[0] + m.scale * rho(lat * rad) * Math.sin(theta), m.translate[1] - m.scale * (rho0 - rho(lat * rad) * Math.cos(theta))];
      expect(project(lon, lat)[0]).toBeCloseTo(expected[0], 6);
      expect(project(lon, lat)[1]).toBeCloseTo(expected[1], 6);
    }
  });

  it("6 段で pref の外接が箱の中・一方で幅いっぱい・中央、縮尺の比が表 §3 の 2、referencePoints が箱の中", () => {
    const all = pref.features.flatMap((feature) => points(feature.geometry.coordinates));
    const projected = all.map(([lon, lat]) => project(lon, lat));
    const xs = projected.map((p) => p[0]), ys = projected.map((p) => p[1]);
    // 図の道具の外接（表 §3 の 2）
    expect([Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)].map((v) => v.toFixed(1))).toEqual(["94.2", "3.5", "670.7", "684.0"]);
    const ratio: Record<MapDisplayScale, string> = { 100: "0.785", 90: "0.912", 80: "1.038", 70: "1.069", 60: "1.069", 50: "1.069" };
    for (const scale of SCALES) {
      const view = overviewView(scale), box = frameBox(scale), e = 1e-6;
      const sx = xs.map((x) => view.scale * x + view.tx), sy = ys.map((y) => view.scale * y + view.ty);
      const [x0, x1, y0, y1] = [Math.min(...sx), Math.max(...sx), Math.min(...sy), Math.max(...sy)];
      expect(x0, `${scale}`).toBeGreaterThanOrEqual(box.x0 - e);
      expect(x1, `${scale}`).toBeLessThanOrEqual(box.x1 + e);
      expect(y0, `${scale}`).toBeGreaterThanOrEqual(box.y0 - e);
      expect(y1, `${scale}`).toBeLessThanOrEqual(box.y1 + e);
      expect(Math.abs(x1 - x0 - (box.x1 - box.x0)) < e || Math.abs(y1 - y0 - (box.y1 - box.y0)) < e, `${scale} 幅いっぱい`).toBe(true);
      expect((x0 + x1) / 2).toBeCloseTo((box.x0 + box.x1) / 2, 6);
      expect((y0 + y1) / 2).toBeCloseTo((box.y0 + box.y1) / 2, 6);
      expect((view.scale / 1.3675).toFixed(3), `${scale}`).toBe(ratio[scale]);
      for (const [lon, lat] of manifest.projection.referencePoints) {
        const [x, y] = toScreen(view, lon, lat);
        expect(x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1, `${scale} ${lon},${lat}`).toBe(true);
      }
    }
  });
});

describe("P4-MAP-T03 予測震度の塗りと区域の字（AC04）", () => {
  it("表 §2 の入力の例", () => {
    for (const scale of SCALES) {
      const out = layer(input([["622", 8], ["632", 7]], [], 0, scale), scale);
      expect(paintOf(out, "622")).toMatchObject({ layer: "forecastLocalE", token: "int-6p", hatch: false, label: null });
      expect(paintOf(out, "632")).toMatchObject({ token: "int-6m", label: null });
    }
    expect(paintOf(layer(input([["161", 5]]), 100), "161")?.label).toBeNull();
    expect(paintOf(layer(input([["161", 5]], [], 0, 90), 90), "161")?.label).toMatchObject({ text: "5弱", token: "ink-dark" });
    expect(paintOf(layer(input([["622", 4]])), "622")?.label).not.toBeNull();
    expect(paintOf(layer(input([["632", 3]])), "632")?.label).not.toBeNull();
    const strong = layer(input([["622", 4], ["632", 3]]));
    expect([paintOf(strong, "622")?.label?.text, paintOf(strong, "632")?.label]).toEqual(["4", null]);
    // 同じ段は view の面積の広い 632 が残る（外接の面積は 622 が広い）
    const same = layer(input([["622", 4], ["632", 4]]));
    expect([paintOf(same, "622")?.label, paintOf(same, "632")?.label?.text]).toEqual([null, "4"]);
    const grey = layer(input([["622", 0], ["632", -1]]));
    expect(paintOf(grey, "622")).toMatchObject({ token: "line-region", hatch: false, label: null, int7Edge: null });
    expect(paintOf(grey, "632")).toMatchObject({ token: "line-region", hatch: true, label: null });
    expect(paintOf(layer(input([["632", -2]])), "632")).toMatchObject({ token: "line-region", hatch: true, label: null });
    expect(layer(input([["622", -1], ["622", 0]])).map).toEqual([expect.objectContaining({ code: "622", hatch: false })]);
    expect(layer(input([["622", 10], ["999", 5]])).map).toEqual([]);
    expect(paintOf(layer(input([["622", 3]])), "622")?.label?.token).toBe("ink");
    expect(paintOf(layer(input([["622", 4]])), "622")?.label?.token).toBe("ink-dark");
  });

  it("入力の順を入れ替えても同じ、37_01_02 の区域の組、forecastLocalE だけ", () => {
    const xml = readFileSync(join(__dirname, "../../../test/fixtures/37_01_02_240613_VXSE43.xml"), "utf8");
    const body = xml.slice(xml.indexOf("<Body"));
    const levelOf: Record<string, number> = { "1": 1, "2": 2, "3": 3, "4": 4, "5-": 5, "5+": 6, "6-": 7, "6+": 8, "7": 9 };
    const paints: DisplayPaint[] = [...body.matchAll(/<Area><Name>[^<]*<\/Name><Code>(\d+)<\/Code>.*?<ForecastInt><From>[^<]*<\/From><To>([^<]*)<\/To>/g)].map((m) => [m[1], levelOf[m[2]]]);
    expect(paints.length).toBe(35);
    const reports = [report("a", "A"), report("b", "B", { epi: { lat: 34, lon: 135 }, name: "紀伊水道" })];
    const out = layer(input(paints, reports));
    expect(new Set(out.map.map((item) => item.code))).toEqual(new Set(paints.map(([code]) => code)));
    expect(new Set(out.map.map((item) => item.layer))).toEqual(new Set(["forecastLocalE"]));
    expect(layer(input([...paints].reverse(), [...reports].reverse()))).toEqual(out);
  });

  it("detectOnly の報は × 印・名札を出さず paints だけ塗る、6 枚とも detectOnly で 7 件目の区域は塗る", () => {
    expect(layer(input([], [report("d", "A", { detectOnly: true })]))).toEqual({ map: [], marks: [], title: null });
    const six = (["A", "B", "C", "D", "E", "F"] as const).map((letter) => report(letter, letter, { detectOnly: true }));
    const out = layer(input([["622", 5]], six, 6));
    expect(out.marks).toEqual([]);
    expect(paintOf(out, "622")?.token).toBe("int-5m");
  });

  it("全部の区域に段 4・段 5 で、字は外接の条件を満たす区域だけ、字の箱は重ならない", () => {
    const codes = [...new Set(shape.features.map((feature) => feature.properties.code))];
    for (const level of [4, 5]) for (const scale of SCALES) {
      const view = overviewView(scale);
      const out = layer(input(codes.map((code) => [code, level]), [], 0, scale), scale);
      const width = level === 4 ? 17.27 : 40.31;
      const boxes = out.map.flatMap((item) => {
        if (item.label == null) return [];
        const all = shape.features.filter((feature) => feature.properties.code === item.code).flatMap((feature) => points(feature.geometry.coordinates))
          .map(([lon, lat]) => toScreen(view, lon, lat));
        const w = Math.max(...all.map((p) => p[0])) - Math.min(...all.map((p) => p[0])), h = Math.max(...all.map((p) => p[1])) - Math.min(...all.map((p) => p[1]));
        expect(w >= width && h >= 24, `${scale} ${item.code}`).toBe(true);
        return [{ x0: item.label.x - width / 2, x1: item.label.x + width / 2, y0: item.label.y - 12, y1: item.label.y + 12 }];
      });
      if (level === 4) expect(boxes.length).toBeGreaterThan(0);
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const [a, b] = [boxes[i], boxes[j]];
        expect(a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1, `${scale} ${i} ${j}`).toBe(false);
      }
    }
    // 字の間を足した幅でだけ載る 3 つ（1 字・「1」・2 字、P4-LS-T04）
    expect(layer(input([["127", 4], ["381", 1], ["571", 5]], [], 0, 70), 70).map.map((item) => item.label?.text ?? null)).toEqual(["4", "1", "5弱"]);
  });
});

describe("P4-MAP-T04 × 印と名札（AC05）", () => {
  const letters = ["A", "B", "C", "D", "E", "F"] as const;
  it("cards と報の数で × 印の数と芯、名札と letter の札", () => {
    expect(layer(input([], [], 0)).marks).toEqual([]);
    expect(layer(input([], [report("a", "A")], 1)).marks).toMatchObject([{ id: "normal/a", token: "epicenter", kind: "eewEpicenter", letter: null, lat: 33.2, lon: 132.4 }]);
    expect(layer(input([], [report("a", "A"), report("b", "B", { epi: { lat: 40, lon: 142.5 } })], 2)).marks.map((mark) => [mark.token, mark.letter])).toEqual([["eq-a", "A"], ["eq-b", "B"]]);
    const six = letters.map((letter, i) => report(letter, letter, { epi: { lat: 30 + i * 2.5, lon: 130 + i * 2.5 } }));
    expect(layer(input([], six, 6)).marks.map((mark) => mark.token)).toEqual(["eq-a", "eq-b", "eq-c", "eq-d", "eq-e", "eq-f"]);
    // 通常の報 1 件と試験のカード 1 枚（cards 2、試験の報は入力に入らない）
    expect(layer(input([], [report("a", "A")], 2)).marks).toMatchObject([{ token: "eq-a", letter: "A" }]);
    expect(layer(input([], [report("a", "A", { name: null })], 1)).marks).toMatchObject([{ label: null }]);
    const two = layer(input([], [report("d", "A", { detectOnly: true }), report("n", "B")], 2));
    expect(two.marks).toMatchObject([{ id: "normal/n", token: "eq-b", letter: "B", label: { text: "豊後水道", training: false } }]);
  });

  it("assumed・取消・区域の一覧の無い報・訓練の報", () => {
    const assumed = layer(input([["622", 5]], [report("s", "A", { assumed: true })]));
    expect([assumed.marks, paintOf(assumed, "622")?.token]).toEqual([[], "int-5m"]);
    expect(layer(input([], [report("s", "A", { assumed: true })]))).toEqual({ map: [], marks: [], title: null });
    expect(layer(input([], [report("c", "A", { epi: null })]))).toEqual({ map: [], marks: [], title: null });
    const bare = layer(input([], [report("n", "A")]));
    expect([bare.marks.length, bare.marks[0]?.label != null, bare.title]).toEqual([1, true, "予測震度"]);
    const training = layer(input([], [report("t", "A", { training: true, id: "training/t" })]));
    expect(training).toMatchObject({ map: [], title: null, marks: [{ token: "ink-muted", letter: null, label: { training: true } }] });
    const both = layer(input([], [report("n", "A"), report("t", "B", { training: true, epi: { lat: 40, lon: 142.5 } })], 2));
    expect(both.marks).toMatchObject([{ token: "eq-a", letter: "A", label: { training: false } }, { token: "ink-muted", letter: "B", label: { training: true } }]);
    expect(both.title).toBe("予測震度");
    for (const other of [report("s", "B", { assumed: true }), report("c", "B", { epi: null })]) {
      const out = layer(input([], [report("t", "A", { training: true }), other], 2));
      expect([out.marks.map((mark) => mark.id), out.title]).toEqual([["normal/t"], null]);
    }
  });

  it("名札は列の端から 16px 内側、70%・60%・50% で columnEdges に従う", () => {
    for (const scale of [100, 80, 70, 60, 50] as const) {
      const out = layer(input([], [report("e", "A", { epi: { lat: 44, lon: 150.5 } })], 1, scale), scale);
      const label = out.marks[0].label;
      expect(label != null && label.x + 131.2 / 2 <= columns(scale).right - 16 + 1e-9, `${scale}`).toBe(true);
    }
    // 50% の択捉島南東沖: 名札は北方領土（pref の 01 にだけある島）にも掛からない
    const kuril = layer(input([], [report("k", "A", { epi: { lat: 45.4, lon: 149.8 }, name: "択捉島南東沖" })], 1, 50), 50).marks[0].label;
    expect(kuril != null && !onLand(overviewView(50), nameBox(kuril, 28.8 * 6 + 12 + 4, 41.5))).toBe(true);
    for (const [scale, right] of [[70, 1498], [60, 1556], [50, 1614]] as const) {
      expect(toScreen(overviewView(scale), 154, 44)[0]).toBeCloseTo(1626.96, 2);
      const label = layer(input([], [report("e", "A", { epi: { lat: 44, lon: 154 } })], 1, scale), scale).marks[0].label;
      expect((label?.x ?? 0) + 131.2 / 2).toBeCloseTo(right, 9);
    }
  });

  it("海の上で重なる名札は直前の下端＋8px、陸と区域の字に掛からない", () => {
    const view = overviewView(100), w = 3 + 2 + 60 + 8 + 115.2 + 8 + 3, h = 3 + 2 + 48 + 2 + 3;
    const sea = { lat: 30.5, lon: 137.5 };
    const chain = layer(input([], ["A", "B", "C"].map((letter) => report(letter, letter as Report["letter"], { epi: sea })), 3)).marks.map((mark) => mark.label);
    expect(chain.every((label) => label != null && !onLand(view, nameBox(label, w, h)))).toBe(true);
    const [a, b, c] = chain.map((label) => (label == null ? 0 : label.y));
    expect(b - h / 2).toBeCloseTo(a + h / 2 + 8, 9);
    expect(c - h / 2).toBeCloseTo(b + h / 2 + 8, 9);
    // 2 件で 1 枚目の下が陸（四国の沖の震央）: 2 枚目は陸に掛からず、1 枚目の下端から 8px 以上
    const coast = layer(input([["622", 4], ["632", 4]], [report("a", "A", { epi: { lat: 32.6, lon: 132.6 } }), report("b", "B", { epi: { lat: 32.6, lon: 132.7 } })], 2));
    const [first, second] = coast.marks.map((mark) => mark.label);
    expect(first != null && second != null).toBe(true);
    if (first == null || second == null) return;
    expect(onLand(view, nameBox(second, w, h))).toBe(false);
    expect(second.y - h / 2).toBeGreaterThanOrEqual(first.y + h / 2 + 8 - 1e-9);
    for (const item of coast.map) if (item.label != null) {
      const text = nameBox(item.label, 17.27, 24);
      for (const label of [first, second]) {
        const box = nameBox(label, w, h);
        expect(box.x0 < text.x1 && text.x0 < box.x1 && box.y0 < text.y1 && text.y0 < box.y1).toBe(false);
      }
    }
  });
});

// 受入条件（作者の答え 2027-01-01「A 画面の中へ寄せる」）
describe("P4-EMAP-T04 画面の下の端を越える名札（P4-EMAP-AC09）", () => {
  it("端から 8px 上へ上げ、× 印・陸に重ねず、ほかの名札と 8px 空ける。収まる名札は動かさない。空きが無い時も上の端へは出さない", () => {
    const at = (scale: MapDisplayScale, ...epis: readonly (readonly [number, number])[]) => {
      const n = epis.length, view = overviewView(scale), [w, h] = n === 1 ? [131.2, 41.5] : [199.2, 58];
      const out = layer(input([], epis.map(([lat, lon], i) => { const letter = (["A", "B", "C", "D", "E", "F"] as const)[i]; return report(letter, letter, { epi: { lat, lon }, name: "台湾付近" }); }), n, scale), scale);
      const boxes = out.marks.flatMap((mark) => (mark.label == null ? [] : [nameBox(mark.label, w, h)]));
      expect(boxes.length).toBe(n);
      return { view, crosses: epis.map(([lat, lon]) => { const [x, y] = toScreen(view, lon, lat); return nameBox({ x, y }, 56, 56); }), boxes };
    };
    const hit = (a: ReturnType<typeof nameBox>, b: ReturnType<typeof nameBox>, gap = 0) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 + gap - 1e-9 && b.y0 < a.y1 + gap - 1e-9;
    const taiwan = [24, 122.3] as const;
    // 100% は画面に入るので、× 印の下端＋40px のまま。80% は 1063.2 から上がる
    const full = at(100, taiwan);
    expect(full.boxes[0].y0).toBeCloseTo(full.crosses[0].y1 + 40, 9);
    expect(at(80, taiwan).boxes[0].y1).toBeCloseTo(1072, 9);
    // 南の A だけが下へ越える 2 件: 上げた A は、収まっている B を動かさず、B の × 印も隠さない（総合レビューの場面）
    const apart = at(100, [21, 137], [25.7, 137]);
    expect(apart.boxes[1].y0).toBeCloseTo(apart.crosses[1].y1 + 40, 9);
    // 最後の 2 件は、上げた B の下に、8px 空かない隙間が残る組
    for (const [i, { view, crosses, boxes }] of [at(80, taiwan), at(70, taiwan), at(80, taiwan, taiwan, taiwan), apart, at(100, [25, 137], [18, 137])].entries()) boxes.forEach((box, k) => {
      expect(box.y0 >= 0 && box.y1 <= 1080 && !crosses.some((cross) => hit(box, cross)) && !onLand(view, box), `場面 ${i} の ${k}`).toBe(true);
      expect(boxes.slice(0, k).some((other) => hit(box, other, 8)), `場面 ${i} の ${k} の間`).toBe(false);
    });
    // 本州の南の 6 件は、上の端まで探しても空きが足りない。入らない名札は下へ出たまま
    const packed = at(80, ...Array.from({ length: 6 }, () => [24, 140] as const)).boxes;
    expect([packed.every((box) => box.y0 >= 0), packed.some((box) => box.y1 > 1080)]).toEqual([true, true]);
  });
});

describe("P4-MAP-T05 札「予測震度」と震度 7 の枠（AC06）", () => {
  it("title の条件、段 9 の token、外側・内側の境", () => {
    expect(layer(input([])).title).toBeNull();
    expect(layer(input([["622", 4]])).title).toBe("予測震度");
    expect(layer(input([["622", 0]])).title).toBe("予測震度");
    expect(layer(input([], [report("a", "A")])).title).toBe("予測震度");
    const small = layer(input([["155", 9], ["622", 8]], [], 0, 80), 80);
    expect(paintOf(small, "155")).toMatchObject({ token: "int-7", int7Edge: "outside" });
    expect(paintOf(small, "622")?.int7Edge).toBeNull();
    const group = layer(input(["213", "210", "211", "212", "220", "233"].map((code) => [code, 9]), [], 0, 90), 90);
    expect(Object.fromEntries(group.map.map((item) => [item.code, item.int7Edge]))).toEqual({ 213: "inside", 210: "outside", 211: "outside", 212: "outside", 220: "outside", 233: "outside" });
  });
});

describe("P4-MAP-AC03 (5) 形の file の読み戻しの境界", () => {
  it("座標・代表点・範囲に数でない要素や余分な要素がある file と、代表点が 0 件の file は null", () => {
    const area = { type: "Feature", properties: { code: "100" }, geometry: { type: "Polygon", coordinates: [[[141, 43], [142, 43], [142, 44], [141, 43]]] } };
    const shapes = (coordinate: unknown[]) => ({ type: "FeatureCollection", features: [{ ...area, geometry: { type: "Polygon", coordinates: [[coordinate, [142, 43], [142, 44], [141, 43]]] } }] });
    expect(readShapes(shapes([141, 43]))).not.toBeNull();
    expect(readShapes(shapes([141, 43, "x"]))).toBeNull();
    const table = (anchor: unknown[], bounds: unknown[] = [141, 43, 142, 44]) => ({ schemaVersion: 1, layer: "forecastLocalE", anchors: [{ code: "100", anchor, bounds }] });
    expect(readAnchors(table([141.5, 43.5]))).not.toBeNull();
    expect(readAnchors(table([141.5, 43.5, "x"]))).toBeNull();
    expect(readAnchors(table([141.5, 43.5], [141, 43, 142, "x"]))).toBeNull();
    expect(readAnchors({ schemaVersion: 1, layer: "forecastLocalE", anchors: [] })).toBeNull();
  });
});

// P4-MRT-T04 契約境界（P4-MRT-AC01 (1)）: 県の番号と座標の範囲
describe("P4-MRT-T04 file ごとの中身の決まり", () => {
  it("本物の file を 1 か所だけ替えて読む", () => {
    type File = { features: { properties: { code: string }; geometry: { type: string; coordinates: unknown[] } }[]; anchors: { anchor: number[] }[] };
    // 最初の地物の最初の頂点（外側の輪の始まり）を替える
    const vertex = (lon: number, lat: number) => ({ features: [{ geometry }] }: File): void => { const rings = geometry.type === "Polygon" ? geometry.coordinates : geometry.coordinates[0]; if (Array.isArray(rings)) rings[0][0] = [lon, lat]; };
    const PREF = ["pref.overview", readPref] as const, AREAS = ["forecastLocalE.overview", readShapes] as const, ANCHORS = ["forecastLocalE.anchors", readAnchors] as const;
    const table: readonly (readonly [name: string, file: typeof PREF | typeof AREAS | typeof ANCHORS, change: (file: File) => void, read: boolean])[] = [
      ["陸のまま", PREF, () => {}, true],
      ["陸から 1 県を抜く", PREF, (file) => { file.features.splice(37, 1); }, false],
      ["陸の 1 県を別の県の複製に替える", PREF, (file) => { file.features[37] = file.features[36]; }, false],
      ["陸の頂点が北緯 -90 度", PREF, vertex(135, -90), false],
      ["区域の頂点が範囲の外", AREAS, vertex(0, 0), false],
      ["代表点が北緯 -90 度", ANCHORS, (file) => { file.anchors[0].anchor = [135, -90]; }, false],
      ["端 120・20", AREAS, vertex(120, 20), true], ["端 155・46", AREAS, vertex(155, 46), true],
      ["東経 119.999", AREAS, vertex(119.999, 30), false], ["東経 155.001", AREAS, vertex(155.001, 30), false],
      ["北緯 19.999", AREAS, vertex(135, 19.999), false], ["北緯 46.001", AREAS, vertex(135, 46.001), false],
      ["区域を 1 つ抜く", AREAS, (file) => { file.features.splice(0, 1); }, true],
    ];
    for (const [name, [file, read], change, want] of table) {
      const value = JSON.parse(readFileSync(join(GIS, `shapes/${file}.v1.json`), "utf8"));
      change(value);
      expect([name, read(value) != null]).toEqual([name, want]);
    }
  });
});

describe("P4-MAP-T09 表示種別×段の表（AC10）", () => {
  it("p4-map-tables.md §2 の行と MAP_KINDS が一致する", () => {
    const md = readFileSync(join(__dirname, "../../contracts/p4-map-tables.md"), "utf8");
    const section = md.slice(md.indexOf("## §2"), md.indexOf("## §3"));
    const rows = [...section.matchAll(/^\| (\d+) \|(.*)\|\s*$/gm)].map((m) => {
      const [kind, level, target, token, status, order, question] = m[2].split("|").map((cell) => cell.trim());
      const dash = (value: string) => (value === "-" ? null : value);
      return { no: Number(m[1]), kind, level, target, token: dash(token), status, order: order === "-" ? null : Number(order), question: dash(question) };
    });
    expect(rows.length).toBe(86);
    expect(MAP_KINDS).toEqual(rows);
    for (const row of MAP_KINDS) {
      if (row.status === "paint") expect(row.token, `${row.no}`).not.toBeNull();
      if (row.status === "valueOnly") expect(row.token, `${row.no}`).toBeNull();
      if (row.status === "noPaint" || row.status === "undecided") expect([row.token, row.order], `${row.no}`).toEqual([null, null]);
      expect(row.question != null, `${row.no}`).toBe(row.status === "undecided");
    }
    expect(MAP_KINDS.slice(0, 12).some((row) => row.status === "undecided")).toBe(false);
  });
});

// P4-TSL-T03 契約境界（P4-TSL-AC02 (1)(5)・AC05 (3)(6)）
describe("P4-TSL-T03 津波予報区の線の file", () => {
  type Item = { type: string; properties: { code: unknown }; geometry: { type: string; coordinates: unknown[] } };
  type LineFile = { type: string; features: Item[]; sea?: { type: string; features: Item[] } };
  const load = (): LineFile => JSON.parse(readFileSync(join(GIS, "shapes/tsunamiArea.overview.v1.json"), "utf8"));

  it("66 予報区の線ができ、点を省かない。線は 1 つでも合わなければ file ごと読めず、sea は合わない予報区だけ切り抜きの形が無い", () => {
    const file = load(), view = overviewView(100), lines = required(readLines(file)), paths = linePaths(lines, view);
    const table: { tsunamiArea: { code: string }[] } = JSON.parse(readFileSync(join(GIS, "known-codes.v1.json"), "utf8"));
    const all = table.tsunamiArea.map((area) => area.code).sort(), cutsOf = (value: unknown) => shapePaths(required(readLines(value)).sea, view).map((item) => item.code).sort();
    expect([all.length, [...paths.keys()].sort(), cutsOf(file)]).toEqual([66, all, all]);
    for (const [code, d] of paths) {
      const want = file.features.filter((item) => item.properties.code === code).flatMap((item) => points(item.geometry.coordinates)).map(([lon, lat]) => toScreen(view, lon, lat));
      const have = d.split(/[ML]/).filter(Boolean).map((text) => text.split(" ").map(Number));
      expect([code, have.length]).toEqual([code, want.length]);
      expect(have.every(([x, y], i) => Math.abs(x - want[i][0]) < 0.006 && Math.abs(y - want[i][1]) < 0.006), code).toBe(true);
    }

    const line = [[137, 37], [137.1, 37.1]], good: Item = { type: "Feature", properties: { code: "360" }, geometry: { type: "LineString", coordinates: line } };
    const withItem = (extra: object) => readLines({ ...file, features: [...file.features, { ...good, ...extra }] });
    expect(withItem({})).not.toBeNull();
    const broken: readonly object[] = [{ geometry: { type: "Polygon", coordinates: [[...line, [137, 37.1], [137, 37]]] } }, { geometry: { type: "LineString", coordinates: [[137, 37]] } }, { geometry: { type: "MultiLineString", coordinates: [line, [[137, 37]]] } },
      { geometry: { type: "LineString", coordinates: [[137, 37], [137.1, "37.1"]] } }, { geometry: { type: "LineString", coordinates: [[137, 37], [137, 46.1]] } }, { geometry: { type: "MultiLineString", coordinates: [] } }, { properties: { code: 360 } }];
    for (const extra of broken) expect([JSON.stringify(extra), withItem(extra)]).toEqual([JSON.stringify(extra), null]);

    // sea の不備では、線は 66 予報区とも読める
    const bare = load(), ibaraki = load(), at = ibaraki.sea?.features.findIndex((item) => item.properties.code === "300") ?? -1;
    delete bare.sea;
    ibaraki.sea!.features[at].geometry = { type: "Polygon", coordinates: [[[141, 36], [156, 36], [156, 37], [141, 36]]] };
    for (const [value, cuts] of [[bare, []], [ibaraki, all.filter((code) => code !== "300")]] as const)
      expect([linePaths(required(readLines(value)), view).size, cutsOf(value)]).toEqual([66, cuts]);
  });
});
