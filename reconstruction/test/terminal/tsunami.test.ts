import { describe, expect, it } from "vitest";

import type { TerminalUnit } from "../../src/terminal/format";
import { tsunamiLevel } from "../../src/terminal/format";
import { inputTerminal } from "../../src/terminal/material";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { band, decodeFixture, harness, inputDoneOf, reportOf, reportUnit, rule, terminal } from "./terminal-fixture";

const UNREAD = "内容の一部を処理できませんでした";
// 実の owner に順に受けさせ、その返信を端末に渡す。返すのは報ごとの行。
type Input = readonly [path: string, transform: (xml: string) => string];
async function receivedBlocks(at: string, ...inputs: readonly Input[]): Promise<string[][]> {
  const now = { wallTimeMs: Date.parse(at), monotonicMs: 0 }, h = harness();
  let { state } = restoreOwner({ runId: "run", place: "urgent", clock: now,
    restored: { "U-E": { kind: "empty" }, "U-T": { kind: "empty" }, "U-Q": { kind: "empty" }, "U-N": { kind: "empty" }, "U-V": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs);
  const blocks = inputs.map(([path, transform]) => {
    const material = decodeFixture(path, "live", transform), result = { kind: "decoded", material } as const, from = h.lines.length;
    const step = receiveOwner(state, { runId: "run", inputId: material.inputId, result }, now, linkedUnitTable);
    state = step.state;
    h.output.sink.inputDone(inputDoneOf(material.inputId, inputTerminal(result, step.outcomes, false), step.outcomes));
    return h.lines.slice(from);
  });
  await h.output.close();
  return blocks;
}
const tsunami = (path: string) => {
  const report = reportOf(path, "U-T");
  if (report.kind !== "tsunami") throw new Error(report.kind);
  return report;
};
const print = (path: string) => terminal()([reportUnit(tsunami(path))]);

// 期待の行の作り方: spec §5.3 の図の行の順・項目・区切りに fixture の値を当て、図の「（この後…）」は実物の行にした（罫線は 80 桁、一覧は 80 桁で折り返す）。
// 区分は全部の地域の行に出し、要点は訓練の注記・「避難」の文・地域数・残りの文・震源の順。20 行以上の VTSE41・VTSE51 は末尾に再掲（VTSE52 は地域数が無いので出ない）。
// 図と違う所: VTSE51 の M は fixture の値（M8.9）。深さは図のとおり VTSE52 だけ。観測点の並びは電文の順（図の並びの決まりは旧築にも無い）、
// VTSE52 は Status が「訓練」なので帯に「（訓練）」（P3-TO-D-STATUS-MARK）、VTSE52 の沿岸で推定される津波は電文にあるので出す（spec:380）。
describe("P3-TL-T04b 津波注意報解除だけの報は地域数も再掲も出さない（解除を数えない）", () => {
  it("32-39_13_07 の VTSE41 に「津波注意報 n地域」が出ない", () => {
    const lines = print("32-39_13_07_250206_VTSE41.xml");
    expect(lines.filter((line) => /\d+地域/.test(line))).toEqual([]);
  });
});

describe("P3-TL-T04 津波（spec §5.3 の図、末尾の再掲）", () => {
  it("大津波警報・津波警報・津波注意報・津波予報（VTSE41）は図の行で、帯の段は top", () => {
    expect(print("32-39_11_02_250206_VTSE41.xml")).toEqual([
      "",
      band("大津波警報・津波警報・津波注意報・津波予報", "14:49:00"),
      "ただちに避難してください。",
      "大津波警報 3地域  岩手県　宮城県　福島県",
      "津波警報 5地域 ・ 津波注意報 15地域",
      "東日本大震災クラスの津波が来襲します。",
      "大津波警報・津波警報を発表しました。",
      "震源: 三陸沖 ・ M8を超える巨大地震",
      rule(),
      "区分        地域                  予想される高さ  到達予想時刻",
      "大津波警報  岩手県                巨大            津波到達中と推測",
      "大津波警報  宮城県                巨大            15:00",
      "大津波警報  福島県                巨大            15:10",
      "津波警報    北海道太平洋沿岸中部  高い            15:30",
      "津波警報    青森県太平洋沿岸      高い            15:30",
      "津波警報    茨城県                高い            15:30",
      "津波警報    千葉県九十九里・外房  高い            15:20",
      "津波警報    伊豆諸島              高い            15:20",
      "津波注意報  北海道太平洋沿岸東部                  15:30",
      "津波注意報  北海道太平洋沿岸西部                  15:40",
      "津波注意報  青森県日本海沿岸                      16:10",
      "津波注意報  千葉県内房                            15:20",
      "津波注意報  小笠原諸島                            16:00",
      "津波注意報  相模湾・三浦半島                      15:30",
      "津波注意報  静岡県                                15:30",
      "津波注意報  愛知県外海                            16:10",
      "津波注意報  三重県南部                            16:00",
      "津波注意報  和歌山県                              16:10",
      "津波注意報  徳島県                                16:40",
      "津波注意報  高知県                                16:30",
      "津波注意報  宮崎県                                17:00",
      "津波注意報  種子島・屋久島地方                    17:10",
      "津波注意報  奄美諸島・トカラ列島                  17:10",
      rule(),
      "津波予報（若干の海面変動）",
      "            北海道日本海沿岸南部　陸奥湾　東京湾内湾　伊勢・三河湾　大阪府",
      "            兵庫県瀬戸内海沿岸　淡路島南部　岡山県　香川県　愛媛県宇和海沿岸",
      "            有明・八代海　長崎県西方　熊本県天草灘沿岸　大分県瀬戸内海沿岸",
      "            大分県豊後水道沿岸　鹿児島県東部　鹿児島県西部　沖縄本島地方",
      "            大東島地方　宮古島・八重山地方",
      rule(),
      "大津波警報 3地域  岩手県　宮城県　福島県",
      "津波警報 5地域 ・ 津波注意報 15地域",
      "ただちに避難してください。（14:49:00 発表）",
      "VTSE41 ・ ID 20110311144640",
    ]);
    expect(tsunamiLevel(tsunami("32-39_11_02_250206_VTSE41.xml"))).toBe("top");
  });

  it("津波情報（VTSE51）は満潮時刻と観測した津波を含めて図の行", () => {
    expect(print("32-39_11_10_250206_VTSE51.xml")).toEqual([
      "",
      band("津波情報", "15:01:00"),
      "大津波警報 4地域  青森県太平洋沿岸　岩手県　宮城県　福島県",
      "津波警報 4地域 ・ 津波注意報 15地域",
      "１１日１５時００分現在の、津波の観測値をお知らせします。",
      "震源: 三陸沖 ・ M8.9",
      rule(),
      "区分        地域                  予想される高さ  到達予想時刻",
      "大津波警報  青森県太平洋沿岸      5m              第１波の到達を確認",
      "大津波警報  岩手県                5m              第１波の到達を確認",
      "大津波警報  宮城県                10m             第１波の到達を確認",
      "大津波警報  福島県                5m              15:10",
      "津波警報    北海道太平洋沿岸中部  3m              15:30",
      "津波警報    茨城県                3m              15:30",
      "津波警報    千葉県九十九里・外房  3m              15:20",
      "津波警報    伊豆諸島              3m              15:20",
      "津波注意報  北海道太平洋沿岸東部  1m              15:30",
      "津波注意報  北海道太平洋沿岸西部  1m              15:40",
      "津波注意報  青森県日本海沿岸      1m              16:10",
      "津波注意報  千葉県内房            1m              15:20",
      "津波注意報  小笠原諸島            1m              16:00",
      "津波注意報  相模湾・三浦半島      1m              15:30",
      "津波注意報  静岡県                1m              15:30",
      "津波注意報  愛知県外海            1m              16:10",
      "津波注意報  三重県南部            1m              16:00",
      "津波注意報  和歌山県              1m              16:10",
      "津波注意報  徳島県                1m              16:40",
      "津波注意報  高知県                1m              16:30",
      "津波注意報  宮崎県                1m              17:00",
      "津波注意報  種子島・屋久島地方    1m              17:10",
      "津波注意報  奄美諸島・トカラ列島  1m              17:10",
      rule(),
      "津波予報（若干の海面変動）",
      "            北海道日本海沿岸南部　陸奥湾　東京湾内湾　伊勢・三河湾　大阪府",
      "            兵庫県瀬戸内海沿岸　淡路島南部　岡山県　香川県　愛媛県宇和海沿岸",
      "            有明・八代海　長崎県西方　熊本県天草灘沿岸　大分県瀬戸内海沿岸",
      "            大分県豊後水道沿岸　鹿児島県東部　鹿児島県西部　沖縄本島地方",
      "            大東島地方　宮古島・八重山地方",
      rule(),
      "満潮時刻",
      "青森県太平洋沿岸      満潮 八戸 19:30　むつ市関根浜 19:25　むつ小川原港 19:34",
      "岩手県                満潮 宮古 19:43　大船渡 19:46　釜石 19:47　久慈港 19:36",
      "宮城県                満潮 石巻市鮎川 19:54　仙台港 19:55",
      "福島県                満潮 いわき市小名浜 20:09　相馬 20:01",
      "北海道太平洋沿岸中部  満潮 浦河 19:31　十勝港 19:24　えりも町庶野 19:36",
      "茨城県                満潮 大洗 20:14　神栖市鹿島港 20:12",
      "千葉県九十九里・外房  満潮 銚子 20:23",
      "伊豆諸島              満潮 伊豆大島岡田 20:57　三宅島坪田 21:18",
      "                      満潮 八丈島八重根 21:38　神津島神津島港 21:36",
      "                      満潮 三宅島阿古 21:16　八丈島神湊 21:22",
      "北海道太平洋沿岸東部  満潮 釧路 19:27　根室市花咲 19:28　根室港 19:08",
      "                      満潮 浜中町霧多布港 19:23",
      "北海道太平洋沿岸西部  満潮 函館 19:27　苫小牧西港 19:30　福島町吉岡 19:58",
      "                      満潮 苫小牧東港 19:34　白老港 19:25　渡島森港 18:52",
      "                      満潮 室蘭港 18:43",
      "青森県日本海沿岸      満潮 深浦 17:33　竜飛 19:39",
      "千葉県内房            満潮 館山市布良 20:44",
      "小笠原諸島            満潮 父島二見 22:08",
      "相模湾・三浦半島      満潮 小田原 20:51　三浦市油壺 21:00",
      "静岡県                満潮 沼津市内浦 21:36　清水 21:37　南伊豆町石廊崎 21:40",
      "                      満潮 御前崎 21:41　舞阪 22:04　下田港 21:30　伊東 21:03",
      "                      満潮 西伊豆町田子 21:35　焼津 21:33",
      "愛知県外海            満潮 田原市赤羽根 21:57",
      "三重県南部            満潮 鳥羽 22:00　尾鷲 21:53　熊野市遊木 21:51",
      "和歌山県              満潮 那智勝浦町浦神 21:56　串本町袋港 22:03　和歌山 22:36",
      "                      満潮 御坊市祓井戸 22:01　白浜町堅田 21:57",
      "徳島県                満潮 小松島 22:19　徳島由岐 21:58",
      "高知県                満潮 室戸市室戸岬 22:05　高知 22:09　土佐清水 22:11",
      "                      満潮 須崎港 22:07",
      "宮崎県                満潮 日向市細島 22:19　日南市油津 22:16　宮崎港 22:19",
      "種子島・屋久島地方    満潮 種子島西之表 22:52　種子島熊野 22:22",
      "奄美諸島・トカラ列島  満潮 中之島 22:59　奄美市小湊 22:43　奄美市名瀬 23:01",
      rule(),
      "観測した津波",
      "観測点        第1波          これまでの最大波",
      "むつ市関根浜  14:48 押し     観測中",
      "宮古          14:48          観測中",
      "大船渡        14:46 引き     観測中",
      "釜石          14:46 押し     3.2m 上昇中（14:56）",
      "石巻市鮎川    14:46 押し     観測中",
      rule(),
      "津波による潮位変化が観測されてから最大波が観測されるまでに数時間以上かかることが",
      "  あります。",
      "場所によっては、観測した津波の高さよりさらに大きな津波が到達しているおそれがあり",
      "  ます。",
      "今後、津波の高さは更に高くなることも考えられます。",
      "大津波警報 4地域  青森県太平洋沿岸　岩手県　宮城県　福島県",
      "津波警報 4地域 ・ 津波注意報 15地域（15:01:00 発表）",
      "VTSE51 ・ ID 20110311144640",
    ]);
  });

  it("沖合の津波観測に関する情報（VTSE52）は図の行で、観測の機器の種類を出さない", () => {
    expect(print("32-39_12_05_250206_VTSE52.xml")).toEqual([
      "",
      band("沖合の津波観測に関する情報（訓練）", "07:15:00"),
      "＊＊＊これは訓練です＊＊＊",
      "高い津波を沖合で観測しました。",
      "震源: 和歌山県南方沖 ・ M8を超える巨大地震 ・ 深さ10km",
      rule(),
      "沖合の観測点          第1波          これまでの最大波",
      "静岡御前崎沖          07:10 押し     1.8m（07:15）",
      "三重尾鷲沖            07:10 押し     2.0m（07:15）",
      "三重南東沖８０ｋｍＡ  07:10 押し     1.1m（07:15）",
      "和歌山沖７０ｋｍＢ    07:10 押し     0.8m（07:15）",
      "和歌山白浜沖          07:10 押し     1.2m（07:15）",
      "徳島海陽沖            07:10 押し     1.1m（07:15）",
      "高知沖１００ｋｍＡ    07:10 押し     0.8m（07:15）",
      "高知足摺岬沖          07:10 押し     1.7m（07:15）",
      rule(),
      "沿岸で推定される津波",
      "地域                  予想される高さ  到達予想時刻",
      "静岡県                巨大            07:17 早いところでは既に津波到達と推定",
      "三重県南部            巨大            07:14 早いところでは既に津波到達と推定",
      "和歌山県              巨大            07:15 早いところでは既に津波到達と推定",
      "徳島県                巨大            07:21 早いところでは既に津波到達と推定",
      "高知県                巨大            07:20 早いところでは既に津波到達と推定",
      rule(),
      "沖合での観測値であり、沿岸では津波はさらに高くなります。",
      "VTSE52 ・ ID 20160901071000 ・ 訓練",
    ]);
  });
});

describe("P4-TSR-T04 名前の無い予報区（P4-TSR-AC01 (5)）", () => {
  it("32-39_11_02 の岩手県の名前の要素が無い報は、その区域の字が「（読めず）」になり、末尾の行のすぐ上に読めなかった 1 行が足される（P4-TLT-AC04 (2)）", () => {
    const nameless = reportOf("32-39_11_02_250206_VTSE41.xml", "U-T", (xml) => xml.replace("<Area><Name>岩手県</Name><Code>210</Code></Area>", "<Area><Code>210</Code></Area>"));
    const lines = terminal()([reportUnit(nameless)]);
    expect(lines).toContain("大津波警報  （読めず）            巨大            津波到達中と推測");
    const whole = print("32-39_11_02_250206_VTSE41.xml").map((line) => line.replace(/岩手県( {4})?/, "（読めず）"));
    expect(lines).toEqual([...whole.slice(0, -1), UNREAD, ...whole.slice(-1)]);
  });
});

const unitOf = (path: string, transform?: (xml: string) => string): TerminalUnit => reportUnit(reportOf(path, "U-T", transform));
const MOVED = /に引き上げ|に引き下げ|を解除 {2}/;
const moved = (path: string, transform?: (xml: string) => string) => terminal(100)([unitOf(path, transform)]).filter((line) => MOVED.test(line));

// 受入条件 P4-TLT-AC01 (1)(5)（見本と合成）
describe("P4-TLT-T01 電文が書く前の区分からの動き", () => {
  const SWITCH = "32-39_11_11_250206_VTSE41.xml", RELEASE = "32-39_13_07_250206_VTSE41.xml";
  // 名前 name の区域の Item だけを書き換える。
  const itemOf = (name: string, change: (item: string) => string) => (xml: string) => xml.replace(/<Item>(?:(?!<\/Item>)[\s\S])*<\/Item>/g,
    (item) => item.includes("<Category>") && item.includes(`<Name>${name}</Name>`) ? change(item) : item);
  const kind = (tag: "Kind" | "LastKind", name: string, code: string) => (item: string) =>
    item.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`), `<${tag}><Name>${name}</Name><Code>${code}</Code></${tag}>`);

  it("1 通だけで、区分の数の行の下に、引き上げ、引き下げ・解除の順で重い区分から出る。最初の報と VTSE51 には出ない", () => {
    const lines = terminal(100)([unitOf(SWITCH)]), at = lines.indexOf("津波警報 7地域 ・ 津波注意報 23地域");
    expect(lines.slice(at + 1, at + 4)).toEqual(["大津波警報に引き上げ  茨城県　千葉県九十九里・外房",
      "津波警報に引き上げ  北海道太平洋沿岸東部　北海道太平洋沿岸西部　青森県日本海沿岸　ほか 2 地域",
      "津波注意報に引き上げ  北海道日本海沿岸南部　陸奥湾　東京湾内湾　伊勢・三河湾　ほか 9 地域"]);
    expect(moved(SWITCH, (xml) => itemOf("青森県日本海沿岸", kind("LastKind", "大津波警報", "52"))(itemOf("徳島県", kind("LastKind", "大津波警報：発表", "53"))(
      itemOf("陸奥湾", kind("LastKind", "津波警報", "51"))(xml)))).slice(3)).toEqual(["大津波警報から津波警報に引き下げ  青森県日本海沿岸",
      "大津波警報から津波注意報に引き下げ  徳島県", "津波警報から津波注意報に引き下げ  陸奥湾"]);
    expect(moved(RELEASE)).toEqual(["津波注意報を解除  千葉県内房　東京湾内湾　伊豆諸島　相模湾・三浦半島　静岡県"]);
    expect([moved("38-39_02_01_250206_VTSE41.xml"), moved("32-39_11_10_250206_VTSE51.xml")]).toEqual([[], []]);
  });
  it("前か今の区分が読めない区域だけが行に入らず、解除とも書かない", () => {
    const without = ["津波注意報を解除  千葉県内房　東京湾内湾　相模湾・三浦半島　静岡県"];
    for (const [tag, name, code] of [["Kind", "", ""], ["Kind", "新しい区分", "60"], ["Kind", "津波なし：未確認", "99"],
      ["LastKind", "", ""], ["LastKind", "新しい区分", "62"], ["LastKind", "津波注意報：未確認", "99"]] as const)
      expect(moved(RELEASE, itemOf("伊豆諸島", kind(tag, name, code))), `${tag} ${name}`).toEqual(without);
    expect(moved(RELEASE, itemOf("伊豆諸島", (item) => item.replace(/<LastKind>[\s\S]*?<\/LastKind>/, "")))).toEqual(without);
  });
  it("種別の名前が空で番号がある報は、帯の色も全部の行も、名前のある同じ報と同じ。名前があれば番号を見ない", () => {
    const nameless = (xml: string) => xml.replace(/(<(?:Last)?Kind>\s*<Name>)[^<]*/g, "$1");
    for (const path of [SWITCH, RELEASE]) {
      const report = reportOf(path, "U-T", nameless);
      expect(report.kind === "tsunami" && report.areas.every((area) => area.kindName === "")).toBe(true);
      expect(terminal(100, 3)([reportUnit(report)]), path).toEqual(terminal(100, 3)([unitOf(path)]));
    }
    expect(terminal(100, 3)([unitOf(SWITCH, itemOf("茨城県", (item) => item.replace(/<Code>5[23]<\/Code>/, "<Code>62</Code>")))])).toEqual(terminal(100, 3)([unitOf(SWITCH)]));
  });
});

// 受入条件 P4-TLT-AC01 (2)〜(4)（見本と合成）
describe("P4-TLT-T02 時刻と一緒の文・取り消した発表・2 つの地震", () => {
  const PAIR = "38-39_02_03_250206_VTSE51.xml", OFFSHORE = "32-39_12_05_250206_VTSE52.xml";
  it("到達予想時刻と文を並べ、欄の全部を時刻の無い文と同じ警報の字にする。「重要」は出さず、色も付けない", () => {
    expect(print("32-39_12_02_250206_VTSE41.xml").filter((line) => line.includes("津波来襲と予測"))[0]).toBe("大津波警報  香川県                巨大            07:20 ただちに津波来襲と予測");
    const row = terminal(80, 3)([unitOf("32-39_12_02_250206_VTSE41.xml")]).find((line) => line.includes("香川県") && line.includes("巨大"))!;
    expect(row).toContain("\x1b[38;2;229;105;16m07:20 ただちに津波来襲と予測");
    const withCondition = (condition: string) => terminal(80, 3)([unitOf("32-39_12_02_250206_VTSE41.xml", (xml) => xml.replaceAll("<Condition>ただちに津波来襲と予測</Condition>", condition))]);
    expect(withCondition("<Condition>重要</Condition>")).toEqual(withCondition(""));
    expect(withCondition("<Condition>重要　ただちに津波来襲と予測</Condition>")).toEqual(withCondition("<Condition>ただちに津波来襲と予測</Condition>"));
  });
  it("沿岸の推定の高さの「推定中」と、最大波の高さの後ろの「欠測」が出て、「重要」は出ない", () => {
    const estimating = terminal()([unitOf(OFFSHORE, (xml) => xml.replace(/(<Name>静岡県<\/Name>[\s\S]*?<MaxHeight>)[\s\S]*?(<\/MaxHeight>)/, "$1<Condition>推定中</Condition>$2")
      .replace(/(<Name>高知県<\/Name>[\s\S]*?<MaxHeight>)[\s\S]*?(<\/MaxHeight>)/, "$1<Condition>重要</Condition>$2"))]);
    expect(estimating).toContain("静岡県                推定中          07:17 早いところでは既に津波到達と推定");
    expect(estimating).toContain("高知県                                07:20 早いところでは既に津波到達と推定");
    const missing = terminal()([unitOf(PAIR, (xml) => xml.replace("<DateTime>2015-11-14T06:45:00+09:00</DateTime>", "$&<Condition>重要　欠測</Condition>"))]);
    expect(missing).toContain("中之島        06:26 押し     0.3m（06:45） 欠測");
    expect([...estimating, ...missing].filter((line) => line.includes("重要"))).toEqual([]);
  });
  it("地震が 2 つの報は電文の順に震源の行が 2 つで発生の時刻が付き、5 つの報は 4 つと「ほか 1 件」で表が残る", () => {
    const hypocenters = (lines: readonly string[]) => lines.filter((line) => line.startsWith("震源: "));
    const two = ["震源: 薩摩半島西方沖 ・ M7.0 ・ 発生 05:51ころ", "震源: 薩摩半島西方沖 ・ M5.1 ・ 発生 06:17ころ"];
    expect(hypocenters(print(PAIR))).toEqual(two);
    const five = terminal()([unitOf(PAIR, (xml) => xml.replace(/([\s\S]*)(<Earthquake>[\s\S]*?<\/Earthquake>)/, "$1$2$2$2$2"))]); // 2 つ目を 4 つにする
    expect(hypocenters(five)).toEqual([...two, two[1], two[1]]);
    expect(five).toContain("ほか 1 件");
    expect(five.filter((line) => line.startsWith("津波注意報  "))).toHaveLength(3);
  });
  it("取消は、前の発表を受けた後だけ、その発表の時刻の行が電文の文の下に出る。日が違えば日を添え、時差の書き方が違う発表も日本時間で出る", async () => {
    const received = async (...inputs: readonly Input[]) => { const lines = (await receivedBlocks("2021-08-05T12:57:00+09:00", ...inputs)).flat(); return lines.slice(lines.findIndex((line) => line.includes("取消"))); };
    const issued = (time: string) => ["38-39_02_01_250206_VTSE41.xml", (xml: string) => xml.replace("20151114055157", "20210805103531")
      .replace(/<DateTime>[^<]*/, `<DateTime>${new Date(Date.parse(time)).toISOString().replace(".000", "")}`).replace(/<ReportDateTime>[^<]*/, `<ReportDateTime>${time}`)] as const;
    const cancel = ["38-39_03_01_210805_VTSE41.xml", (xml: string) => xml] as const;
    const block = (...row: string[]) => ["津波注意報を取り消します。", ...row, "VTSE41 ・ ID 20210805103531"];
    expect((await received(issued("2021-08-05T10:36:00+09:00"), cancel)).slice(1)).toEqual(block("取り消したのは 10:36 発表の情報です"));
    expect((await received(issued("2021-08-04T23:50:00+09:00"), cancel)).slice(1)).toEqual(block("取り消したのは 4日 23:50 発表の情報です"));
    for (const utc of ["2021-08-04T16:00:00Z", `2021-08-04T16:00:00.${"0".repeat(44)}Z`]) expect((await received(issued(utc), cancel)).slice(1)).toEqual(block("取り消したのは 01:00 発表の情報です")); // 後ろは 65 字
    // 取消の報の側: 4,097 字の時刻でも行が残り、接頭辞の付いた別の日の時刻が先に在っても日を添えない。
    for (const time of [`<ReportDateTime>2021-08-05T03:56:00.${"0".repeat(4_076)}Z<`, "<jmx:ReportDateTime>2021-08-06T12:56:00+09:00</jmx:ReportDateTime>$&"]) {
      const lines = await received(issued("2021-08-05T10:36:00+09:00"), [cancel[0], (xml) => xml.replace(/<ReportDateTime>[^<]*</, time)]);
      expect(lines.slice(1)).toEqual(block("取り消したのは 10:36 発表の情報です"));
    }
    expect((await received(cancel)).slice(1)).toEqual(block());
  });
});

// 受入条件 P4-TLT-AC04 (2)（合成）。まとめて出す形は short.test.ts と layout11.test.ts。
describe("P4-TLT-T05 一部を読めなかった報の 1 行", () => {
  const same = (xml: string) => xml;
  it("火山の名前の要素が 2 つある噴火警報は末尾の行のすぐ上に 1 行が出て、元の報には出ない", async () => {
    const VOLCANO = "45_01_01_200522_VFVO50.xml", twice = (xml: string) => { const at = xml.indexOf("<Body"); return xml.slice(0, at) + xml.slice(at).replace("<Name>浅間山</Name>", "$&$&"); };
    const [[broken], [whole]] = [await receivedBlocks("2020-05-22T14:25:00+09:00", [VOLCANO, twice]), await receivedBlocks("2020-05-22T14:25:00+09:00", [VOLCANO, same])];
    expect(broken.slice(-2)).toEqual([UNREAD, "VFVO50 ・ 気象庁"]);
    expect(whole.at(-1)).toBe("VFVO50 ・ 気象庁");
    expect(whole).not.toContain(UNREAD);
  });
  it("観測点 A の Sensor が読めない津波情報には出て、続けて受けた観測点 B だけの正常な続報には出ない", async () => {
    const next = (xml: string) => xml.replace("<Serial>4</Serial>", "<Serial>5</Serial>").replace("2011-03-11T06:02:00Z", "2011-03-11T06:05:00Z").replace("<ReportDateTime>2011-03-11T15:02:00", "<ReportDateTime>2011-03-11T15:05:00");
    const [first, second] = await receivedBlocks("2011-03-11T15:06:00+09:00", ["synthetic_VTSE51_fragmentA.xml", (xml) => xml.replace("<Code>20102</Code>", "$&<Sensor><x/></Sensor>")], ["synthetic_VTSE51_fragmentB.xml", next]);
    expect(first.slice(-2)).toEqual([UNREAD, "VTSE51 ・ ID 20110311144640"]);
    expect(second.at(-1)).toBe("VTSE51 ・ ID 20110311144640");
    expect(second).not.toContain(UNREAD);
  });
});

// P4-TOUT-T09 acceptance / P4-TOUT-AC08（合成。見本で 1 通の最大は 77 点）
describe("P4-TOUT-T09 観測点が 1,024 を越える報は、観測した津波を先に残す", () => {
  it("満潮の観測点 1,000 と観測した観測点 30 の VTSE51 は、観測が 30 全部、満潮が電文の順で 994、ほかの数が 6", () => {
    // 見本の観測点は満潮 72・観測 5。最初の区域の先頭に足して 1,000 と 30 にする。
    const add = (xml: string, from: string, count: number, station: (index: number) => string): string => {
      const start = xml.indexOf("<Station>", xml.indexOf(from));
      return `${xml.slice(0, start)}${Array.from({ length: count }, (_, index) => station(index)).join("")}${xml.slice(start)}`;
    };
    const report = reportOf("32-39_11_10_250206_VTSE51.xml", "U-T", (xml) => add(
      add(xml, "<Forecast>", 928, (index) => `<Station><Name>満潮${index}</Name><Code>1</Code><HighTideDateTime>2011-03-11T19:30:00+09:00</HighTideDateTime></Station>`),
      "<Observation>", 25, (index) => `<Station><Name>観測${index}</Name><Code>1</Code><MaxHeight><Condition>観測中</Condition></MaxHeight></Station>`));
    if (report.kind !== "tsunami") throw new Error(report.kind);
    const whole = tsunami("32-39_11_10_250206_VTSE51.xml"), tides = report.areas.flatMap((area) => area.stations.map((station) => station.name));
    expect(report.stations.map((station) => station.name)).toEqual([...Array.from({ length: 25 }, (_, index) => `観測${index}`), ...whole.stations.map((station) => station.name)]);
    expect(tides).toEqual([...Array.from({ length: 928 }, (_, index) => `満潮${index}`), ...whole.areas.flatMap((area) => area.stations.map((station) => station.name))].slice(0, 994));
    expect(report.omitted).toBe(6);
  });
});
