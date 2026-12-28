import { describe, expect, it } from "vitest";

import known from "../../assets/gis/known-codes.v1.json";
import weatherMap from "../../assets/gis/city-weather-map.v1.json";
import { checkRegion, homeOf } from "../../src/cli/region";
import { areaName } from "../../src/display/screen/area-names";

const refusal = (text: string): string[] => {
  const checked = checkRegion(text);
  if (checked.ok) throw new Error(`accepted: ${text}`);
  return checked.reason.split("\n");
};

// P4-RGN-T01 契約境界（P4-RGN-AC01・AC02）
describe("P4-RGN-T01 contractBoundary: the text of region becomes codes", () => {
  // (a) AC01 (4)(5)
  it.each<readonly [text: string, home: ReturnType<typeof homeOf>]>([
    ["栃木県宇都宮市", { pref: "09", city: "0920100", weather: "0920100", eew: "311", tsunami: [] }],
    [" 0920100 ", { pref: "09", city: "0920100", weather: "0920100", eew: "311", tsunami: [] }],
    ["北海道札幌北区", { pref: "01", city: "0110200", weather: "0110000", eew: "101", tsunami: [] }],
    ["栃木県日光市 / 日光市今市", { pref: "09", city: "0920600", weather: "0920601", eew: "310", tsunami: [] }],
    ["0920600/0920601", { pref: "09", city: "0920600", weather: "0920601", eew: "310", tsunami: [] }],
    ["北海道八雲町/八雲町熊石", { pref: "01", city: "0134600", weather: "0134602", eew: "105", tsunami: ["102", "111"] }],
    ["神奈川県横須賀市", { pref: "14", city: "1420100", weather: "1420100", eew: "360", tsunami: ["312", "330"] }],
    // P4-ISL-T01: 市と別の番号を持つ島
    ["4220202", { pref: "42", city: "4220202", weather: "4220202", eew: "737", tsunami: ["730"] }],
    ["鹿児島県薩摩川内市甑島", { pref: "46", city: "4621502", weather: "4621502", eew: "775", tsunami: ["773"] }],
    // P4-ISL-T01: 北九州市の 7 区。八幡東区・八幡西区は、気象庁の対応表が名指ししない
    ["4010800", { pref: "40", city: "4010800", weather: "4010000", eew: "711", tsunami: ["711"] }],
    ["福岡県北九州八幡西区", { pref: "40", city: "4010900", weather: "4010000", eew: "711", tsunami: ["711"] }],
    ["4010100", { pref: "40", city: "4010100", weather: "4010000", eew: "711", tsunami: ["710"] }],
    ["4010300", { pref: "40", city: "4010300", weather: "4010000", eew: "711", tsunami: ["711"] }],
    ["4010500", { pref: "40", city: "4010500", weather: "4010000", eew: "711", tsunami: ["711"] }],
    ["4010600", { pref: "40", city: "4010600", weather: "4010000", eew: "711", tsunami: ["711"] }],
    ["4010700", { pref: "40", city: "4010700", weather: "4010000", eew: "711", tsunami: ["710"] }],
    ["宇都宮市", "notFound"], ["東京都北区", "notFound"], ["2213100", "notFound"], ["栃木県", "notFound"],
    ["栃木県日光市", { pref: "09", city: "0920600", weather: null, eew: "310", tsunami: [] }],
    ["栃木県宇都宮市/日光市今市", { pref: "09", city: "0920100", weather: null, eew: "311", tsunami: [] }],
    ["0920100/", { pref: "09", city: "0920100", weather: null, eew: "311", tsunami: [] }],
  ])("%s", (text, home) => { expect(homeOf(text)).toEqual(home); });

  // (b) 全部の市区町村が番号と名前の両方で決まり、出る番号の名前を画面が引ける。
  it("resolves every municipality by its code and by its full name to codes the screen can name", () => {
    const problems: string[] = [];
    let split = 0;
    for (const { code, name } of known.city) {
      const choices = weatherMap.rows.find((row) => row.city === code)?.weatherCities ?? [];
      if (choices.length > 1) split += 1;
      for (const { code: weather } of choices) {
        const tail = choices.length > 1 ? `/${weather}` : "", home = homeOf(`${code}${tail}`);
        if (home === "notFound" || home.city !== code || home.weather !== weather) { problems.push(code); continue; }
        const names = [areaName("pref", home.pref), areaName("city", home.city), areaName("weatherCity", weather), areaName("forecastLocalE", home.eew), ...home.tsunami.map((area) => areaName("tsunamiArea", area))];
        if (names.includes(null) || JSON.stringify(homeOf(`${names[0]}${name}${tail}`)) !== JSON.stringify(home) || !checkRegion(`${code}${tail}`).ok) problems.push(code);
      }
      if (choices.length === 0) problems.push(code);
    }
    expect([known.city.length, split, problems]).toEqual([1894, 36, []]);
  });

  // (c) AC02 (2) (イ)〜(ニ)
  it("refuses with the list to choose from", () => {
    const tochigi = refusal("栃木県").slice(1);
    expect([tochigi.length, tochigi[0], [...tochigi].sort()]).toEqual([25, "0920100 栃木県宇都宮市", tochigi]);
    const nikko = ["0920601 日光市今市", "0920602 日光市日光", "0920603 日光市藤原", "0920604 日光市足尾", "0920605 日光市栗山"];
    for (const text of ["栃木県日光市", "0920600/宇都宮市"]) {
      const [reason, ...areas] = refusal(text);
      expect(reason).toContain("栃木県日光市（0920600）");
      expect(reason).toContain("fleq config set region 0920600/0920601");
      expect(areas).toEqual(nikko);
    }
    for (const text of ["栃木県宇都宮市/日光市今市", "0920100/"]) expect(refusal(text).slice(1)).toEqual(["0920100 宇都宮市"]);
    for (const text of ["宇都宮市", "東京都北区", " "]) expect(refusal(text)).toEqual(["市区町村の一覧にありません。府県名だけを入れると、その府県の一覧が出ます（例: fleq config set region 栃木県）"]);
  });
});

// P4-ISL-T02 受入条件（P4-ISL-AC02）
it("P4-ISL-T02 acceptance: the reply for the mainland side of the two cities names the island's code", () => {
  const rest = (text: string): string[] => { const checked = checkRegion(text); return checked.ok ? checked.line.split("\n").slice(1) : [checked.reason]; };
  expect(["長崎県佐世保市", "4621501", "4220202"].map(rest)).toEqual([
    ["宇久島・寺島を設定する時は、別の番号です（fleq config set region 4220202）"],
    ["甑島を設定する時は、別の番号です（fleq config set region 4621502）"],
    [],
  ]);
});
