import { describe, expect, it } from "vitest";

import type { RuntimeDisplayChange } from "../../contracts/p2-shared-runtime.types";
import type { ShellCard, ShellRow, ShellState } from "../../contracts/p4-display-shell.types";
import type { DisplayWireSnapshot, EewCard } from "../../contracts/p4-display-wire.types";
import { eewCards } from "../../src/display/screen/eew-cards";
import { screenFrame } from "../../src/display/screen/frame";
import { areaName } from "../../src/display/screen/area-names";
import { rect } from "./screen-fixture";
import { toEewView } from "../../src/units/eew/eew-unit";
import { projectDisplayWire, type DisplayWireState } from "../../src/view-projector/display-wire";
import type { EewArea } from "../display-wire/display-wire-fixture";
import { baseInput, eewStep, eewXml, emptyEew, fixture, quietLosses, wire } from "../display-wire/display-wire-fixture";

type Family = "VXSE43" | "VXSE45";
type Input = readonly [xml: string, family: Family];

// 公開を 1 回ずつ順に重ねる（取消は元の報を先に公開してから、P4-EEW2-T04）
async function play(...publishes: readonly (readonly Input[])[]): Promise<DisplayWireSnapshot> {
  let eew = emptyEew(), previous: DisplayWireState | null = null, snapshot: DisplayWireSnapshot | null = null;
  for (const inputs of publishes) {
    const changes: RuntimeDisplayChange[] = [];
    for (const [xml, family] of inputs) { const step = eewStep(eew, xml, family); eew = step.state; changes.push(...step.displayChanges); }
    const result = await wire({ eew }, changes, previous);
    previous = result.state;
    if (result.kind === "projected") snapshot = result.snapshot;
  }
  if (snapshot == null) throw new Error("no projected snapshot");
  return snapshot;
}
const cardsOf = async (...publishes: readonly (readonly Input[])[]) => eewCards(await play(...publishes), 0).map((make) => make());

const PREFIX = "2099010100";
const AT = (seconds: number) => new Date(Date.parse("2099-01-01T00:00:00+09:00") + seconds * 1000).toISOString().replace(".000Z", "+00:00");
const synth = (index: number, options: Partial<Parameters<typeof eewXml>[0]> = {}): Input =>
  [eewXml({ eventId: `${PREFIX}${String(index).padStart(4, "0")}`, at: AT(index), areas: [["622", "3", "3"]], ...options }), options.family ?? "VXSE43"];
const withEvent = (xml: string, eventId: string) => xml.replace(/<EventID>[^<]*<\/EventID>/, `<EventID>${eventId}</EventID>`);
const OTHER = "20240417999999";

const page = (card: ShellCard, index = 0): readonly ShellRow[] => card.inner?.[index] ?? [];
const height = (rows: readonly ShellRow[]) => rows.reduce((sum, row) => sum + row.height, 0);
const words = (rows: readonly ShellRow[]) => rows.flatMap((row) => row.texts.flatMap((part) => (part.kind === "text" ? [part.text] : part.texts.map((text) => text.text))));
const chips = (rows: readonly ShellRow[]) => rows.flatMap((row) => row.texts.flatMap((part) => (part.kind === "group" && /^(chip|eq)-/.test(part.token ?? "") ? [part.token] : [])));
const areaRows = (card: ShellCard, index = 0) => page(card, index).filter((row) => row.token === "eew-area");
const rowOf = (card: ShellCard, token: string) => page(card).find((row) => row.token === token);
// 区域の行の [札の token, 札の字, 区域名, cd の字か null, 時刻の字か null]
const areaOf = (row: ShellRow) => {
  const [chip, col, time] = row.texts;
  return [chip.kind === "group" ? chip.token : null, chip.kind === "group" ? chip.texts.map((text) => text.text).join("") : null,
    col.kind === "group" ? col.texts[0].text : null, col.kind === "group" ? col.texts[1]?.text ?? null : null, time?.kind === "text" ? time.text : null];
};
const codes = (count: number) => Array.from({ length: 900 }, (_, i) => String(100 + i)).filter((code) => areaName("forecastLocalE", code) != null).slice(0, count);
const NAME = (code: string) => areaName("forecastLocalE", code);

// P4-EEW2-T04 受入条件（P4-EEW2-AC08）: カードの種類（表 §4.1）
describe("P4-EEW2-T04 AC08: the kinds of EEW cards", () => {
  it("大カード（37_01_02）: 高さ 1000、見出しは大きい警報の字、最大予測震度の札がいちばん大きい、「程度」と行動の文を出さない。続報で id は変わらない", async () => {
    const [first] = await cardsOf([[fixture("77_01_01_240613_VXSE45"), "VXSE45"]]);
    const [big] = await cardsOf([[fixture("77_01_01_240613_VXSE45"), "VXSE45"], [fixture("37_01_02_240613_VXSE43"), "VXSE43"]]);
    expect(big.id).toBe(first.id);
    expect([big.token, big.slot, big.report, big.cancelHeight]).toEqual(["eew-big", 0, "warning", null]);
    expect(height(page(big))).toBe(1000);
    expect(page(big)[1].texts).toEqual([{ kind: "text", text: "緊急地震速報（警報）", token: "eew-title-big" }]);
    expect(rowOf(big, "eew-cardhead")?.texts).toEqual([{ kind: "text", text: "第2報", token: "eew-serial-big" }, { kind: "text", text: "23:15:10 発表", token: "eew-time-big" }]);
    expect(chips(page(big))[0]).toMatch(/^chip-large-/);
    // 「最大予測震度」は札の上の 1 行（EewCard の preview:6・7）
    expect(page(big).slice(5, 8).map((row) => [row.token, row.height])).toEqual([["eew-labelrow", 37.5], ["eew-pad", 12], ["eew-maxrow", 140]]);
    expect(words(page(big)).join("")).not.toMatch(/程度|警戒/);
    // 37_01_02 の Magnitude 6.6 と Coordinate の深さ −40000（m）
    expect(words(page(big))).toEqual(expect.arrayContaining(["23:15:10 発表", "震源 豊後水道", "M6.6 深さ 40km"]));
  });

  it("2 件（37_01_02 と、EventID を替えた 77_01_01）: 高さ 492、予報は is-forecast、札 A・B。3 件以上: 322 で一覧を出さない", async () => {
    const two = await cardsOf([[fixture("37_01_02_240613_VXSE43"), "VXSE43"], [withEvent(fixture("77_01_01_240613_VXSE45"), OTHER), "VXSE45"]]);
    expect(two.map((card) => [card.token, card.slot, height(page(card)), chips(page(card))[0]])).toEqual([
      ["eew-small", 0, 492, "eq-a"], ["eew-small-forecast", 1, 492, "eq-b"]]);
    expect(rowOf(two[0], "eew-listhead")?.texts).toEqual([{ kind: "text", text: "予測震度と到達予想時刻", token: "eew-label" }, { kind: "text", text: "ほか 32 区域", token: "eew-time" }]);
    // 札の横に「最大予測震度」と地域、一覧の札は is-xs（EewCardSmall の preview:83〜100）
    expect([rowOf(two[0], "eew-maxrow")?.texts[1], areaOf(areaRows(two[0])[0])[0]]).toEqual([
      { kind: "group", token: "eew-stack", texts: [{ kind: "text", text: "最大予測震度", token: "eew-label" }, { kind: "text", text: NAME("622"), token: "eew-region-small" }] }, "chip-xs-i6m"]);
    const three = await cardsOf([synth(1), synth(2), synth(3)]);
    expect(three.map((card) => [height(page(card)), page(card).some((row) => row.token === "eew-listhead" || row.token === "eew-area")]))
      .toEqual([[322, false], [322, false], [322, false]]);
  });

  // 警報の取消の本文は字の間 −0.04em で 400 なら 464.41px、700 なら 467.41px で、どちらも 488px に 1 行（太さの取り違えはここでは落ちない。P4-LS-AC08）
  // 1 件の取消は、右の列に生きている別の地震（synth(9)）が後から入ると、大きい形のまま手前に残る（P4-CCD-AC01 (5)）
  it("取消: 1 件は大きい形（札なし、中身の高さ 310・347.5・392.5）、2 件の中の取消は小さい形で、短い字の組 259.5・長い字の組 297", async () => {
    const [one] = await cardsOf([[fixture("37_01_02_240613_VXSE43"), "VXSE43"]], [[fixture("37_01_03_240613_VXSE43"), "VXSE43"]], [synth(9)]);
    expect([one.token, one.report, one.cancelHeight, height(page(one))]).toEqual(["eew-big-cancel", "cancel", 310, 310]);
    expect(chips(page(one))).toEqual(["chip-mid-cancel"]);
    expect(words(page(one))).toEqual(["緊急地震速報（警報）", "取消", "震源 豊後水道", "23:15:10 発表", "緊急地震速報（警報）を取り消します。", "23:17 取消"]);
    const short = await cardsOf([[fixture("37_01_02_240613_VXSE43"), "VXSE43"], synth(1)], [[fixture("37_01_03_240613_VXSE43"), "VXSE43"]]);
    const small = short.find((card) => card.report === "cancel")!;
    expect([small.token, small.cancelHeight, chips(page(small))]).toEqual(["eew-small-cancel", 259.5, ["eq-a", "chip-mid-cancel"]]);
    // 長い字の組: 震源名 10 字と予報の取消の本文（DS-EEWS-19）
    const kumamoto = fixture("77_01_01_240613_VXSE45").replace(/(<Hypocenter><Area><Name>)[^<]*/, "$1熊本県天草・芦北地方");
    const long = await cardsOf([[kumamoto, "VXSE45"], synth(1)],
      [[fixture("77_01_33_240613_VXSE45"), "VXSE45"]]);
    const longCancel = long.find((card) => card.report === "cancel")!;
    expect([words(page(longCancel))[3], longCancel.cancelHeight]).toEqual(["震源 熊本県天草・芦北地方", 297]);
    // 大きい形の予報の取消（本文 2 行）と長い字の組（震源 36px で 2 行・本文 2 行）。図の値（DS-EEWS-22・23）
    const [forecastOne] = await cardsOf([[fixture("77_01_01_240613_VXSE45"), "VXSE45"]], [[fixture("77_01_33_240613_VXSE45"), "VXSE45"]], [synth(9)]);
    const [longOne] = await cardsOf([[kumamoto, "VXSE45"]], [[fixture("77_01_33_240613_VXSE45"), "VXSE45"]], [synth(9)]);
    expect([forecastOne.cancelHeight, longOne.cancelHeight]).toEqual([347.5, 392.5]);
  });

  it("最終報: 小さいカードは「最終報」、大カードは「第N報・最終」。訓練は札を塗らず「訓練」を置き、訓練の取消は見出しの行に「訓練」", async () => {
    const finalBody = (body: string) => `${body}<NextAdvisory>この情報をもって、緊急地震速報：最終報とします。</NextAdvisory>`;
    const [big] = await cardsOf([synth(1, { family: "VXSE45", body: finalBody })]);
    expect(rowOf(big, "eew-cardhead")?.texts[0]).toEqual({ kind: "text", text: "第1報・最終", token: "eew-serial-big" });
    const two = await cardsOf([synth(1, { family: "VXSE45", body: finalBody }), synth(2)]);
    // 同じ公開に入った 2 件は、最終報で初めて警報になった地震が後に置かれる（P4-EHR-AC06 (41)）
    expect(two.map((card) => page(card)[1].texts[2])).toEqual(["第1報", "最終報"].map((text) => ({ kind: "text", text, token: "eew-serial" })));
    const [train] = await cardsOf([synth(1, { status: "訓練", areas: [["622", "4", "4"]] })]);
    expect([train.token, chips(page(train))[0], areaOf(areaRows(train)[0])[0]]).toEqual(["eew-big-train", "chip-large-train", "chip-small-train"]);
    expect(rowOf(train, "eew-labelrow")?.texts).toEqual([{ kind: "text", text: "最大予測震度", token: "eew-label" }, { kind: "text", text: "訓練", token: "eew-train" }]);
    // 小さいカードの「訓練」は「最大予測震度」の字の行に入り、地域（「山梨県東部・富士五湖」）は列の幅 376px に 1 行（EewCardSmall の preview:163〜165）
    const [trainSmall] = await cardsOf([synth(1, { status: "訓練", areas: [["412", "4", "4"]] }), synth(2), synth(3)]);
    expect([rowOf(trainSmall, "eew-maxrow")?.height, rowOf(trainSmall, "eew-maxrow")?.texts[1]]).toEqual([80, { kind: "group", token: "eew-stack-train",
      texts: [{ kind: "text", text: "最大予測震度", token: "eew-label" }, { kind: "text", text: "訓練", token: "eew-train" }, { kind: "text", text: NAME("412"), token: "eew-region-small" }] }]);
    const [cancelled] = await cardsOf([synth(1, { status: "訓練" })], [synth(1, { status: "訓練", serial: 2, cancel: true })], [synth(9)]);
    expect(page(cancelled)[1].texts.at(-1)).toEqual({ kind: "text", text: "訓練", token: "eew-train" });
  });

  it("件数の箱（screenFrame）: 6 枚で omitted 1・10 の矩形、omitted 0 と 5 枚以下で null", async () => {
    const shell: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
    const moreOf = async (count: number) => screenFrame({ state: { snapshot: await play(Array.from({ length: count }, (_, i) => synth(i + 1))), unsupported: false, changed: [], detail: null },
      nowMs: 0, page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell, silent: false, map: null, tsunamiLines: null }).more;
    expect(await moreOf(7)).toEqual({ text: "緊急地震速報 ほか 1 件", rect: { x: 784.8, y: 863, w: 350.4, h: 80 } });
    const ten = await moreOf(16);
    expect([ten?.text, ten?.rect.x, ten?.rect.y, ten?.rect.w, ten?.rect.h].map((value) => (typeof value === "number" ? Math.round(value * 10) / 10 : value)))
      .toEqual(["緊急地震速報 ほか 10 件", 773.4, 863, 373.2, 80]);
    expect([await moreOf(6), await moreOf(5)]).toEqual([null, null]);
  });
});

