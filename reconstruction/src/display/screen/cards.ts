// P4-DISPLAY-SHELL-001（S0）カードの登録。各カードの契約がこの配列へ 1 行ずつ足す（計画 §2.1）。S0 は 0 本。
// max はその source が返すカードの最大の枚数（列のカードの数の上限 K は max の和、P4-DS-D-CARD-BOUND）。title は作れなかった時の 1 行に出す名前（P4-SCF-AC04）。
import type { ShellCardEntry } from "../../../contracts/p4-display-shell.types"; import { eewCards } from "./eew-cards.js";

const CARD_SOURCES: readonly ShellCardEntry[] = [{ source: eewCards, max: 6, title: "緊急地震速報" }]; // 緊急地震速報のカード（P4-EEW2-AC08 (1)、6 件まで）

export { CARD_SOURCES };
