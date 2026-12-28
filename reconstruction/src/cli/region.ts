import areaCodes from "../../assets/gis/area-codes.v1.json";
import membership from "../../assets/gis/area-membership.v1.json";
import weatherMap from "../../assets/gis/city-weather-map.v1.json";
import known from "../../assets/gis/known-codes.v1.json";
import tsunamiRegion from "../../assets/gis/tsunami-region.v1.json";
import type { DisplayHostView } from "../../contracts/p4-display-wire.types";

// P4-RGN-AC01・AC02: 設定の region の字を番号へ直す。config set と起動が同じ readRegion を使う（別々に読むと、保存できた字が起動の時に決まらない）。

type Area = Readonly<{ code: string; name: string }>;
type City = Area & Readonly<{ pref: string; eew: string }>;
type Home = NonNullable<DisplayHostView["home"]>;

const PREFECTURES = new Map(areaCodes.prefecture.map((item): [string, string] => [item.code, item.name]));
const PREFECTURE_OF_CITY = new Map(membership.city.map((item): [string, string] => [item.code, item.prefecture]));
// 名前は府県名から続けた字で持つ。府県の引けない市区町村は対応表に無い（P4-RGN-T01 (b) が 1,894 件の全部で確かめる）。
const CITIES: readonly City[] = known.city.flatMap(({ code, name, forecastLocalE }) => {
  const pref = PREFECTURE_OF_CITY.get(code), prefecture = pref == null ? undefined : PREFECTURES.get(pref);
  return pref == null || prefecture == null ? [] : [{ code, name: `${prefecture}${name}`, pref, eew: forecastLocalE }];
});

/** 市区町村が決まらなければ null。weather は、気象の区域が書かれていない（候補が 1 つなら書かなくても決まる）か候補に無ければ null。 */
function readRegion(text: string): Readonly<{ city: City; candidates: readonly Area[]; weather: Area | null }> | null {
  const slash = text.indexOf("/");
  const cityText = (slash < 0 ? text : text.slice(0, slash)).trim();
  const city = CITIES.find(({ code, name }) => code === cityText || name === cityText);
  if (city == null) return null;
  const codes = weatherMap.rows.find((row) => row.city === city.code)?.weatherCities.map(({ code }) => code) ?? [];
  const candidates = areaCodes.weatherCity.filter(({ code }) => codes.includes(code));
  const weatherText = text.slice(slash + 1).trim();
  const weather = slash < 0 ? (candidates.length === 1 ? candidates[0] : undefined) : candidates.find(({ code, name }) => code === weatherText || name === weatherText);
  return { city, candidates, weather: weather ?? null };
}

/** 画面へ送る番号の組（P4-RGN-AC04 (1)）。 */
function homeOf(text: string): Home {
  const read = readRegion(text);
  if (read == null) return "notFound";
  const { city, weather } = read;
  return { pref: city.pref, city: city.code, weather: weather?.code ?? null, eew: city.eew,
    tsunami: tsunamiRegion.rows.find((row) => row.city === city.code)?.tsunamiAreas ?? [] };
}

/** 市の名前だけでは本土の番号に決まり、島が別の番号を持つ市（P4-ISL-AC02）。 */
const ISLANDS: Readonly<Record<string, Area | undefined>> = { "4220201": { code: "4220202", name: "宇久島・寺島" }, "4621501": { code: "4621502", name: "甑島" } };
const listed = (areas: readonly Area[]): string => areas.map(({ code, name }) => `${code} ${name}`).join("\n");
/** config set region の値を確かめる（P4-RGN-AC02 (1)(2)）。line は成功の後の行（番号の打ち間違いに気付けるよう名前を出す）、reason は断る理由と次にする事。 */
function checkRegion(text: string): Readonly<{ ok: true; line: string }> | Readonly<{ ok: false; reason: string }> {
  const read = readRegion(text);
  if (read == null) {
    const cities = CITIES.filter(({ pref }) => PREFECTURES.get(pref) === text.trim());
    return { ok: false, reason: cities.length > 0 ? `府県名だけでは決まりません。次の中から選んで、番号か名前を書いてください（例: fleq config set region ${cities[0].code}）\n${listed(cities)}`
      : "市区町村の一覧にありません。府県名だけを入れると、その府県の一覧が出ます（例: fleq config set region 栃木県）" };
  }
  const { city, candidates, weather } = read, name = `${city.name}（${city.code}）`;
  if (weather == null) return { ok: false, reason: `${name}の気象の区域を、次の中から選んで / の後に書いてください（例: fleq config set region ${city.code}/${candidates[0].code}）\n${listed(candidates)}` };
  const area = candidates.length > 1 ? `、気象の区域は${weather.name}（${weather.code}）` : "";
  const island = ISLANDS[city.code], other = island == null ? "" : `\n${island.name}を設定する時は、別の番号です（fleq config set region ${island.code}）`;
  return { ok: true, line: `${name}${area}。動いている FlEq では、起動し直すとこの地域に替わります。画面の表示にはまだ効きません${other}` };
}

/** 起動の時に端末へ出す 1 行（P4-RGN-AC03 (3)(4)）。端末の制御の字が混ざりうるので、設定の字は入れない。 */
function homeNotice(home: DisplayHostView["home"]): string | null {
  if (home === "notFound") return "設定した地域（region）は、市区町村の一覧にありません。fleq config show で今の値を確かめ、fleq config set region で設定し直してください";
  return home?.weather === null ? "設定した地域（region）の気象の区域が決まりません。fleq config set region で選び直してください" : null;
}

export { checkRegion, homeNotice, homeOf };
