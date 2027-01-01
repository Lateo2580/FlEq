// P4-EEW-MAP-001 届いた値（DisplayWireSnapshot）と形の組から、緊急地震速報の地図の塗り・× 印・名札・札「予測震度」を作る純粋な関数。
// 投影・色・字と名札の置き方は地図の部品（map.ts）が持つ。ここは値を部品の入力に替えるだけ。
import type { ShellMapShapes } from "../../../contracts/p4-display-shell.types";
import type { AreaAnchorTable, AreaShapeLayer } from "../../../contracts/p4-gis-assets.types";
import type { DisplayWireSnapshot, EewCard } from "../../../contracts/p4-display-wire.types";
import type { MapDisplayScale, MapForecastLayer, MapForecastReport } from "../../../contracts/p4-map.types";
import { forecastLayer, overviewView } from "./map.js";
import { LAYOUT } from "./tokens.js";

// 電文の Coordinate の字: 緯度・経度と、在っても無くてもよい深さ（P4-EMAP-AC03 (2)）
const EPICENTER = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?\/$/;
function epicenter(epi: EewCard["epi"]): MapForecastReport["epi"] {
  const parsed = epi == null || epi.cut ? null : EPICENTER.exec(epi.text);
  if (parsed == null) return null;
  const lat = Number(parsed[1]), lon = Number(parsed[2]);
  // 極と範囲の外は震央なしとして扱う（P4-EMAP-D-EPI）
  return Math.abs(lat) >= 90 || Math.abs(lon) > 180 ? null : { lat, lon };
}

// client.ts の外形の確かめは分野の中身を見ないので、欄が無い値と、並びでない値が届きうる（P4-EMAP-AC04 (2)(3)）。
// 型の絞り込みにしない（並びの要素の型を any に替えないため）
const isList = (value: unknown): boolean => Array.isArray(value);

// 読めない file の代わりの空の形。その file で出す物だけが 0 件になる（P4-MRT-AC07 (1)）
const NO_SHAPES: AreaShapeLayer = { type: "FeatureCollection", features: [] }, NO_ANCHORS: AreaAnchorTable = { schemaVersion: 1, layer: "", anchors: [] };

function eewMap(snapshot: DisplayWireSnapshot, { areas, anchors, pref }: ShellMapShapes, scale: MapDisplayScale, cardEdge: number): MapForecastLayer {
  const wire = snapshot.current.eew.wire, cards = wire?.cards, composites = wire?.composites;
  if (cards == null || composites == null) return { map: [], marks: [], title: null };
  if (!isList(cards) || !isList(composites)) throw new TypeError("eew wire: cards or composites is not a list");
  const paints = composites.length === 0 ? [] : composites[0]; // 通常の報の合成の 1 枚だけが届く（P4-DW-D-OPERATION=A）
  if (!isList(paints)) throw new TypeError("eew wire: composites[0] is not a list");
  const column = (LAYOUT.screen.w - LAYOUT.right.x) * scale / 100;
  return forecastLayer({
    paints, cards: cards.length,
    // 試験の報は地図に出さない（DS-MAP-86）。枚数には数える（P4-EMAP-AC01 (5)）
    reports: cards.filter((card) => card.operation !== "test").map((card) => ({
      id: `${card.operation}/${card.eventId}`, letter: card.letter, detectOnly: card.detectOnly, assumed: card.assumed, training: card.operation === "training",
      epi: epicenter(card.epi), name: card.hypo?.text || null })), // 空の震源名で空の名札を出さない
    columnEdges: { left: column, right: Math.min(LAYOUT.screen.w - column, cardEdge) },
  }, overviewView(scale), areas ?? NO_SHAPES, anchors ?? NO_ANCHORS, pref ?? NO_SHAPES);
}

export { eewMap };
