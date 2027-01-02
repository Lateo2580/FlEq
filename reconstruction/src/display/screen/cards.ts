// P4-DISPLAY-SHELL-001（S0）カードの登録。各カードの契約がこの配列へ 1 行ずつ足す（計画 §2.1）。S0 は 0 本。
// max はその source が返すカードの最大の枚数（列のカードの数の上限 K は max の和、P4-DS-D-CARD-BOUND）。title は作れなかった時の 1 行に出す名前（P4-SCF-AC04）。
import type { ShellCardEntry } from "../../../contracts/p4-display-shell.types"; import { eewCards } from "./eew-cards.js"; import { homeCards } from "./home-card.js"; import { quakeCards } from "./quake-cards.js"; import { tsunamiCards } from "./tsunami-cards.js"; import { warningCards } from "./warning-cards.js"; import { riverCards } from "./river-cards.js"; import { rainCards } from "./rain-cards.js"; import { volcanoCards } from "./volcano-cards.js";

const CARD_SOURCES: readonly ShellCardEntry[] = [{ source: eewCards, max: 6, title: "緊急地震速報" }, { source: homeCards, max: 2, title: "設定した地域" }, { source: quakeCards, max: 1, title: "地震 24時間" }, { source: tsunamiCards, max: 1, title: "津波" }, { source: warningCards, max: 12, title: "気象警報" }, { source: riverCards, max: 13, title: "洪水" }, { source: rainCards, max: 4, title: "記録的短時間大雨" }, { source: volcanoCards, max: 7, title: "噴火警報" }]; // 緊急地震速報のカード（P4-EEW2-AC08 (1)、6 件まで）と、左の列の地震 24時間（P4-QCD-AC01 (7)）と津波（P4-TCD-AC01 (6)）、右の列の気象と土砂災害の警報（P4-WCD-AC01 (7)）と川（P4-RVC-AC01 (8)）と記録的短時間大雨（P4-HRC-RES-01）と噴火警報（P4-VCC-RES-01）

export { CARD_SOURCES };