// P4-EEW2-T04 受入条件（P4-EEW2-AC09）: 区域の行の札と字（表 §4.2）
describe("P4-EEW2-T04 AC09: the chips and texts of the area rows", () => {
  const plum = fixture("77_02_01_260101_VXSE45_PLUM");
  const kind = (code: string, kindCode: string) => (xml: string) =>
    xml.replace(`<Code>${code}</Code>`, `<Code>${code}</Code><Category><Kind><Name>区分</Name><Code>${kindCode}</Code></Kind></Category>`);

  it("77_02_01 そのまま: 仮定震源要素の報で区分コードの無い区域は値、Condition は 2 行目で行は 75、見出しは「予測震度」で時刻の列なし", async () => {
    const [card] = await cardsOf([[plum, "VXSE45"]]);
    const rows = areaRows(card);
    // 区域名は G0 の表から引く（手製の fixture の区域名の字は使わない）
    expect(rows.map(areaOf)).toEqual([["chip-small-i5m", "5弱", NAME("360"), "ＰＬＵＭ法で推定", null], ["chip-small-i4", "4", NAME("350"), "既に主要動到達と推測", null]]);
    // 大カードの行の間 12（DS-CSS-08）。時刻の列が無いので列は 400px で、Condition は 1 行
    expect(rows.map((row) => row.height)).toEqual([12 + 75, 12 + 75]);
    expect(rowOf(card, "eew-listhead")?.texts).toEqual([{ kind: "text", text: "予測震度", token: "eew-label" }]);
    expect(words(page(card))).toContain("震源は調査中です");
  });

  it("区分コードを足した合成（09・05・01）: 09 と表外 05 は値、01 は破線の「−」。01 で予想震度 0 の区域も「−」", async () => {
    const [card] = await cardsOf([[kind("360", "09")(kind("350", "01")(plum)), "VXSE45"]]);
    expect(areaRows(card).map((row) => areaOf(row).slice(0, 2))).toEqual([["chip-small-i5m", "5弱"], ["chip-small-pending", "−"]]);
    const [other] = await cardsOf([[kind("360", "05")(plum), "VXSE45"]]);
    expect(areaOf(areaRows(other)[0]).slice(0, 2)).toEqual(["chip-small-i5m", "5弱"]);
    const zero = kind("350", "01")(plum).replace("<ForecastInt><From>4</From><To>4</To></ForecastInt>", "<ForecastInt><From>0</From><To>0</To></ForecastInt>");
    const [plumZero] = await cardsOf([[zero, "VXSE45"]]);
    expect(areaOf(areaRows(plumZero).find((row) => areaOf(row)[2] === NAME("350"))!).slice(0, 2)).toEqual(["chip-small-pending", "−"]);
  });

  it("37_01_02（区分コード 19 の 3 区域）: 震源のある報で 19 の区域は値を出し時刻の字を持たない、ほかは到達予想時刻", async () => {
    const [card] = await cardsOf([[fixture("37_01_02_240613_VXSE43"), "VXSE43"]]);
    const rows = (card.inner ?? []).flatMap((rows) => rows.filter((row) => row.token === "eew-area")).map(areaOf);
    // 19 の区域（622・632・760）は ArrivalTime を持つが、時刻の字を出さない。10 の区域（620）は到達予想時刻
    const of = (code: string) => rows.find((row) => row[2] === NAME(code))!;
    expect(["622", "632", "760"].map((code) => [String(of(code)[0]).startsWith("chip-small-i"), of(code)[4]])).toEqual([[true, null], [true, null], [true, null]]);
    expect(of("620")[4]).toBe("23:15:12");
  });

  it("震源のある報で到達予想時刻の出る区域の、区域名と Condition の列は 250px（488−72−10−10−146、DS-CSS-08）で、入らない字は折って行の高さを中身に合わせる。「以上」の札の行は 60", async () => {
    const cond = (code: string, value: string) => (xml: string) => xml.replace(new RegExp(`(<Code>${code}</Code>[\\s\\S]*?</ForecastInt>)`), `$1<ArrivalTime>2099-01-01T09:00:00+09:00</ArrivalTime><Condition>${value}</Condition>`);
    // 幅は字の間 −0.04em を足した値（P4-LS-AC03）。「既に主要動到達と推測」は 288px で 250px に入らず 2 行、8 字と読点は 247.23px で 1 行（行の中の間 16 の 244px なら 2 行）、36 byte の字（12 字、WIRE_LIMITS.condition の上限）は 2 行（DS-EEW-26）
    // 数字 12 字は 259.2px で 250px に入らず 2 行（ヘルツの P1:「0」14 字の見積もり 231px が字の間 0 の実測 319.2px より小さかった）。11 字の 237.6px は 1 行で入る。「W」9 字は本物の書体の英大文字の最大 1.0em で数えて 259.2px、2 行（smoke の英大文字の Fail）
    const [card] = await cardsOf([synth(1, { areas: [["622", "4", "4"], ["620", "4", "4"], ["632", "4", "4"], ["760", "5-", "over"], ["631", "4", "4"], ["621", "4", "4"], ["630", "4", "4"]],
      body: (body) => cond("630", "W".repeat(9))(cond("621", "0".repeat(11))(cond("631", "0".repeat(12))(cond("632", "震".repeat(12))(cond("620", `${"震".repeat(8)}、`)(cond("622", "既に主要動到達と推測")(body)))))) })]);
    const of = (code: string) => (card.inner ?? []).flat().find((row) => row.token === "eew-area" && areaOf(row)[2] === NAME(code))!;
    expect([of("622").height, of("620").height, of("632").height, of("760").height, of("631").height, of("621").height, of("630").height]).toEqual([12 + 3 * 37.5, 12 + 2 * 37.5, 12 + 3 * 37.5, 12 + 60, 12 + 3 * 37.5, 12 + 2 * 37.5, 12 + 3 * 37.5]);
    expect(areaOf(of("760")).slice(0, 2)).toEqual(["chip-small-i5m", "5弱以上"]);
  });

  // P4-TLT-T07（今の決まりを守る、AC05 (5)）
  it("弱い順に届いた区域を強い順に並べる", async () => {
    const [card] = await cardsOf([synth(1, { areas: [["622", "3", "3"], ["632", "4", "4"], ["631", "5-", "5-"]] })]);
    expect(areaRows(card).map((row) => areaOf(row)[1])).toEqual(["5弱", "4", "3"]);
  });

  it("予想震度 0 ちょうどの区域は実線の枠の「0」、段が不明の区域は破線の「不明」", async () => {
    const [card] = await cardsOf([synth(1, { areas: [["622", "4", "4"], ["632", "0", "0"], ["631", "不明", "不明"]] })]);
    expect(areaRows(card).map((row) => areaOf(row).slice(0, 2))).toEqual([["chip-small-i4", "4"], ["chip-small-zero", "0"], ["chip-small-pending", "不明"]]);
  });
});

