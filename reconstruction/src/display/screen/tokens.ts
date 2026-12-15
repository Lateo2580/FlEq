// P4-DISPLAY-SHELL-001（S0）配置と色の宣言値。px と色はここだけに書く（P4-DS-AC04）。
// layout.ts・frame.ts・main.ts はここから読み、main.ts が起動の時に 1 回だけ CSS の変数へ入れる（P4-DS-AC01 (5)）。
// 値の出どころは表 p4-display-shell-tables.md の §1。

const LAYOUT = {
  screen: { w: 1920, h: 1080 },
  edge: 40,
  gap: 17,
  left: { x: 40, w: 540, top: 40, usable: 903 },
  right: { x: 1340, w: 540, top: 40, h: 1000 },
  clock: { w: 540, h: 80, x: 40, y: 960, sixX: 824, sixW: 272 },
  status: { centerX: 960, top: 40 },
  // ページの表示の行（右の列はこの 2 つの和をそのカードの高さに数える。表 §4.4 の c）
  pageMarkRow: 37.5,
  pageMarkGap: 8,
  dots: { on: 16, off: 12, line: 2, gap: 12 },
  shift: 96,
  // 暗くする値（DS-LAYER-33、P4-DS3-AC03）。明るさを下げ、面は不透明のまま
  dim: 0.45,
  eew: { one: { h: 1000 }, two: { h: 492, gap: 16 }, small: { h: 322, tops: [40, 379, 718] } },
  card: { border: 2, radius: 4, text: 30, headText: 40, divider: 2 },
  // DS の間の値（DS-SIZE-10〜12）。行の左右の内側 s5、見出しの行の間 s4、行の区切りの下の内側 s3、状態の札の内側 s3
  space: { s2: 8, s3: 12, s4: 16, s5: 24 },
  clockText: { date: 30, time: 56, sec: 28, gap: 18, padTop: 6 },
  // P4-MAP-001 の地図の値（表 p4-map-tables.md §3。図の道具の値で、Pi の段で決め直す）。全体図の箱は列の端から pad だけ内側（§3 の 1）
  map: {
    // 県境 pref は陸の形で切り抜くので、海岸はその半分の 1px になる（§3 の 3）
    pad: 20, pref: 2, region: 1,
    // 震度 7 の枠（§3 の 4）。small は外接の短い辺がこれ未満の区域を外側にする境（P4-MAP-D-INT7-OUTSIDE）
    int7: { edge: 2, line: 1, small: 30 },
    hatch: { line: 2, gap: 6 },
    // 区域の字（§3 の 8）。字の幅は図の道具の実測（「1」、ほかの 1 字、2 字）
    glyph: { size: 24, one: 15.13, digit: 18.23, pair: 42.23 },
    // × 印（§3 の 5、DS-MAP-54 の図の値）: 箱、腕の太さ、縁の太さ
    mark: { box: 56, ring: 24, halo: 18, core: 10 },
    // 名札（§3 の 6）。eq の札は地震の札 fx-eq（DS-CSS-11）の大きさを仮に当てた
    name: { text: 30, line: 37.5, border: 2, pad: 6, below: 40, gap: 8, column: 16, link: 2,
      eq: { border: 3, chip: 60, chipH: 48, gap: 8, top: 2, right: 8, bottom: 2, left: 2 }, training: { chip: 84, gap: 8, right: 12 } },
    // 札「予測震度」を状態の札の下へずらす間（§3 の 7）
    title: { below: 16 },
  },
} as const;

const COLORS = {
  "ground-sea": "#0c1028", land: "#313133", line: "#b0b8bf", surface: "#141723", "surface-edge": "#3d414f", divider: "#313133",
  ink: "#e8ecef", "ink-muted": "#aab3bb", "ink-dark": "#000000", "ink-clock": "#c9ced3",
  lv5: "#0c000c", lv4: "#aa00aa", lv3: "#ff2800", lv2: "#f2e700",
  "int-7": "#b40068", "int-7-edge": "#ffe600", "int-6p": "#a50021", "int-6m": "#ff2800", "int-5p": "#ff9900", "int-5m": "#ffe600",
  "int-4": "#fae696", "int-3": "#0041ff", "int-2": "#00aaff", "int-1": "#f2f2ff",
  "tsunami-major": "#c800ff", "tsunami-warning": "#ff2800", "tsunami-advisory": "#faf500",
  epicenter: "#ff1744", cancel: "#cc79a7",
  "eq-a": "#ffffff", "eq-b": "#2ec4b6", "eq-c": "#ff9ad5", "eq-d": "#a4e057", "eq-e": "#a698ff", "eq-f": "#c08a5a",
  alert: "#ff2800", "eew-forecast": "#d9b400", "line-region": "#767b80",
} as const;

// ShellText の token から class への固定表。表に無い token には class を付けない（P2-A9-AC08、P4-DS-AC09 (1)）。
// 各カードの契約が自分の token をここへ足す。S0 は DS-CSS-02 のカードの枠が使う 6 つだけ。
const TOKEN_CLASS: Readonly<Record<string, string>> = {
  ink: "t-ink", "ink-muted": "t-ink-muted",
  // 見出しの行・行の区切り（行の class）と、見出しの字・補足の字（DS-CSS-02、AC13 (3)）
  "row-head": "r-head", "row-divider": "r-divider", "text-head": "t-head", "text-sub": "t-sub",
};

export { COLORS, LAYOUT, TOKEN_CLASS };
