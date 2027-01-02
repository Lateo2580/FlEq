// P4-SETTINGS-REGION-001 発注 2: 設定の枠に出す字と、出典の字。描く・押す・送るのは main.ts

import type { ShellClientState } from "../../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot } from "../../../contracts/p4-display-wire.types";
import { scaleOf } from "./layout.js";

// 画面から変えてよい項目（P4-SET-AC05 (2)）。key と value は設定の file の名前と値、now は届いた値から読む今の値
type Setting = Readonly<{ key: string; title: string; now: (snapshot: DisplayWireSnapshot | null) => number | boolean; choices: readonly (readonly [value: number | boolean, text: string])[] }>;
const SETTINGS: readonly Setting[] = [
  { key: "displayScale", title: "カードと時計の大きさ", now: scaleOf, choices: [[100, "100%"], [90, "90%"], [80, "80%"], [70, "70%"], [60, "60%"], [50, "50%"]] },
  { key: "tsunamiBlink", title: "津波の線", now: (snapshot) => snapshot?.host?.tsunamiBlink !== false, choices: [[true, "点滅させる"], [false, "点いたまま"]] },
];
const SETTING_WORDS = { saving: "保存しています", refused: "保存できませんでした", unknown: "保存できたか確かめられません" } as const; // P4-SET-AC05 (5)。枠の幅に 1 行で入る字の大きさは index.html の .fx-set-word（P4-SHA-AC04）
const IDLE_TICKS = 600; // 押す操作が無いまま閉じるまでの、1 秒ごとの処理の回数（P4-SET-AC04 (5)）

// 地図の出典（P4-SET-AC05 (6)）。画面が形を読む file の、manifest の attribution と sourceNotice。字が合う事は試験が見る
const MAP_SOURCES: readonly string[] = [
  ...["地震情報／都道府県等", "地震情報／細分区域", "津波予報区"].map((name) => `出典：気象庁ホームページ（https://www.data.jma.go.jp/developer/gis.html）の「${name}」を加工して作成。加工：FlEq`),
  "この地図の作成に当たっては、国土地理院長の承認を得て、同院発行の数値地図25000（空間データ基盤）、数値地図（国土基本情報）、電子国土基本図（地図情報）を使用した。\n（承認番号　平30情使 第401号・令２情使 第125号・令３情使 第90号・令３情使 第123号・令３情使 第648号・令４情使 第437号・令５情使 第71号・令６情使 第382号・令７情使 第395号）",
];

// 歯車の形（24×24 の座標）
const GEAR = "M10.3 2.5h3.4l.5 2.7 1.9.8 2.3-1.6 2.4 2.4-1.6 2.3.8 1.9 2.7.5v3.4l-2.7.5-.8 1.9 1.6 2.3-2.4 2.4-2.3-1.6-1.9.8-.5 2.7h-3.4l-.5-2.7-1.9-.8-2.3 1.6-2.4-2.4 1.6-2.3-.8-1.9-2.7-.5v-3.4l2.7-.5.8-1.9-1.6-2.3 2.4-2.4 2.3 1.6 1.9-.8z";

// 設定を開いてよいか（P4-SET-AC04 (3)(3c)）。届いた並びだけで決める。描けたカードで決めると、作れなかった緊急地震速報の間も枠が残る。client.ts は中身を確かめていないので、並びでない値は「カードが在る」に数える
function canSet({ snapshot, unsupported }: ShellClientState): boolean {
  const cards: unknown = snapshot?.current.eew.wire?.cards;
  return !unsupported && Array.isArray(cards) && cards.length === 0;
}

export { canSet, GEAR, IDLE_TICKS, MAP_SOURCES, SETTING_WORDS, SETTINGS };