// P4-EEW2-T04 受入条件（P4-EEW2-AC10）: 行の数とページ（表 §4.3、100%）
describe("P4-EEW2-T04 AC10: the area rows of the two-card form and the pages of the big card", () => {
  const twoCard = async (areas: readonly EewArea[], body?: (xml: string) => string) => (await cardsOf([synth(1, { areas, body }), synth(2)]))[0];
  const bottom = (card: ShellCard) => { const rows = page(card); const last = rows.map((row) => row.token).lastIndexOf("eew-area"); return height(rows.slice(0, last + 1)); };
  // 一覧の上限（カードの高さ 492 − 14、P4-ETL-D-BOTTOM）。発表時刻は M と深さの行の右へ移る
  const LIST_END = 478;
  const conditions = (...list: string[]) => (xml: string) => list.reduce((text, code) =>
    text.replace(new RegExp(`(<Code>${code}</Code>[\\s\\S]*?</ForecastInt>)`), "$1<ArrivalTime>2099-01-01T09:00:00+09:00</ArrivalTime><Condition>既に主要動到達と推測</Condition>"), xml);

  // 2 件のカードは DS の形（「最大予測震度」の字のある 80px の札の行、一覧の札 is-xs 64×40 で 1 行の行は 48、EewCardSmall の preview:83〜103）。表 §4.3 の「無いカード 3 行」と同じ
  it("40px の札の行だけの報は 3 行、75px の行を含む報は入るだけ、次の行を足すと一覧の上限を越える", async () => {
    const areas = codes(8).map((code): EewArea => [code, "4", "4"]);
    const only44 = await twoCard(areas);
    expect(areaRows(only44)).toHaveLength(3);
    expect(bottom(only44)).toBeLessThanOrEqual(LIST_END);
    expect(bottom(only44) + 8 + 40).toBeGreaterThan(LIST_END);
    expect(bottom(only44)).toBe(442.5);
    // 到達予想時刻のある区域の Condition は 258px（488−64−10−10−146）に入らず 2 行で、行は 3 行分。1 行だけ入り、下端は 419
    const mixed = await twoCard(areas, conditions(areas[0][0], areas[1][0]));
    expect(areaRows(mixed).map((row) => row.height)).toEqual([8 + 3 * 37.5]);
    expect(bottom(mixed)).toBe(419);
    expect(bottom(mixed) + 8 + 3 * 37.5).toBeGreaterThan(LIST_END);
  });

  // 作者の裁定 2026-12-15 夜（e0-left-clock の問い 2 A）。切らないと、いちばん強い区域の行が入らず一覧が 1 行も出なかった（ヘルツの 3 巡目の P2、smoke の 96 byte の Condition）。
  // C0 の後に condition を 36 byte にした（統合担当の決め 2026-12-15 夜）。上限いっぱいの字で幅が最大になるのは英大文字（1.0em）の 36 字
  // 到達予想時刻を付けるのは、一覧の上限が 478px になって、時刻の無い広い欄では 36 字が 3 行に全部入るため（P4-ETL-AC04 (1)）
  it("2 件のカードで一覧の置き場に入らない Condition（英大文字 36 字、36 byte、到達予想時刻あり）は行の数を減らして「…」で切り、いちばん強い区域の行が出る", async () => {
    const card = await twoCard(codes(2).map((code): EewArea => [code, "4", "4"]),
      (xml) => xml.replace(new RegExp(`(<Code>${codes(1)[0]}</Code>[\\s\\S]*?</ForecastInt>)`), `$1<ArrivalTime>2099-01-01T09:00:00+09:00</ArrivalTime><Condition>${"W".repeat(36)}</Condition>`));
    const [first] = areaRows(card);
    expect(areaOf(first)[2]).toBe(NAME(codes(1)[0]));
    expect(areaOf(first)[3]?.replaceAll("\n", "")).toMatch(/^W+…$/);
    expect(bottom(card)).toBeLessThanOrEqual(LIST_END);
  });

  // 作者の答え 2026-12-16 12:1x「2 件の形も 1 行は残す」: 2 件の形で震源名が上限いっぱい（漢字 64 字・英大文字 192 字）、区域 412・622 を同じ予測震度 4（e0-fit-r5 の P2-1）
  for (const hypocenter of ["震".repeat(64), "W".repeat(192)]) it(`2 件の形で震源名 ${hypocenter.length} 字でも震源の行を「…」で切り、一覧の 1 行が一覧の上限より上に出る`, async () => {
    const [card] = await cardsOf([synth(1, { hypocenter, areas: [["412", "4", "4"], ["622", "4", "4"]] }), synth(2)]);
    expect(words(page(card)).find((value) => value.startsWith("震源"))).toMatch(/…$/);
    expect(areaRows(card).length).toBeGreaterThanOrEqual(1);
    expect(bottom(card)).toBeLessThanOrEqual(LIST_END);
    expect(height(page(card))).toBe(492);
  });

  // 作者の裁定 2026-12-16 問い 2 A の場面: 11:00 1 件、震源名 W 192 字、M6.6・深さ 40km、区域 412・622 を同じ予測震度 4。切らないと見出しが 910px で一覧が出ず、「1/2」がカードの下端の外に出た
  it("大カードで見出しの字が置き場に入らないときは震源の行を減らして「…」で切り、一覧の 1 行と下の行がカードの中に残る", async () => {
    const [big] = await cardsOf([synth(1, { hypocenter: "W".repeat(192), areas: [["412", "4", "4"], ["622", "4", "4"]],
      body: (xml) => xml.replace(/-30000\//, "-40000/").replace(/>5\.8</, ">6.6<") })]);
    // 「震源」の後の空白で折れ、行の最後の空白は出ない（P4-EEWL-AC07 (1)）
    expect(words(page(big)).find((value) => value.startsWith("震源"))?.replace("震源\n", "震源 ").replaceAll("\n", "")).toMatch(/^震源 W+…$/);
    expect(words(page(big))).toContain("M6.6 深さ 40km");
    expect(areaRows(big).length).toBeGreaterThanOrEqual(1);
    expect(big.inner?.every((rows) => height(rows) === 1000 && rows.at(-1)?.token === "eew-foot")).toBe(true);
  });

  // ヘルツの 5 巡目の P1: 12:00 同じ場面で区域 622・412 の順、412 だけ Condition あり。先頭の行の分だけ残すと、2 ページ目の 412（124.5px）で「2/2」がカードの下端の外に出た。順を逆にしても同じ
  for (const order of [["622", "412"], ["412", "622"]]) it(`大カードで区域 ${order.join("・")} の順、412 だけ Condition があっても、どのページも行がカードの中に入りページの表示が残る`, async () => {
    const [big] = await cardsOf([synth(1, { hypocenter: "W".repeat(192), areas: order.map((code): EewArea => [code, "4", "4"]),
      body: (xml) => xml.replace(/-30000\//, "-40000/").replace(/>5\.8</, ">6.6<").replace(/(<Code>412<\/Code>[\s\S]*?<\/ForecastInt>)/, `$1<Condition>${"W".repeat(36)}</Condition>`) })]);
    expect((big.inner ?? []).flatMap((rows) => rows.filter((row) => row.token === "eew-area"))).toHaveLength(2);
    for (const rows of big.inner ?? []) {
      expect(height(rows)).toBe(1000);
      expect(rows.at(-1)?.token).toBe("eew-foot");
    }
  });

  it("大カードの一覧は入らない行を次のページへ送り、16 ページは点、17 ページは字だけ", async () => {
    const [sixteen] = await cardsOf([synth(1, { areas: codes(112).map((code): EewArea => [code, "3", "3"]) })]);
    expect(sixteen.inner).toHaveLength(16);
    expect(page(sixteen, 15).at(-1)?.texts.map((part) => (part.kind === "text" ? part.text : part.token))).toEqual(["16/16", "eew-dots"]);
    expect(sixteen.inner?.every((rows) => height(rows) === 1000)).toBe(true);
    const [seventeen] = await cardsOf([synth(1, { areas: codes(113).map((code): EewArea => [code, "3", "3"]) })]);
    expect(seventeen.inner).toHaveLength(17);
    expect(page(seventeen).at(-1)?.texts).toEqual([{ kind: "text", text: "1/17", token: "eew-time-big" }]);
  });
});

// P4-EEW2-T04 受入条件（P4-EEW2-AC11）: 区域の無い報と予測の無い報（表 §4.4）
describe("P4-EEW2-T04 AC11: reports without areas or predictions", () => {
  const detect = (text: string) => (body: string) => `${body.replace(/<OriginTime>[^<]*<\/OriginTime>/, "")}<Text>${text}</Text>`;

  it("最大予測震度のみの報: M・深さ・一覧を出さず場所の文を出し、場所が無ければ場所の行を詰める", async () => {
    const [card] = await cardsOf([synth(1, { family: "VXSE45", areas: [], body: detect("強い揺れを検知\n千葉県銚子市付近　で検知") })]);
    const text = words(page(card));
    expect(text).toEqual(expect.arrayContaining(["千葉県銚子市付近", "震源は調査中です"]));
    expect(page(card).some((row) => row.token === "eew-listhead" || row.token === "eew-area")).toBe(false);
    expect(text.join("")).not.toMatch(/M5|深さ/);
    const [none] = await cardsOf([synth(1, { family: "VXSE45", areas: [], body: detect("強い揺れを検知") })]);
    expect(page(none).filter((row) => row.token === "eew-line")).toHaveLength(page(card).filter((row) => row.token === "eew-line").length - 1);
  });

  it("小さいカードの最大予測震度のみの報: 札の行は中身の高さで、発表時刻の上の空きは 3 件で 76.5・84.5・34、2 件で 250.5・258.5・208（DS-EEWS-08）", async () => {
    // 場所の文 8 字・無し・12 字（34px で 376px に入らず 2 行）
    const places = ["千葉県銚子市付近", null, "千葉県銚子市東方沖合付近"];
    const detectCard = (place: string | null) => synth(1, { family: "VXSE45", areas: [], body: detect(`強い揺れを検知${place == null ? "" : `\n${place}　で検知`}`) });
    // 発表時刻の行の上の詰め物（最後の行の下端から発表時刻の上端まで）
    const room = (card: ShellCard) => page(card).at(-2)!.height;
    const three = await Promise.all(places.map(async (place) => (await cardsOf([detectCard(place), synth(2), synth(3)]))[0]));
    expect(three.map((card) => [rowOf(card, "eew-maxrow")!.height, room(card)])).toEqual([[80, 76.5], [72, 84.5], [122.5, 34]]);
    const two = await Promise.all(places.map(async (place) => (await cardsOf([detectCard(place), synth(2)]))[0]));
    expect(two.map(room)).toEqual([250.5, 258.5, 208]);
  });

  // 作者の裁定 2026-12-15 夜（e0-left-clock の問い 2 A）: 置き場に入らない字は行の数に上限を置き「…」で切る。発表時刻と取消の時刻の行は残す
  it("置き場に入らない字: 3 件の小さいカードの場所の文 34 字は 2 行で「…」、取消の本文 64 字は 2 行で「…」、どちらも 322 に入り時刻の行が残る", async () => {
    const place = "東".repeat(34);
    const [detectOnly] = await cardsOf([synth(1, { family: "VXSE45", areas: [], body: detect(`強い揺れを検知\n${place}　で検知`) }), synth(2), synth(3)]);
    const region = rowOf(detectOnly, "eew-maxrow")!.texts[1];
    expect([height(page(detectOnly)), rowOf(detectOnly, "eew-maxrow")!.height, region.kind === "group" ? region.texts[1].text.replaceAll("\n", "") : null])
      .toEqual([322, 122.5, `${"東".repeat(21)}…`]);
    expect(words([page(detectOnly).at(-1)!])[0]).toMatch(/ 発表$/);
    const long = fixture("37_01_03_240613_VXSE43").replace("緊急地震速報（警報）を取り消します。", "取".repeat(64));
    const three = await cardsOf([[fixture("37_01_02_240613_VXSE43"), "VXSE43"], synth(1), synth(2)], [[long, "VXSE43"]]);
    const cancel = three.find((card) => card.report === "cancel")!;
    const cut = rowOf(cancel, "eew-text")!;
    expect([cancel.cancelHeight, { ...cut.texts[0], text: words([cut])[0].replaceAll("\n", "") }]).toEqual([297, { kind: "text", text: `${"取".repeat(31)}…`, token: null }]);
    expect(words(page(cancel)).at(-1)).toBe("23:17 取消");
  });

  it("予測震度の無い報は破線の「不明」、区域 0 件の報は札に値を出し地域名と一覧の見出しを空ける", async () => {
    const [noPrediction] = await cardsOf([synth(1, { body: (body) => body.replace(/<Intensity>[\s\S]*<\/Intensity>/, "") })]);
    expect(page(noPrediction).find((row) => row.token === "eew-maxrow")?.texts[0]).toEqual({ kind: "group", token: "chip-large-pending", texts: [{ kind: "text", text: "不明", token: null }] });
    const [empty] = await cardsOf([synth(1, { family: "VXSE45", areas: [] })]);
    const maxRow = rowOf(empty, "eew-maxrow")!;
    expect(maxRow.texts[0]).toMatchObject({ token: "chip-large-i5m" });
    expect(maxRow.texts[1]).toEqual({ kind: "text", text: "", token: "eew-region" });
    expect(rowOf(empty, "eew-listhead")?.texts).toEqual([]);
  });
});

// P4-EEWL-T01 受入条件（P4-EEWL-AC02〜AC05）: 取消の本文の [行の字の列, カードの高さ]。欄は 488px、字は 30px
describe("P4-EEWL-T01 AC02-AC05: the lines of the cancel text are the lines the card shows", () => {
  it("計算で決めた行が改行で区切られて出て、カードの高さはその行の数から出る", async () => {
    const sample = fixture("37_01_03_240613_VXSE43");
    const cancelOf = async (body: string, others: readonly Input[] = []) => {
      const cards = await cardsOf([[fixture("37_01_02_240613_VXSE43"), "VXSE43"], ...others], [[sample.replace("緊急地震速報（警報）を取り消します。", body), "VXSE43"]],
        ...(others.length === 0 ? [[synth(9)]] : [])); // 1 件の取消を手前の大きい形に残す（P4-CCD-AC01 (5)）
      const card = cards.find((item) => item.report === "cancel")!;
      return [words([rowOf(card, "eew-text")!])[0].split("\n"), card.cancelHeight] as const;
    };
    const mistaken = "誤報のため、緊急地震速報（警報）を取り消します。強い揺れは来ません。";
    const [marks, marksHeight] = await cancelOf("。".repeat(30));
    expect({
      a: await cancelOf(mistaken),
      b: await cancelOf(mistaken, [synth(1), synth(2)]),
      c: await cancelOf("先ほどの、緊急地震速報（地震動予報）を取り消します。"),
      d: await cancelOf("震\t\n震\u2028震  震"),
      e: await cancelOf(`${"震".repeat(16)}0。`),
      f: [marks.length, marks.every((line) => line.length <= 28), marks.join(""), marksHeight],
      g: await cancelOf(`誤報のため、${"震".repeat(20)}`),
      h: await cancelOf(`${"震".repeat(15)}0」。」`),
      i: await cancelOf(`震${"\u3000".repeat(24)}。`),
      j: await cancelOf(`${"震".repeat(10)}\u3000${"震".repeat(10)}`),
      k: await cancelOf(`震（${"震".repeat(15)}0」`),
    }).toEqual({
      a: [["誤報のため、緊急地震速報（警報）", "を取り消します。", "強い揺れは来ません。"], 385],
      b: [["誤報のため、緊急地震速報（警報）", "を取り消します。強い揺れは来ませ…"], 297],
      c: [["先ほどの、緊急地震速報（地震動予報）", "を取り消します。"], 347.5],
      d: [["震 震 震 震"], 310],
      e: [["震".repeat(16), "0。"], 347.5],
      f: [2, true, "。".repeat(30), 347.5],
      g: [["誤報のため、", "震".repeat(16), "震".repeat(4)], 385],
      h: [["震".repeat(15), "0」。」"], 347.5],
      i: [["震", "。"], 347.5],
      j: [["震".repeat(10), "震".repeat(10)], 347.5],
      k: [["震", `（${"震".repeat(15)}0」`], 347.5],
    });
  });
});

// P4-CCD-T01 受入条件（P4-CCD-AC01・AC02）: 公開の列ごとの、カードの出る所（手前か右の列か）と矩形。並びは届いたカードの順
describe("P4-CCD-T01 AC01 AC02: the cancel cards go down to the right column in the low form", () => {
  const WARNING: Input = [fixture("37_01_02_240613_VXSE43"), "VXSE43"], CANCEL: Input = [fixture("37_01_03_240613_VXSE43"), "VXSE43"];
  const cancelled = (index: number): Input => synth(index, { serial: 2, cancel: true });
  const shell: ShellState = { open: false, raised: [], rightRaised: false, rightCards: false, eew: [], report: [], base: [] };
  const frameOf = (snapshot: DisplayWireSnapshot) => screenFrame({ state: { snapshot, unsupported: false, changed: [], detail: null }, nowMs: 0, page: { left: 0, right: 0 }, stopped: { left: false, right: false }, innerPage: {}, shell, silent: false, map: null, tsunamiLines: null });
  const seen = (snapshot: DisplayWireSnapshot) => { const frame = frameOf(snapshot); return snapshot.current.eew.wire.cards.map((item) => {
    const card = frame.cards.find(({ id }) => id === `eew:${item.operation}:${item.eventId}`)!;
    expect(height(card.rows)).toBe(card.rect.h);
    return [card.layer === "top" ? "手前" : card.dimmed ? "暗い" : "列", card.rect];
  }); };
  // カードが 10 分で消えた後と、列が替わった後の値（合成）。places は残すカードの列と段で、null は消えたカード
  const withCards = (snapshot: DisplayWireSnapshot, change: (card: EewCard, i: number) => readonly EewCard[]): DisplayWireSnapshot => {
    const { eew } = snapshot.current;
    return { ...snapshot, current: { ...snapshot.current, eew: { ...eew, wire: { ...eew.wire, cards: eew.wire.cards.flatMap(change) } } } };
  };
  const placed = (snapshot: DisplayWireSnapshot, places: readonly (EewCard["slot"] | null)[]) => withCards(snapshot, (card, i) => { const slot = places[i]; return slot == null ? [] : [{ ...card, slot }]; });
  const RIGHT = ([0, 1, 2] as const).map((row) => ({ column: "right", row }) as const), LEFT = ([0, 1, 2] as const).map((row) => ({ column: "left", row }) as const);
  const right = (y: number, h: number) => rect(1340, y, 540, h);

  it("右の列が全部取消で 2 枚までの間だけ下り、生きている速報が右の列に入ると手前へ戻る", async () => {
    const one = await play([WARNING], [CANCEL]);
    expect([seen(one), words(frameOf(one).cards[0].rows)]).toEqual([[["列", right(40, 200.5)]],
      ["取消", "緊急地震速報（警報）", "震源 豊後水道", "23:15:10 発表", "　23:17 取消", "緊急地震速報（警報）を取り消します。"]]);
    expect(seen(await play([[fixture("77_01_01_240613_VXSE45"), "VXSE45"]], [[fixture("77_01_33_240613_VXSE45"), "VXSE45"]]))).toEqual([["列", right(40, 238)]]);
    // 文が空ならほかのページと同じ形。いちばん高い形は震源 2 行と文 3 行で、越えた字は「…」（P4-CCD-RES-01）
    expect(seen(withCards(one, (card) => [{ ...card, cancel: card.cancel == null ? null : { ...card.cancel, text: null } }]))).toEqual([["列", right(40, 151)]]);
    const tallest = await play([[WARNING[0].replace(/(<Hypocenter><Area><Name>)[^<]*/, `$1${"震".repeat(64)}`), "VXSE43"]], [[CANCEL[0].replace("緊急地震速報（警報）を取り消します。", "取".repeat(64)), "VXSE43"]]);
    expect([seen(tallest), words(frameOf(tallest).cards[0].rows).filter((value) => value.endsWith("…")).map((value) => value.split("\n").length)]).toEqual([[["列", right(40, 313)]], [2, 3]]);
    const beside = await play([WARNING, synth(1)], [CANCEL]);
    expect(seen(beside)).toEqual([["手前", right(40, 259.5)], ["手前", right(548, 492)]]);
    expect(seen(placed(beside, [RIGHT[0], null]))).toEqual([["列", right(40, 200.5)]]);
    expect(seen(await play([WARNING], [CANCEL], [synth(1)]))).toEqual([["手前", right(40, 310)], ["手前", right(548, 492)]]);
    expect(seen(await play([WARNING, synth(1)], [CANCEL, cancelled(1)]))).toEqual([["列", right(40, 200.5)], ["列", right(257.5, 200.5)]]);
    const three = await play([WARNING, synth(1), synth(2)], [CANCEL, cancelled(1), cancelled(2)]);
    expect(seen(three).map(([place]) => place)).toEqual(["手前", "手前", "手前"]);
    expect(seen(placed(three, [null, RIGHT[0], RIGHT[1]]))).toEqual([["列", right(40, 200.5)], ["列", right(257.5, 200.5)]]);
    // 左の列の 2 枚は続いている速報。取消の前と同じ矩形で残り、1 枚が右の列へ移ると取消は手前へ戻る
    const before = seen(placed(await play([WARNING, synth(1), synth(2)]), [RIGHT[0], LEFT[0], LEFT[1]]));
    const split = await play([WARNING, synth(1), synth(2)], [CANCEL]);
    expect(seen(placed(split, [RIGHT[0], LEFT[0], LEFT[1]]))).toEqual([["列", right(40, 200.5)], ...before.slice(1)]);
    expect(seen(placed(split, [RIGHT[0], RIGHT[1], LEFT[0]]))[0]).toEqual(["手前", right(40, 259.5)]);
  });
});

// P4-EUA: 見出しの地域名と、「最大予測震度」の字の行の字（左から）。1 枚は別の 2 行、2 枚以上は札の横の 1 つの束で、地域名は最後
const labelOf = (rows: readonly ShellRow[]) => {
  const beside = rows.find((row) => row.token === "eew-maxrow")!.texts[1];
  const texts = beside.kind === "group" ? beside.texts.map((text) => text.text) : [beside.text];
  const line = rows.find((row) => row.token === "eew-labelrow");
  return { region: texts.at(-1)?.replaceAll("\n", ""), line: line == null ? texts.slice(0, -1) : words([line]) };
};
// 同じ報を 1 枚・2 枚・3 枚の形で出したときの、その報のカード
const shapesOf = async (report: Input): Promise<ShellCard[]> => {
  const id = /<EventID>([^<]*)/.exec(report[0])![1];
  return Promise.all([[], [synth(101)], [synth(101), synth(102)]].map(async (others) => (await cardsOf([report, ...others])).find((card) => card.id.endsWith(id))!));
};
// Body の区域のコードだけを、区域の表に無い 999 に替える（Head の見出しにも同じコードがある）
const unlisted = (xml: string, code: string) => xml.replace(`<Code>${code}</Code><Category>`, "<Code>999</Code><Category>");

// P4-EUA-T01 実不具合（台帳 205、P4-EUA-AC01・AC04）: 気象庁の見本 77_01_04 の愛媛県南予（5弱）を表に無い区域に替えた報で、「5弱」の横に予測 4 の「高知県西部」が出た
describe("P4-EUA-T01 AC01 AC04: the strongest area is not in the area table", () => {
  it("1 枚・2 枚・3 枚とも地域名が空で「区域不明 1」が出て、カードの高さは変わらない（1 枚は全部のページ）", async () => {
    const cards = await shapesOf([unlisted(fixture("77_01_04_240613_VXSE45"), "622"), "VXSE45"]);
    expect(cards.map((card) => (card.inner ?? []).map((rows) => [labelOf(rows), height(rows)]))).toEqual([[1000, 2], [492, 1], [322, 1]].map(([h, pages]) =>
      Array.from({ length: pages }, () => [{ region: "", line: ["最大予測震度", "区域不明 1"] }, h])));
  });
});

// P4-EUA-T02 契約の境界（P4-EUA-AC02・AC03）
describe("P4-EUA-T02 AC02 AC03: the region name and the mark of unlisted areas", () => {
  const withMax = (from: string, to: string) => (body: string) => body.replace(/<ForecastInt>.*?<\/ForecastInt>/, `<ForecastInt><From>${from}</From><To>${to}</To></ForecastInt>`);
  const [KOCHI, EHIME, HIROSHIMA] = ["632", "622", "592"];
  for (const [name, max, areas, expected] of [
    ["(b) 最大の区域は表に有り、ほかの区域が表に無い", ["5-", "5-"], [["999", "4", "4"], [KOCHI, "4", "4"], [EHIME, "5-", "5-"]], NAME(EHIME)],
    ["(c) 表に無い区域と表に有る区域が同じ最大", ["5-", "5-"], [["999", "5-", "5-"], [KOCHI, "5-", "5-"]], NAME(KOCHI)],
    ["(d) 「5弱以上」の区域が表に無く、「5弱」の区域が有る", ["5-", "over"], [["999", "5-", "over"], [KOCHI, "5-", "5-"]], ""],
    ["(e) 「5弱」が「5弱以上」より電文で先", ["5-", "over"], [[KOCHI, "5-", "5-"], [EHIME, "5-", "over"]], NAME(EHIME)],
    ["(f) 最大 4 と、3〜4 の区域", ["4", "4"], [["999", "4", "4"], [HIROSHIMA, "3", "4"]], NAME(HIROSHIMA)],
    ["(g) 最大も区域も不明", ["不明", "不明"], [["999", "不明", "不明"], [KOCHI, "不明", "不明"]], ""],
    ["(h) 表に無い区域が無く、最大と同じ区域も無い", ["5-", "5-"], [[KOCHI, "4", "4"]], NAME(KOCHI)],
  ] as const) it(`地域名 ${name}: 1 枚・2 枚・3 枚で同じ`, async () => {
    const cards = await shapesOf(synth(1, { areas, body: withMax(max[0], max[1]) }));
    expect(cards.map((card) => labelOf(page(card)).region)).toEqual([expected, expected, expected]);
  });

  it("仮定震源要素の報: 一覧が「−」の区域も、予測震度が最大と同じなら名前を出す", async () => {
    const plum = unlisted(fixture("77_02_01_260101_VXSE45_PLUM").replaceAll(/(<Code>(?:360|350)<\/Code>)/g, "$1<Category><Kind><Name>区分</Name><Code>01</Code></Kind></Category>"), "350");
    const cards = await shapesOf([plum, "VXSE45"]);
    expect(areaOf(areaRows(cards[0])[0]).slice(1, 3)).toEqual(["−", NAME("360")]);
    expect(cards.map((card) => labelOf(page(card)))).toEqual(Array.from({ length: 3 }, () => ({ region: NAME("360"), line: ["最大予測震度", "区域不明 1"] })));
  });

  it("2 枚の形で、最大の区域が一覧に送られる 23 区域より後ろでも名前を出す", async () => {
    const list = codes(24);
    const [, two] = await shapesOf(synth(1, { areas: list.map((code, index): EewArea => [code, "5-", index === 23 ? "over" : "5-"]), body: withMax("5-", "over") }));
    expect(labelOf(page(two)).region).toBe(NAME(list[23]));
  });

  it("印の字: 区域の数 9・10・99・100 と、カードの枚数・運用の区分。0 なら印は無い", async () => {
    const lineOf = async (count: number, status: "通常" | "訓練" | "試験") => (await shapesOf(synth(1, { status,
      areas: [["622", "5-", "5-"], ...Array.from({ length: count }, (): EewArea => ["999", "4", "4"])] }))).slice(0, 2).map((card) => labelOf(page(card)).line.slice(1).join("／"));
    const table = async (status: "通常" | "訓練") => Promise.all([0, 9, 10, 99, 100].map((count) => lineOf(count, status)));
    expect(await table("通常")).toEqual([["", ""], ["区域不明 9", "区域不明 9"], ["区域不明10", "区域不明10"], ["区域不明99", "区域不明99"], ["区域不明100", "区域不明"]]);
    expect(await table("訓練")).toEqual([["訓練", "訓練"], ["区域不明 9／訓練", "不明／訓練"], ["区域不明10／訓練", "不明／訓練"], ["区域不明99／訓練", "不明／訓練"], ["区域不明100／訓練", "不明／訓練"]]);
    expect(await lineOf(1, "試験")).toEqual(["区域不明 1／試験", "不明／試験"]);
  });
});

// P4-EEWC-T01 受入条件と境界（P4-EEWC-AC01・AC02・AC06）
describe("P4-EEWC-T01 the area rows without an arrival time use the empty time column", () => {
  const GUESS = "既に主要動到達と推測", FOLDED = "既に主要動到達と\n推測", FUJI = "山梨県東部・富士五湖", AT_TEXT = "2099-01-01T09:00:00+09:00", W14 = "W".repeat(14), ZERO19 = "0".repeat(19);
  type Item = readonly [code: string, at: string | null, cd: string | null, kind?: string];
  const pagesOf = async (two: boolean, items: readonly Item[], hypocenter = "豊後水道") => {
    const body = (xml: string) => items.reduce((text, [code, at, cd]) => text.replace(new RegExp(`(<Code>${code}</Code>[\\s\\S]*?</ForecastInt>)`),
      `$1${at == null ? "" : `<ArrivalTime>${at}</ArrivalTime>`}${cd == null ? "" : `<Condition>${cd}</Condition>`}`), xml);
    const [card] = await cardsOf([synth(1, { areas: items.map(([code, , , kind]): EewArea => [code, "4", "4", kind]), body, hypocenter }), ...(two ? [synth(2)] : [])]);
    return (card.inner ?? []).map((_, index) => areaRows(card, index).map((row) => [...areaOf(row).slice(2), row.height]));
  };

  it("時刻の無い・読めない・区分コード 19 の行は 1 行に収まり、時刻の出る行は 250・258px のまま折れる", async () => {
    const table: readonly (readonly [name: string, two: boolean, items: readonly Item[], rows: readonly unknown[], hypocenter?: string])[] = [
      ["(a)", false, [["412", null, GUESS], ["622", AT_TEXT, GUESS]], [[FUJI, GUESS, null, 87], [NAME("622"), FOLDED, "09:00:00", 124.5]]],
      ["(b)", true, [["412", null, GUESS], ["622", AT_TEXT, null]], [[FUJI, GUESS, null, 83], [NAME("622"), null, "09:00:00", 48]], "W".repeat(16)],
      ["(c)", false, [["620", null, W14], ["622", null, ZERO19]], [[NAME("620"), W14, null, 87], [NAME("622"), `${"0".repeat(18)}\n0`, null, 124.5]]],
      ["(d)", true, [["622", null, ZERO19]], [[NAME("622"), ZERO19, null, 83]]],
      ["(f)", false, [["412", AT_TEXT, null, "19"]], [[FUJI, null, null, 56]]],
      ...["不明", "2099-01-01T09:99:00+09:00", "2099-01-01T99:99:99+09:00"].map((at) => [`(g) ${at}`, false, [["412", at, null]], [[FUJI, null, null, 56]]] as const),
      ["(h)", true, [["622", AT_TEXT, GUESS]], [[NAME("622"), FOLDED, "09:00:00", 120.5]]],
      // 8×28.8＋27.6 は、ちょうど 258px。足し算の丸め誤差で折ると、次の区域が落ちる
      ["(i)", true, [["622", AT_TEXT, "WWWWWWWWm"], ["620", AT_TEXT, null]], [[NAME("622"), "WWWWWWWWm", "09:00:00", 83], [NAME("620"), null, "09:00:00", 48]]],
    ];
    for (const [name, two, items, rows, hypocenter] of table) expect.soft([name, await pagesOf(two, items, hypocenter)]).toEqual([name, [rows]]);
    // (e) 見出しの字が多い時に一覧へ残す高さは、時刻の無い 412 を広い幅で数えない。数えると震源の字が 1 行増え、区域が次のページへ押し出される
    const long = async (at: string | null) => (await pagesOf(false, [...["622", "620", "621", "630"].map((code): Item => [code, AT_TEXT, null]), ["412", at, null]], "W".repeat(99))).map((rows) => rows.length);
    expect.soft(["(e)", await long(null), await long(AT_TEXT)]).toEqual(["(e)", [2, 2, 1], [2, 2, 1]]);
  });
});

// P4-ETL-T01 受入条件と境界（P4-ETL-AC01〜AC03）
describe("P4-ETL-T01 the two-card form puts the report time beside M and depth and uses the list down to 478px", () => {
  const GUESS = "既に主要動到達と推測", AT_TEXT = "2099-01-01T09:00:00+09:00";
  const four = (count: number): EewArea[] => codes(count).map((code) => [code, "4", "4"]);
  const over: EewArea[] = four(4).map(([code, from, to], index) => (index === 0 ? [code, "5-", "over"] : [code, from, to]));
  const put = (code: string, value: string) => (xml: string) => xml.replace(new RegExp(`(<Code>${code}</Code>[\\s\\S]*?</ForecastInt>)`), `$1${value}`);
  const cut = (text: string) => ({ text, cut: false }), mag = (desc: string) => ({ v: "NaN", desc, cut: false }), depth = (v: string) => ({ v, desc: null, cut: false });
  const DEPTH30 = { depth: depth("-30000") };
  // values は、画面へ届く値を電文で作りにくい組だけで差し替える
  const pair = async (input: Input, values: Partial<EewCard> = {}, other: Partial<EewCard> = {}) => {
    const snapshot = await play([input, synth(2)]), { eew } = snapshot.current;
    const cards = eew.wire.cards.map((card, index): EewCard => ({ ...card, ...(index === 0 ? values : other) }) as EewCard);
    return eewCards({ ...snapshot, current: { ...snapshot.current, eew: { ...eew, wire: { ...eew.wire, cards } } } }, 0).map((make) => make());
  };
  // [出る区域の数, 最後の行の下端, 発表時刻の行の字（右下の行は字がこれだけ）, その行の上端, 高さの和]。発表時刻は 1 枚に 1 つ
  const read = (card: ShellCard) => {
    const rows = page(card), last = rows.map((row) => row.token).lastIndexOf("eew-area"), at = rows.flatMap((row, index) => (words([row]).some((value) => value.endsWith("発表")) ? [index] : []));
    return [areaRows(card).length, last < 0 ? null : height(rows.slice(0, last + 1)), at.map((index) => words([rows[index]])), at.map((index) => height(rows.slice(0, index))), height(rows)];
  };
  const MD = "M5.8 深さ 30km", TIME = "00:00:01 発表";

  it("一覧は 478px まで。発表時刻は、並べる行の字が 308px の 1 行に収まる時だけその右、ほかは右下で一覧は 448px まで", async () => {
    const own = async (areas: readonly EewArea[], values: Partial<EewCard> = {}, body?: (xml: string) => string) => read((await pair(synth(1, { areas, body }), values))[0]);
    const plain = four(8), [first, second] = codes(2);
    expect.soft(["(a)", await own(over)]).toEqual(["(a)", [3, 462.5, [[MD, TIME]], [205.5], 492]]);
    expect.soft(["(b)", await own(plain, {}, (xml) => put(first, `<Condition>${GUESS}</Condition>`)(put(second, `<Condition>${GUESS}</Condition>`)(xml)))]).toEqual(["(b)", [2, 464.5, [[MD, TIME]], [205.5], 492]]);
    expect.soft(["(c)", await own(plain)]).toEqual(["(c)", [3, 442.5, [[MD, TIME]], [205.5], 492]]);
    expect.soft(["(e)", await own(over, { mag: mag("Ｍ８を超える巨大地震"), ...DEPTH30 })]).toEqual(["(e)", [2, 414.5, [[TIME]], [448], 492]]);
    expect.soft(["(e2)", await own(plain, { mag: null, depth: null, hypo: cut("熊本県天草・芦北地方") })]).toEqual(["(e2)", [4, 445, [[TIME]], [448], 492]]);
    expect.soft(["(e3)", await own(plain, { top: [], mini: [] } as Partial<EewCard>)]).toEqual(["(e3)", [0, null, [[MD, TIME]], [205.5], 492]]);
    expect.soft(["(e5)", await own(plain, { reportTime: null })]).toEqual(["(e5)", [3, 442.5, [], [], 492]]);
    expect.soft(["(f)", await own(plain, { mag: { v: "7.4", desc: null, cut: false }, depth: depth("-110000") })]).toEqual(["(f)", [3, 442.5, [["M7.4 深さ 110km", TIME]], [205.5], 492]]);
    expect.soft(["(g)", read((await pair([fixture("37_01_02_240613_VXSE43"), "VXSE43"]))[0]).slice(0, 2)]).toEqual(["(g)", [3, 477.5]]);
    // (e4) 見出しの字は先に今の決まりで決まり、「…」の場所も変わらない
    const [long] = await pair(synth(1, { areas: [["412", "4", "4"], ["622", "4", "4"]], body: put("412", `<ArrivalTime>${AT_TEXT}</ArrivalTime><Condition>${GUESS}</Condition>`) }), { mag: mag("Ｍ８を超える巨大な地震"), ...DEPTH30 });
    expect.soft(["(e4)", words(page(long)).find((value) => value.startsWith("Ｍ")), read(long).slice(2)]).toEqual(["(e4)", "Ｍ８を超える巨大な地震 深さ 30…", [[[TIME]], [448], 492]]);
  });

  // P4-SHA-T01 受入条件（P4-SHA-AC01）
  it("2 件の一覧の見出しの右端に、一覧に載らない区域の数を出す。表に無い区域も数え、全部載れば出さない", async () => {
    const own = async (count: number, values: Partial<EewCard> = {}) => { const [card] = await pair(synth(1, { areas: four(count) }), values); return [areaRows(card).length, words([rowOf(card, "eew-listhead")!]), height(page(card))]; };
    const LIST = "予測震度と到達予想時刻";
    expect([await own(3), await own(4), await own(130), await own(3, { unknownAreas: 2 }), await own(5, { unknownAreas: 2, operation: "training" }), await own(6, { assumed: true }), await own(3, { top: [], mini: [], unknownAreas: 2 } as Partial<EewCard>)])
      .toEqual([[3, [LIST], 492], [3, [LIST, "ほか 1 区域"], 492], [3, [LIST, "ほか 127 区域"], 492], [3, [LIST, "ほか 2 区域"], 492], [3, [LIST, "ほか 4 区域"], 492], [4, ["予測震度", "ほか 2 区域"], 492], [0, [], 492]]);
  });

  it("(d) 左右に分かれた 2 枚に、報ごとに同じ決まりが当たる。続報で M が決まると、発表時刻は震源の行の右から M と深さの行の右へ動く", async () => {
    const input = synth(1, { areas: four(4) }), left = { slot: { column: "left", row: 0 }, letter: "D", operation: "training" } as const, right = { slot: { column: "right", row: 0 }, letter: "A" } as const;
    const [assumed, a] = await pair(input, { ...left, assumed: true }, right);
    const [followed, again] = await pair(input, left, right);
    expect(read(assumed)).toEqual([4, 445, [["震源は調査中です", TIME]], [160], 492]);
    expect(read(followed)).toEqual([3, 442.5, [[MD, TIME]], [205.5], 492]);
    expect([assumed, followed].map((card) => areaRows(card).map((row) => areaOf(row)[2]))).toEqual([codes(4).map(NAME), codes(3).map(NAME)]);
    expect([[assumed, a], [followed, again]].map((cards) => cards.map((card) => [card.column, card.slot]))).toEqual([[["left", 3], ["right", 0]], [["left", 3], ["right", 0]]]);
    expect([read(a)[4], again]).toEqual([492, a]);
  });

  it("3 件以上の形と最大予測震度のみの報は、時刻が読めれば右下に出し、読めなければ「発表」も出さない", async () => {
    const snapshot = await play([synth(1), synth(2), synth(3)]), { eew } = snapshot.current;
    const small = (values: Partial<EewCard>) => read(eewCards({ ...snapshot, current: { ...snapshot.current, eew: { ...eew, wire: { ...eew.wire, cards: eew.wire.cards.map((card) => ({ ...card, ...values }) as EewCard) } } } }, 0)[0]());
    expect([small({}), small({ reportTime: null })]).toEqual([[0, null, [[TIME]], [278], 322], [0, null, [], [], 322]]);
    const only = async (values: Partial<EewCard>) => read((await pair(synth(1), { detectOnly: true, ...values }))[0]);
    expect([await only({}), await only({ reportTime: null })]).toEqual([[0, null, [[TIME]], [448], 492], [0, null, [], [], 492]]);
  });
});

// P4-EHR-T01 受入条件（P4-EHR-AC01〜AC03）。電文を受信から通し、設定した地域の番号は host の欄で渡す。高さと行の数の期待は契約の Q-EHR-COUNT (2)(5) と P4-EHR-D-GAP の値
describe("P4-EHR-T01 the row of the home area in the EEW cards", () => {
  type Case = Readonly<{ home?: string; scale?: 80; values?: Partial<EewCard>; stop?: boolean }>;
  // stop は、最後の公開で緊急地震速報の計算を失敗させて止める（P4-RF-AC06）
  const show = async (publishes: readonly (readonly Input[])[], { home, scale, values = {}, stop = false }: Case) => {
    const { input } = await baseInput();
    let eew = emptyEew(), state: DisplayWireState | null = null;
    for (const [index, inputs] of [[], ...publishes].entries()) {
      const displayChanges: RuntimeDisplayChange[] = [];
      for (const [xml, family] of inputs) { const step = eewStep(eew, xml, family); eew = step.state; displayChanges.push(...step.displayChanges); }
      const view = toEewView(eew), broken = { ...view, get unreadableCards(): never { throw new Error("U-E"); } };
      state = projectDisplayWire({ projection: { ...input, displayChanges }, views: { ...input, eew: stop && index === publishes.length ? broken : view }, confirmation: input.confirmation, notices: [], removalLoss: quietLosses,
        host: { failure: null, lostFrameAt: null, faults: [], ...(home == null ? {} : { home: { pref: "46", city: "4621500", weather: null, eew: home, tsunami: [] } }), ...(scale == null ? {} : { scale }) } }, state, () => {}).state;
    }
    const snapshot = state!.snapshot!, { wire } = snapshot.current.eew;
    const cards = wire.cards.map((card, index) => (index === 0 ? { ...card, ...values } as EewCard : card));
    return eewCards({ ...snapshot, current: { ...snapshot.current, eew: { ...snapshot.current.eew, wire: { ...wire, cards } } } }, 0).map((make) => make());
  };
  // [欄の行ごとの字, 欄の行の高さ, 発表時刻のある行の字, 一覧の区域の数, 最後の字の行の下端, 高さの和]
  const read = (card: ShellCard, index = 0) => {
    const rows = page(card, index), homes = rows.filter((row) => row.token?.startsWith("eew-home")), last = rows.map((row) => row.texts.length > 0).lastIndexOf(true);
    return [homes.map((row) => words([row])), homes.map((row) => row.height), rows.map((row) => words([row])).find((texts) => texts.some((value) => value.endsWith("発表"))),
      areaRows(card, index).length, height(rows.slice(0, last + 1)), height(rows)];
  };
  const REAL: Input = [fixture("77_01_26_240613_VXSE45"), "VXSE45"], WARN: Input = [fixture("37_01_02_240613_VXSE43"), "VXSE43"], PLUM: Input = [fixture("77_02_01_260101_VXSE45_PLUM"), "VXSE45"];
  const GUESS = "既に主要動到達と推測", FUJI = "山梨県東部・富士五湖", LABEL = "設定した地域", MD = "M5.8 深さ 30km", TIME = "00:00:01 発表", REAL_MD = ["M6.7 深さ 50km", "23:15:38 発表"];
  const put = (code: string, value: string) => (xml: string) => xml.replace(new RegExp(`(<Code>${code}</Code>[\\s\\S]*?</ForecastInt>)`), `$1${value}`);
  const ARRIVE = "<ArrivalTime>2099-01-01T09:00:00+09:00</ArrivalTime>", COND = `<Condition>${GUESS}</Condition>`;
  const over = synth(1, { areas: [["622", "6-", "6-"], ["632", "5-", "over"]], body: (xml) => put("622", COND)(put("632", ARRIVE)(xml)) });
  const fuji = synth(1, { areas: [["412", "5-", "5-"], ["622", "4", "4"]], body: (xml) => put("412", ARRIVE + COND)(put("622", ARRIVE)(xml)) });
  const both = synth(1, { areas: [["622", "6-", "6-"], ["632", "5-", "5-"]], body: (xml) => put("632", ARRIVE + COND)(xml) });
  const minus: Input = [PLUM[0].replace("<Code>350</Code>", "<Code>350</Code><Category><Kind><Name>区分</Name><Code>01</Code></Kind></Category>"), "VXSE45"];
  const HUGE = { mag: { v: "NaN", desc: "Ｍ８を超える巨大地震", cut: false }, depth: { v: "-10000", desc: null, cut: false } }, two = synth(2), three = synth(3);

  it("枚数・表示スケール・札・電文の形ごとの、欄の字と高さ、発表時刻の場所、一覧の区域の数、行の高さの和", async () => {
    const real = [[LABEL], ["4", NAME("770"), "23:15:45"]], open = [[LABEL], ["5弱", "以上", NAME("632"), "09:00:00"]];
    const table: readonly (readonly [name: string, inputs: readonly Input[], options: Case, want: readonly unknown[]])[] = [
      ["2 件", [REAL, two], { home: "770" }, [real, [37.5, 40], REAL_MD, 1, 430, 492]],
      ["2 件・80%", [REAL, two], { home: "770", scale: 80 }, [real, [37.5, 40], REAL_MD, 3, 596, 627]],
      ["2 件・時刻も Condition も無い（区分コード 19）", [WARN, two], { home: "632" }, [[[LABEL, "5強", NAME("632")]], [40], ["M6.6 深さ 40km", "23:15:10 発表"], 2, 440.5, 492]],
      ["3 件", [REAL, two, three], { home: "770" }, [[[LABEL, "4", NAME("770")]], [40], REAL_MD, 0, 299, 322]],
      ["2 件・仮定震源要素の報は Condition だけ", [PLUM, two], { home: "350" }, [[[LABEL, GUESS], ["4", NAME("350")]], [37.5, 40], ["震源は調査中です", "09:00:10 発表"], 1, 419.5, 492]],
      ["2 件・仮定震源要素の報の「−」", [minus, two], { home: "350" }, [[[LABEL, GUESS], ["−", NAME("350")]], [37.5, 40], ["震源は調査中です", "09:00:10 発表"], 1, 419.5, 492]],
      ["2 件・「以上」、一覧の先頭は 83px でちょうど入る", [over, two], { home: "632" }, [open, [37.5, 60], [MD, TIME], 1, 478, 492]],
      ["3 件・「以上」", [over, two, three], { home: "632" }, [[[LABEL, "5弱", "以上", NAME("632")]], [60], [MD, TIME], 0, 306, 322]],
      ["2 件・M の説明の字", [over, two], { home: "632", values: HUGE }, [open, [37.5, 60], ["Ｍ８を超える巨大地…", TIME], 1, 478, 492]],
      ["3 件・M の説明の字", [over, two, three], { home: "632", values: HUGE }, [[[LABEL, "5弱", "以上", NAME("632")]], [60], ["Ｍ８を超える巨大地…", TIME], 0, 306, 322]],
      ["2 件・発表時刻が無ければ、その場所を空ける", [over, two], { home: "632", values: { reportTime: null } }, [open, [37.5, 60], undefined, 1, 478, 492]],
      ["2 件・名前と時刻が並ばない", [fuji, two], { home: "412" }, [[[LABEL, "09:00:00"], ["5弱", FUJI]], [37.5, 40], [MD, TIME], 1, 465, 492]],
      // P4-SHA-T02 受入条件（P4-SHA-AC02）: 上の名前が長い行では時刻だけ、下の 2 行では時刻と Condition の両方
      ["2 件・時刻と Condition の両方", [both, two], { home: "632" }, [[[LABEL, GUESS], ["5弱", NAME("632"), "09:00:00"]], [37.5, 40], [MD, TIME], 1, 430, 492]],
      ["3 件・時刻と Condition の両方", [both, two, three], { home: "632" }, [[[LABEL, "5弱", NAME("632")]], [40], [MD, TIME], 0, 299, 322]],
      ["3 件・入らない名前", [fuji, two, three], { home: "412" }, [[[LABEL, "5弱", "山梨県東部・富…"]], [40], [MD, TIME], 0, 299, 322]],
    ];
    for (const [name, inputs, options, want] of table) {
      const [card, ...rest] = await show([inputs], options);
      expect.soft([name, read(card)]).toEqual([name, want]);
      expect.soft([name, rest.some((other) => page(other).some((row) => row.token?.startsWith("eew-home")))]).toEqual([name, false]);
    }
  });

  it("2 件の一覧の先頭が高すぎる時だけ、その行の Condition を省いて 1 行を出す（P4-EHR-D-FIRST-ROW）", async () => {
    const first = async (scale?: 80) => areaRows((await show([[fuji, two]], { home: "622", scale }))[0]).map((row) => areaOf(row).slice(2));
    const name = "山梨県東部・\n富士五湖";
    expect(await first()).toEqual([[name, null, "09:00:00"]]);
    expect((await first(80))[0]).toEqual([name, "既に主要動到達と\n推測", "09:00:00"]);
  });

  it("1 件は、一覧のどのページにも、M と深さの行と一覧の間に区切り線つきで 2 行出る", async () => {
    const [card] = await show([[REAL]], { home: "770" });
    expect(card.inner).toHaveLength(13);
    for (const [index, rows] of card.inner!.entries()) {
      const at = rows.findIndex((row) => row.token === "eew-home");
      expect(read(card, index).slice(0, 2)).toEqual([[[LABEL], ["4", NAME("770"), "23:15:45"]], [37.5, 44]]);
      expect([words([rows[at - 3]]), rows.slice(at - 2, at + 5).map((row) => [row.token, row.height]), height(rows)])
        .toEqual([["M6.7 深さ 50km"], [["eew-pad", 12], ["eew-rule", 14], ["eew-home", 37.5], ["eew-pad", 6], ["eew-home-main", 44], ["eew-pad", 12], ["eew-rule", 14]], 1000]);
    }
    expect(read((await show([[both]], { home: "632" }))[0]).slice(0, 2)).toEqual([[[LABEL, GUESS], ["5弱", NAME("632"), "09:00:00"]], [37.5, 44]]); // P4-SHA-T02
    const [tall] = await show([[over]], { home: "632" });
    expect([read(tall)[1], height(page(tall))]).toEqual([[37.5, 60], 1000]);
  });

  it("続報の一覧から設定した地域が外れたら欄が消え、時刻が替われば欄の時刻も替わる", async () => {
    const next = (areas: readonly (readonly [string, string, string])[], time: string) => synth(1, { serial: 2, areas, body: put("632", `<ArrivalTime>2099-01-01T09:00:${time}+09:00</ArrivalTime>`) });
    const homes = async (second: Input) => read((await show([[over, two], [second]], { home: "632" }))[0])[0];
    expect(await homes(next([["622", "6-", "6-"]], "00"))).toEqual([]);
    expect(await homes(next([["622", "6-", "6-"], ["632", "4", "4"]], "07"))).toEqual([[LABEL], ["4", NAME("632"), "09:00:07"]]);
  });

  it("設定が無い・一覧に無い・取消のカードには欄が無く、行は設定が無い時と同じ。計算が止まって 1 枚へ減ったカードには、欄の字と時刻が残る", async () => {
    for (const publishes of [[[REAL]], [[REAL, two]], [[REAL, two, three]]]) expect(await show(publishes, { home: "100" })).toEqual(await show(publishes, {}));
    const cancelled = [[over, two], [synth(1, { serial: 2, cancel: true })]];
    expect(await show(cancelled, { home: "632" })).toEqual(await show(cancelled, {}));
    const left = await show([[REAL, two], [synth(2, { serial: 2, cancel: true })]], { home: "770", stop: true });
    expect(left.map((card) => [read(card)[0], (card.inner?.length ?? 0) > 1, height(page(card))])).toEqual([[[[LABEL], ["4", NAME("770"), "23:15:45"]], true, 1000]]);
  });
});
