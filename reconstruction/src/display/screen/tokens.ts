// P4-DISPLAY-SHELL-001（S0）配置と色の宣言値。px と色はここだけに書く（P4-DS-AC04）。
// layout.ts・frame.ts・main.ts はここから読み、main.ts が起動の時に 1 回だけ CSS の変数へ入れる（P4-DS-AC01 (5)）。
// 値の出どころは表 p4-display-shell-tables.md の §1。

const LAYOUT = {
  screen: { w: 1920, h: 1080 }, // 下の列・時計・緊急地震速報の場所と高さは、表示スケール 100% の値。ほかは layout.ts の extraOf が足す（P4-DISPLAY-SCALE-001）
  edge: 40,
  gap: 17,
  left: { x: 40, w: 540, top: 40, usable: 903 },
  right: { x: 1340, w: 540, top: 40, h: 1000 },
  clock: { w: 540, h: 80, x: 40, y: 960, sixX: 824, sixW: 272 },
  status: { centerX: 960, top: 40, gap: 16, one: 48, two: 88, alert: 80, line: 40, pad: 8, lead: 18, names: 420, char: 30, dot: 15, fold: 720, foldLeft: { 100: 560, 90: 560, 80: 600, 70: null, 60: null, 50: null } }, // fold は津波の線を引けない時の行を折る境の幅（P4-TSL-D-ROW-FOLD）。foldLeft は、行を左へ寄せている間に折る境の幅を表示スケールごとに（P4-DSC-D-STATUS-FOLD）。gap・one・two・alert は状態の行の間、1 行の字と 2 行に折った字と赤い 1 行の高さ（P4-SN-AC04）。line から後ろは分野の行の、1 段の高さ、上下の内側の和、状態の字と名前の間、名前の 1 段の幅の上限、折る所を決める字と「・」の幅（P4-DR-AC02 (4)・AC03）。高さと幅は仮の値で、Pi の画面で決め直す
  // ページの表示の行（右の列はこの 2 つの和をそのカードの高さに数える。表 §4.4 の c）
  pageMarkRow: 37.5,
  pageMarkGap: 8,
  dots: { on: 16, off: 12, line: 2, gap: 12 }, resume: { x: 247.4, y: 1.25 }, gear: { x: 1635.1, y: 1.25, size: 37.5, icon: 28 }, settings: { x: 1460, y: 40, w: 428, line: 4, padX: 20, padTop: 12, padBottom: 18, head: 64, name: 40, gap: 6, lift: 10, source: 24, word: 28 }, // resume は「地震の送りを再開」の場所（P4-SC2-AC03 (3)）。gear は設定を開く歯車の、表示スケール 100% の場所と大きさ。settings は設定の枠で、表示スケールで縮めない（P4-SET-AC04 (1)・AC05 (1)）。内側の間は見本の図の値
  shift: 96, nameBox: { w: 64, radius: 3, blank: 10 }, // 覆われて暗いカードの縦書きの名前の箱（P4-CVN-AC02、DS-LAYER-34・35）: 幅、角、半角の空白の送り。間・内側・枠・字は space・card の値
  // 暗くする値（DS-LAYER-33、P4-DS3-AC03）。明るさを下げ、面は不透明のまま
  dim: 0.45, letterSpacing: -0.04, // 字の間（em、DS-TYPE-17）。CSS と字の幅の計算の両方がここを読む。片方だけ変わると、描いた行が欄からずれる（P4-LS-AC01）
  eew: { one: { h: 1000 }, two: { h: 492, gap: 16 }, small: { h: 322, tops: [40, 379, 718] } },
  card: { border: 2, radius: 4, chipRadius: 3, text: 30, headText: 40, divider: 2 }, // chipRadius は震度の小さい箱と、地震のカードの札の角（DS-SIZE-14）
  // DS の間の値（DS-SIZE-10〜12）。行の左右の内側 s5、見出しの行の間 s4、行の区切りの下の内側 s3、状態の札の内側 s3
  space: { s2: 8, s3: 12, s4: 16, s5: 24 },
  clockText: { date: 30, time: 56, sec: 28, gap: 18, padTop: 6 },
  // 件数の箱（DS-LAYOUT-31・DS-CSS-26）: 1 桁の幅、1 桁増えるごとの幅（Mac の Chrome の実測 2 点からの仮の式、P4-EEW2 表 §7）、時計との間、高さ、左右の内側
  more: { w: 350.4, digit: 22.8, gap: 17, h: 80, pad: 14 },
  // 緊急地震速報のカード（P4-EEW2-AC08〜AC11、DS-CSS-03・04・08・09・11・27・28）。行の高さは字の大きさ×1.25 と札の高さで、行の間は行の高さに入れる。
  // 上下の内側は枠の 4px を足した値（枠は内側の outline で引くので行の高さの和がカードの高さ）。取消の小さい形は短い字の組で 259.5、長い組で 297（DS-EEWS-19）
  eewCard: {
    // row は行の中の間（DS-CSS-08、bundle.css:63 の .fx-eew-row）
    line: 4, padX: 22, row: 10,
    // 大カード（DS-CSS-08、EewCard の preview）: 行の間 space-3、見出し 42px、第N報 34px（serial）、震源 36px、M と深さ 32px（sub）、地域と場所 40px の行、札と地域の間 20px（preview:7）
    big: { top: 22, bottom: 24, gap: 12, head: 52.5, serial: 42.5, text: 37.5, place: 50, hypo: 45, sub: 40, maxGap: 20 },
    // 小さいカード（DS-CSS-09）: 地域と最大予測震度のみの報の場所の文は 34px の行（region、DS-EEWS-06・07）。list は、2 件の形で発表時刻を上の行へ移した時の、一覧の下の空き（外枠の下端から。P4-ETL-D-BOTTOM）
    small: { top: 16, bottom: 16, list: 14, gap: 10, twoGap: 8, head: 48, text: 37.5, region: 42.5 },
    // 区域の行（DS-EEWS-10・DS-EEW-26）: 字の 1 行、2 件のカードの行の間（大カードは big.gap）、到達予想時刻の列の幅（いちばん広い「00:00:00」の 145.77px が入る。字の間を替えたら量り直す、P4-EEWC-AC06）
    area: { text: 37.5, gap: 8, time: 146 },
    // 発表時刻（DS-CSS-09: 右 22px・下 10px に 24px）。大きい形の取消のカードの 2 つの時刻は大カードの字 30px の行（big。DS に見本が無く、図の高さ 310px と合う読み、DS-EEWS-23）。w は、M と深さの行の右に置く時の欄の幅（24px の「00:00:00 発表」が入る。P4-ETL-AC01）
    at: { line: 30, bottom: 10, big: 37.5, w: 170 },
    // 区切り線（bundle.css の .fx-rule）: 線と線の下の内側（大カード space-3、小さいカード space-2）。取消のカードの震源と元の報の時刻の間は .fx-quake-body の space-1
    rule: { line: 2, big: 12, small: 8 }, stack: 4,
    font: { head: 42, smallHead: 30, body: 30, region: 40, smallRegion: 34, hypo: 36, sub: 32, time: 24, train: 30 },
    // 札（DS-CSS-03・04、DS-INT-09〜11）: 大きさ、字、「以上」の 2 段の字、震度 7 の縁。small の「以上」の札は 72×60（tall）で 30px・22px（DS-INT-10）。
    // xs は 2 件のカードの一覧の札（bundle.css:20、字と縁は small と同じ）。gap は札と字の列の間（小さいカードの最大予測震度の行 16px〔EewCardSmall の preview:14〕、取消の行 space-4）
    chip: {
      large: { w: 220, h: 140, text: 100, top: 84, over: 40, edge: 10 }, mid: { w: 96, h: 72, text: 48, top: 40, over: 22, edge: 6 },
      small: { w: 72, h: 44, tall: 60, text: 30, top: 30, over: 22, edge: 4 }, xs: { w: 64, h: 40 }, cancel: 32, pending: 30, dash: 3, border: 2, gap: 16,
    },
    letter: { w: 60, h: 48, gap: 12, shape: { a: "inset(2px 8px round 3px)", b: "circle(23px at 30px 24px)", c: 'path("M26.69 3.76A4 4 0 0 1 33.31 3.76L58.31 40.76A4 4 0 0 1 55 47H5A4 4 0 0 1 1.69 40.76Z")', d: "polygon(30px 0, 59px 24px, 30px 48px, 1px 24px)", e: "polygon(30px 1px, 54px 18.5px, 45px 46px, 15px 46px, 6px 18.5px)", f: 'path("M5 1H55A4 4 0 0 1 58.31 7.24L33.31 44.24A4 4 0 0 1 26.69 44.24L1.69 7.24A4 4 0 0 1 5 1Z")' }, pad: { c: 10, e: 2, f: 10 } }, train: { pad: 12, radius: 6 }, unknown: { tight: 4 }, low: { bottom: 12 }, home: { line: 6, gap: 14, two: 7, small: 10, over: 3.5 }, // home は「設定した地域」の欄（P4-EHR-D-GAP、仮の値）: 大カードの 2 行の間と、札・名前・時刻の間、2 件と 3 件以上の欄の前後の間、札が「以上」の時の前後の間。 letter の shape は A〜F の図形（DS の見本の 60×48 の座標。c と f は三角を線 8 で丸めた外形）、pad は字を見本の高さへ寄せる内側（c・e は上、f は下）。unknown は区域不明の印の、2 桁以上の字の左右の内側（P4-EUA-AC03）。low は列へ下ろした取消のカードの下の内側（P4-CCD-AC02 (4)）
  }, quakeCard: { head: 90, padY: 18, name: 32, nameLine: 40, cname: 30, line: 37.5, chip: 38, stack: 4, badge: 48, badgeGap: 8, subhead: 45.5, time: 101, lit: { x: 14, y: 5 } }, tsunamiCard: { frame: 4, band: 54, box: 96, bar: 24, edge: 3, gap: 8, wide: 16, train: 10, boxText: 36, num: { xl: 44, l: 38, m: 34, s: 30 }, day: 155, days: 177 }, warningCard: { pref: 60.5, prefText: 34, prefLine: 42.5, gap: 6, radius: 3, edge: 2, level: { w: 130, h: 48, gap: 14 }, river: { w: 118, gap: 8 } }, rainCard: { amount: 190, time: 94, gap: 16, drill: 36 }, homeCard: { top: 20, title: 50, rule: 22, kind: 36, kindLine: 45, none: 26, sea: 47.5, eta: 38 }, // homeCard は設定した地域のカード（P4-HOME-AREA-CARD-001、仮の値）: 見出しの上の間と 1 行、区切り線の行、警報の名前の字と 1 行、「レベルなし」の字（DS-WARN-35）、津波の行の札の高さ、到達予想の字の行。tsunamiCard は津波のカード（P4-TSUNAMI-CARD-001 の表 §2、仮の値）。縦の間と行の高さは space と quakeCard の値を使い、ここには持たない。frame は枠、band は見出しの帯、box・bar は高さの箱と太い線の幅、edge は観測の箱の枠、gap・wide・train は横の間、num は固定の 2 段の数字、day・days は 1 桁・2 桁の日が付いた時刻に空ける幅。quakeCard は地震 24時間のカード（P4-QUAKE-CARD-001 の表 §2、DS-CSS-03・06・18・21）。name は震源の字、cname は圧縮の形の震源の字、chip は箱の段の字、badge は津波と長周期の表示の高さ、time は圧縮の形で時刻に空ける幅（量った最大 100.48 の切り上げ）、lit は新着の背景を行の外へ広げる左右と上下（DS-PAGE-27、仮の値）
  // P4-MAP-001 の地図の値（表 p4-map-tables.md §3。図の道具の値で、Pi の段で決め直す）。全体図の箱は列の端から pad だけ内側（§3 の 1）
  map: {
    // 県境 pref は陸の形で切り抜くので、海岸はその半分の 1px になる（§3 の 3）
    pad: 20, pref: 2, region: 1, tsunami: { major: 8, warning: 4, advisory: 4, dark: 1, inland: 1, on: 3000, off: 500 }, // 津波の線の太さと暗い線の太さ、津波警報・津波注意報の線のうち陸の側に置く幅、点灯と消灯の ms（P4-TSL-AC02 (2)(3)・AC10 (1)。Pi の段 2 で決め直せる）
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
  "ground-sea": "#0c1028", land: "#2c313d", line: "#b1b7c8", surface: "#141723", "surface-edge": "#3b4152", divider: "#2c313d",
  ink: "#e9ebf1", "ink-muted": "#acb2c0", "ink-dark": "#000000", "ink-clock": "#cacdd7",
  lv5: "#0c000c", lv4: "#ac2bc4", lv3: "#f54635", lv2: "#fbc629",
  "int-7": "#c01c92", "int-7-edge": "#ffd84a", "int-6p": "#cc1447", "int-6m": "#f33820", "int-5p": "#f88207", "int-5m": "#feb510",
  "int-4": "#f4e386", "int-3": "#2c62d5", "int-2": "#4a9bcb", "int-1": "#d8dce7",
  "tsunami-major": "#d363fb", "tsunami-warning": "#ff755c", "tsunami-advisory": "#f9db38", "volcano-5": "#d363fb", "volcano-4": "#ee3018", "volcano-3": "#ffa51f", "volcano-2": "#f7ea5a", // 地図の火山の印の色（p4-map-tables.md の 56〜59、P4-VCC-D-COLOR）
  epicenter: "#ff1744", cancel: "#cc79a7",
  "eq-a": "#ffffff", "eq-b": "#2ec4b6", "eq-c": "#ff9ad5", "eq-d": "#a4e057", "eq-e": "#a698ff", "eq-f": "#c08a5a",
  alert: "#f33820", "eew-forecast": "#d9b400", "line-region": "#737a8c", "open-edge": "#309564",
} as const;

// ShellText の token から class への固定表。表に無い token には class を付けない（P2-A9-AC08、P4-DS-AC09 (1)）。
// 各カードの契約が自分の token をここへ足す。S0 は DS-CSS-02 のカードの枠が使う 6 つだけ。
const TOKEN_CLASS: Readonly<Record<string, string>> = {
  ink: "t-ink", "ink-muted": "t-ink-muted",
  // 見出しの行・行の区切り（行の class）と、見出しの字・補足の字（DS-CSS-02、AC13 (3)）
  "row-head": "r-head", "row-divider": "r-divider", "text-head": "t-head", "text-sub": "t-sub",
  // 緊急地震速報のカード（P4-EEW2-AC08）。カードの枠は大（fx-eew）・小（fx-eewc）と報の区分、行と字は eew-cards.ts の鍵
  ...Object.fromEntries((["big", "small"] as const).flatMap((size) => ([["", ""], ["-forecast", " is-forecast"], ["-train", " is-train"], ["-cancel", " is-cancel"]] as const)
    .map(([kind, modifier]) => [`eew-${size}${kind}`, `${size === "big" ? "fx-eew" : "fx-eewc"}${modifier}`]))),
  "eew-pad": "fx-eew-pad", "eew-head": "fx-eew-head", "eew-labelrow": "fx-eew-labelrow", "eew-maxrow": "fx-eew-maxrow", "eew-line": "fx-eew-line", "eew-listhead": "fx-eew-listhead",
  "eew-area": "fx-eew-arearow", "eew-home": "fx-eew-home", "eew-home-main": "fx-eew-home is-main", "eew-cancelrow": "fx-eew-cancelrow", "eew-rule": "fx-rule", "eew-text": "fx-eew-text", "eew-at": "fx-eewc-at", "eew-times": "fx-eew-times", "chip-low-cancel": "fx-int is-cancel is-low", "eew-foot": "fx-eew-foot",
  "eew-title": "fx-eew-title", "eew-title-big": "fx-eew-title is-big", "eew-serial": "fx-eewc-b", "eew-serial-big": "fx-eewc-b is-big", "eew-cardhead": "fx-eew-cardhead", "eew-label": "fx-eewc-label", "eew-bold": "fx-eewc-b",
  "eew-region": "fx-eew-area", "eew-region-small": "fx-eewc-area", "eew-place": "fx-eew-place", "eew-hypo-big": "fx-eew-hypo", "eew-sub-big": "fx-eew-sub", "eew-time": "fx-eewc-time", "eew-time-big": "fx-eewc-time is-big",
  "eew-train": "fx-eew-train", "eew-unknown": "fx-int is-pending fx-eew-unknown", "eew-unknown-tight": "fx-int is-pending fx-eew-unknown is-tight", "eew-unknown-bare": "fx-int is-pending fx-eew-unknown is-bare", "eew-cd": "fx-eew-cd", "eew-name": "fx-eew-name", "eew-col": "fx-eew-col", "eew-stack": "fx-eew-stack", "eew-stack-train": "fx-eew-stack fx-eew-trainstack",
  "eew-dots": "fx-eew-dots", "eew-dot": "dot", "eew-dot-on": "dot on", "chip-top": "fx-int-top", "chip-over": "fx-int-over",
  ...Object.fromEntries((["a", "b", "c", "d", "e", "f"] as const).map((letter) => [`eq-${letter}`, `fx-eq eq-${letter}`])),
  // 震度の札（DS-CSS-03・04）: 大きさ × 段・破線・0 ちょうど・訓練・取消
  ...Object.fromEntries((["large", "mid", "small", "xs"] as const).flatMap((size) => ["i1", "i2", "i3", "i4", "i5m", "i5p", "i6m", "i6p", "i7", "pending", "zero", "train", "cancel", "far"]
    .map((kind) => [`chip-${size}-${kind}`, `fx-int is-${size} ${kind.startsWith("i") ? kind : `is-${kind}`}`]))),
  // 上の中央の状態の行（P4-SN-AC04 (3)）: 目立たせる白い行と、控えめな灰色の行。赤い 1 行と、その訓練・試験の形（P4-SN-AC05 (3)）
  "status-strong": "is-strong", "status-quiet": "is-quiet", "status-alert": "is-alert", "status-drill": "is-drill", "status-domains": "is-quiet is-domains", "status-names": "is-names", // 後ろの 2 つは分野の行と、その名前の束（P4-DR-AC03）
  // 地震 24時間のカード（P4-QUAKE-CARD-001）。行は 1 件ごとに、日付の区切り・小見出し・線・震度の箱・右の束の順
  "name-digits": "fx-namebox-digits", "quake-card": "fx-quakes", "quake-head": "r-head fx-quake-head", "quake-row": "fx-quake-row", "quake-row-lit": "fx-quake-row is-lit", "quake-arrived": "fx-quake-arrived", "quake-day": "fx-quake-day", "quake-subhead": "fx-quake-subhead", "quake-line": "fx-quake-line", "quake-gap": "fx-quake-gap",
  "quake-cancel": "fx-quake-cancel", "quake-body": "fx-quake-body", "quake-body-drop": "fx-quake-body is-drop", "quake-name": "fx-quake-name", "quake-cname": "fx-quake-name is-small", "quake-sub": "fx-quake-sub", "quake-time": "fx-quake-time",
  "quake-badge": "fx-quake-badge", "quake-badge-pending": "fx-quake-badge is-pending", "quake-badge-plain": "fx-quake-badge is-plain", "quake-badge-train": "fx-quake-badge is-train", "quake-badge-pending-train": "fx-quake-badge is-pending is-train",
  ...Object.fromEntries([1, 2, 3, 4].map((level) => [`quake-badge-lg${level}`, `fx-quake-badge lg${level}`])),
  // 津波のカード（P4-TSUNAMI-CARD-001）。色は区分の token の名を is- の後ろに付けた class が持つ。訓練・試験と若干の海面変動は ink-muted
  ...Object.fromEntries(["tsunami-major", "tsunami-warning", "tsunami-advisory", "ink-muted", "ink"].flatMap((tone) => ["card", "head", "sub", "box", "bar", "num-xl", "num-l", "num-m", "num-s"].map((part) => [`tsunami-${part}-${tone}`, `fx-tsunami-${part.replace("-", " is-")} is-${tone}`]))),
  ...Object.fromEntries(["title", "when", "page", "train", "fixed", "names", "split", "rule", "line", "strong", "group", "areas", "name", "beside", "at", "word", "box-l", "box-s", "box-open", "open-m", "open-s", "foot", "low"].map((part) => [`tsunami-${part}`, `fx-tsunami-${part}`])), "tsunami-name-next": "fx-tsunami-name is-next",
  ...Object.fromEntries(["name", "name-next", "beside", "at"].map((part) => [`tsunami-${part}-lit`, `fx-tsunami-${part.replace("-", " is-")} is-lit`])), // 新着の区域（P4-TSA-AC06）
  // 設定した地域のカード（P4-HOME-AREA-CARD-001）。津波の札の色は、津波のカードと同じ class が持つ
  ...Object.fromEntries(["card", "head", "meta", "rule", "row", "eta", "time", "kind", "set", "strong", "lines", "tag"].map((part) => [`home-${part}`, part === "card" ? "fx-home" : `fx-home-${part}`])),
  ...Object.fromEntries(["lv2", "lv3", "lv4", "lv5"].map((kind) => [`home-tag-${kind}`, `fx-home-tag ${kind}`])), ...Object.fromEntries(["tsunami-major", "tsunami-warning", "tsunami-advisory"].map((tone) => [`home-sea-${tone}`, `fx-home-sea is-${tone}`])),
  // 気象と土砂災害の警報のカード（P4-WARNING-CARD-001、DS-CSS-05・17・20）
  "warn-card": "fx-warns", "warn-head": "r-head fx-warn-head", "warn-title": "fx-warn-title", "warn-level": "fx-warn-level", "warn-row": "fx-warn-row", "warn-row-lit": "fx-warn-row is-lit", "warn-pref": "fx-warn-pref", "warn-line": "fx-warn-line", "warn-first": "fx-warn-line is-first",
  "river-title": "fx-warn-title is-river", "warn-bold": "fx-warn-bold", ...Object.fromEntries(["lv3", "lv4", "lv5"].map((level) => [`river-level-${level}`, `fx-warn-level is-river ${level}`])), // 川のカードの見出しの表示と、太字（P4-RIVER-CARD-001）
  "rain-drill": "fx-warn-title is-drill", "rain-line": "fx-warn-line is-rain", "rain-first": "fx-warn-line is-rain is-first", "rain-amount": "fx-rain-amount", "rain-place": "fx-rain-place", "rain-time": "fx-rain-time", // 大雨のカードの訓練・試験の見出しと、3 つの欄（P4-HEAVY-RAIN-CARD-001）
  "volcano-head": "fx-volcano-head", "volcano-sub": "fx-warn-pref fx-volcano-sub", "volcano-name": "fx-warn-line is-first fx-volcano-name", ...Object.fromEntries([5, 4, 3, 2].map((level) => [`volcano-level-${level}`, `fx-volcano-level is-${level}`])), // 噴火警報のカード（P4-VOLCANO-CARD-001）
  "warn-tag": "fx-warn-tag", ...Object.fromEntries(["lv3", "lv4", "lv5", "train"].map((kind) => [`warn-tag-${kind}`, `fx-warn-tag ${kind === "train" ? "is-train" : kind}`])),
};

// 予測の地図の区域の境の線の色（P4-COLOR-D-EDGE-TABLE、表 p4-display-color-tables.md §2）。塗りの色から計算しない（相対輝度 0.24 の境で丸めにより向きが変わるため）。
// 鍵は塗りの token。並びは軽い段から重い段の順で、main.ts はこの順に区域を重ね、違う段の境に重い段の線を残す（DS-MAP-104）
const REGION_LINE: Readonly<Record<string, string>> = {
  "line-region": "#999eac", "int-1": "#9c9ea6", "int-2": "#357092", "int-3": "#688ede", "int-4": "#b0a360",
  "int-5m": "#b7820c", "int-5p": "#b35e05", "int-6m": "#f07163", "int-6p": "#d5597d", "int-7": "#cd5eb0",
};

export { COLORS, LAYOUT, REGION_LINE, TOKEN_CLASS };
