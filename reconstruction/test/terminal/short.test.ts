import { describe, expect, it } from "vitest";

import type { RuntimeUnitId } from "../../contracts/p2-shared-runtime.types";
import type { TerminalBandLevel } from "../../contracts/p3-terminal-output.types";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import { inputTerminal, terminalReport } from "../../src/terminal/material";
import { band, decodeFixture, filled, levelFive, plain, reportOf, reportUnit, terminal } from "./terminal-fixture";

const short = (path: string, unit: RuntimeUnitId, transform?: (xml: string) => string) => {
  const report = reportOf(path, unit, transform);
  if (report.kind !== "short") throw new Error(report.kind);
  return report;
};
const print = (path: string, unit: RuntimeUnitId) => terminal()([reportUnit(short(path, unit))]);

// 期待の行の作り方: spec §5.4 の図の行に、電文の文を 80 桁で折り返した行（1 行に入る文はそのまま、入らなければ句点で分け、それでも入らなければ字の境目で折って 2 字下げ、P3-TL-AC09）。図の帯の罫線は 80 桁に伸ばした。
describe("P3-TL-T10 短い形（spec §5.4 の図、AC09）", () => {
  it("図の 4 つの報が図の行になり、帯の段は VPWW55・VXKO70 が top、VFVO50・VYSE50 が warning", () => {
    expect(print("18_00_01_260830_VPWW55_fukui_L5.xml", "U-W")).toEqual([
      "",
      band("福井県大雨警報・注意報", "06:51:00"),
      "【特別警報（大雨）】嶺北北部、奥越にレベル５大雨特別警報を発表しています。",
      "低い土地の浸水や河川の増水に最大級の警戒をしてください。",
      "レベル４大雨危険警報  坂井市　永平寺町",
      "VPWW55 ・ 福井地方気象台",
    ]);
    expect(print("16_00_01_260603_VXKO70_kozagawa_l5.xml", "U-R")).toEqual([
      "",
      band("和歌山県古座川水系古座川レベル５氾濫特別警報", "05:35:00"),
      "【警戒レベル５相当情報［洪水］】〔警戒レベル４相当から５相当に切替〕和歌山県古座",
      "  川水系古座川では、氾濫しているおそれ",
      "VXKO70 ・ 和歌山県東牟婁振興局串本建設部 和歌山地方気象台",
    ]);
    expect(print("45_01_01_200522_VFVO50.xml", "U-V")).toEqual([
      "",
      band("噴火警報・予報 浅間山", "13:03:00"),
      "レベル３（入山規制）",
      "  ＜浅間山に火口周辺警報（噴火警戒レベル３、入山規制）を発表＞ 山頂火口から概ね",
      "    ４ｋｍの範囲で大きな噴石や火砕流に警戒してください。",
      "  ＜噴火警戒レベルを１（活火山であることに留意）から３（入山規制）に引上げ＞",
      "VFVO50 ・ 気象庁",
    ]);
    expect(print("selected_xml/74_01_01_200512_VYSE50.xml", "U-N")).toEqual([
      "",
      band("南海トラフ地震臨時情報（調査中）", "16:20:00"),
      "調査中",
      "  ●月●日●●時●●分頃に発生した地震と南海トラフ地震との関連性についての調査を開始し",
      "    ました。",
      "  南海トラフ地震で被害が想定される地域の方は、個々の状況に応じて、身の安全を守る",
      "    行動を取ってください。",
      "VYSE50 ・ 気象庁",
    ]);
    const figures: readonly (readonly [string, RuntimeUnitId])[] = [["18_00_01_260830_VPWW55_fukui_L5.xml", "U-W"],
      ["16_00_01_260603_VXKO70_kozagawa_l5.xml", "U-R"], ["45_01_01_200522_VFVO50.xml", "U-V"], ["selected_xml/74_01_01_200512_VYSE50.xml", "U-N"]];
    expect(figures.map(([path, unit]) => short(path, unit).level)).toEqual(["top", "top", "warning", "warning"]);
  });

  it("最も重い段の帯は白の地に黒で幅いっぱいに塗り、縦線は紫。警報の段は朱の地（色 3）", () => {
    const purple = terminal(80, 3)([reportUnit(short("18_00_01_260830_VPWW55_fukui_L5.xml", "U-W"))]);
    expect(purple[1]).toContain("\x1b[48;2;255;255;255m");
    expect(plain(purple[1])).toBe(filled("福井県大雨警報・注意報", "06:51:00"));
    expect(purple[2].startsWith("\x1b[48;2;196;107;222m \x1b[49m ")).toBe(true);
    const warning = terminal(80, 3)([reportUnit(short("45_01_01_200522_VFVO50.xml", "U-V"))]);
    expect(warning[1]).toContain("\x1b[48;2;213;94;0m");
  });

  // Q-TO3-LEVEL の表の各行の例（警戒レベル 5・4・3・2 が top・purple・warning・caution）。段の無い行（U-L の purple・caution など）は corpus に例が無い。
  const examples: readonly (readonly [RuntimeUnitId, string, TerminalBandLevel, ((xml: string) => string)?])[] = [
    ["U-W", "18_00_01_260830_VPWW55_fukui_L5.xml", "top"], ["U-W", "15_16_02_251222_VPWW57.xml", "purple"],
    ["U-W", "15_16_04_251222_VPWW58.xml", "warning"], ["U-W", "15_16_07_250825_VPWW61.xml", "caution"],
    ["U-L", "15_16_01_241031_VPWW56.xml", "purple"], ["U-L", "18_00_01_260603_VPWW56_kagawa_release.xml", "plain"], ["U-L", "synthetic_VPWW56_cancel.xml", "cancel"],
    ["U-R", "16_00_01_260603_VXKO70_kozagawa_l5.xml", "top"], ["U-R", "16_06_01_220728_VXKO50.xml", "purple"],
    ["U-R", "16_02_01_220728_VXKO50.xml", "warning"], ["U-R", "16_01_01_220728_VXKO50.xml", "caution"],
    ["U-V", "45_01_01_200522_VFVO50.xml", "top", levelFive], ["U-V", "67_01_01_140927_VFVO56.xml", "top"], ["U-V", "45_01_01_200522_VFVO50.xml", "warning"],
    ["U-V", "44_02_01_200522_VFVO51.xml", "caution"], ["U-V", "42_02_01_071130_VZVO40.xml", "plain"], ["U-V", "43_03_01_200522_VFVO52.xml", "cancel"],
    ["U-N", "selected_xml/74_01_04_200512_VYSE50.xml", "top"], ["U-N", "selected_xml/74_01_01_200512_VYSE50.xml", "warning"],
    ["U-N", "selected_xml/74_01_07_200512_VYSE50.xml", "plain"],
    ["U-M", "19_01_01_091210_VPHW50.xml", "warning"], ["U-M", "29_01_01_140129_VPZI50.xml", "plain"], ["U-M", "32-35_09_02_220316_VXSE56.xml", "cancel"],
    ["U-B", "phase6b_VPOA50_JPDE202608201757_202608201757.xml", "purple"], ["U-B", "phase6b_VPBS50_KJPDE202608201757_202608201757.xml", "purple"],
    ["U-B", "82_01_01_260324_VPBS50.xml", "warning"],
    ["U-F", "81_01_01_260129_VPWP50.xml", "plain"], ["U-Y", "10_04_03_170913_VPTW60.xml", "plain"],
  ];
  it("AC09 (2) の表の各行の例の fixture の帯の段が表のとおり", () => {
    expect(examples.map(([unit, path, , transform]) => [unit, path, short(path, unit, transform).level])).toEqual(examples.map(([unit, path, level]) => [unit, path, level]));
  });

  // P4-TLT-T08（受入条件、AC06）。足す行は見出し文の下、末尾の行のすぐ上。
  const gist = (path: string, unit: RuntimeUnitId, transform?: (xml: string) => string, columns = 80): readonly string[] => {
    const report = terminalReport(decodeFixture(path, "replay", transform, /V[A-Z]{3}\d\d/.exec(path)?.[0] ?? "VFVO52"), unit)!; // 合成の噴煙の見本は名前に種類が無い
    if (report.kind !== "short") throw new Error(report.kind);
    // 読めなかった所の 1 行（P4-TLT-T05）は足す行の下に出るので、印は外して見る。
    const { unread: _unread, ...marked } = report, { gist: _gist, ...rest } = marked, lines = terminal(columns)([reportUnit(marked)]);
    // 足す行の字で探すと頭の欠けた行を見落とすので、材料を外した同じ報の行との差を返す。
    const without = terminal(columns)([reportUnit(rest)]), at = without.length - 1;
    expect([...lines.slice(0, at), lines.at(-1)]).toEqual(without);
    return lines.slice(at, -1);
  };
  const swap = (from: string | RegExp, to: string) => (xml: string): string => {
    const next = xml.replace(from, to);
    expect(next).not.toBe(xml);
    return next;
  };
  const HEAT = "57_03_01_240401_VPFT50.xml", TORNADO = "19_04_01_140425_VPHW51.xml", PLUME = "43_04_02_260807_VFVO52.xml", TYPHOON = "10_04_03_170913_VPTW60.xml";
  const expiry = (raw: string) => swap(/<ValidDateTime>[^<]*/, `<ValidDateTime>${raw}`);
  const HEIGHT = /<jmx_eb:PlumeHeightAboveCrater[\s\S]*?<\/jmx_eb:PlumeHeightAboveCrater>/, DIRECTION = /<jmx_eb:PlumeDirection[\s\S]*?<\/jmx_eb:PlumeDirection>/;
  it("見出し文に要点の無い 4 種類の報に 1 行が出て、取消と竜巻の解除には出ない", () => {
    expect(print(HEAT, "U-M")).toEqual(["", band("埼玉県熱中症警戒アラート", "05:00:00"), "対象日 8月11日", "VPFT50 ・ 環境省 気象庁"]);
    expect(gist(HEAT, "U-M", swap(/<TargetDateTime>[^<]*/, "<TargetDateTime>2024-08-12T00:00:00+09:00"))).toEqual(["対象日 8月12日"]);
    // 同じ瞬間を Z で書いた報も、記録と通知と同じ日本時間の日と時刻になる。
    expect(gist(HEAT, "U-M", swap(/<TargetDateTime>[^<]*/, "<TargetDateTime>2024-08-10T20:00:00Z"))).toEqual(["対象日 8月11日"]);

    expect(gist(TORNADO, "U-M")).toEqual(["有効期限 14:30"]);
    expect(gist(TORNADO, "U-M", expiry("2014-02-13T00:10:00+09:00"))).toEqual(["有効期限 13日 00:10"]);
    expect(gist(TORNADO, "U-M", expiry("2014-02-12T05:30:00Z"))).toEqual(["有効期限 14:30"]);
    expect(gist(TORNADO, "U-M", expiry("2014-02-12T15:10:00Z"))).toEqual(["有効期限 13日 00:10"]);
    expect(gist(TORNADO, "U-M", (xml) => swap(/<ReportDateTime>[^<]*/, "<ReportDateTime>2014-02-11T23:19:00Z")(expiry("2014-02-12T05:30:00Z")(xml)))).toEqual(["有効期限 14:30"]);
    // 実不具合の再発防止: 名前空間の違う、読めない発表時刻が前に在っても、1 行も同じ束の報も消えない。
    expect(gist(TORNADO, "U-M", swap("<ReportDateTime>", '<x:ReportDateTime xmlns:x="urn:extension">不明</x:ReportDateTime><ReportDateTime>'))).toEqual(["有効期限 14:30"]);
    for (const raw of ["不明", "2014-02-12T13:19:00+09:00"]) expect(gist(TORNADO, "U-M", expiry(raw)), raw).toEqual(["有効期限（読めず）"]);
    expect(gist(TORNADO, "U-M", swap(/<ValidDateTime>[^<]*<\/ValidDateTime>/, ""))).toEqual(["有効期限（読めず）"]);
    expect(gist("synthetic_VPHW50_tokyo_release.xml", "U-M")).toEqual([]);
    // 帯の段が警報のまま残る 256 件の解除にも出さない（P3-TL9-T04 と同じ合成）。
    expect(gist("synthetic_VPHW50_tokyo_release.xml", "U-M", (xml) => xml.replace(/(<Item>[\s\S]*?<\/Item>)[\s\S]*<\/Item>/, (_, item: string) => item.repeat(256)))).toEqual([]);

    expect(gist(PLUME, "U-V")).toEqual(["噴煙 火口上1500m ・ 流向 西"]);
    expect(gist(PLUME, "U-V", swap('description="火口上1500m"', 'condition="雲に入る" description="火口上1500m"'))).toEqual(["噴煙 火口上1500m（雲に入る） ・ 流向 西"]);
    expect(gist("synthetic_phase5c_plume_3000m_or_more.xml", "U-V")).toEqual(["噴煙 火口上3000m以上 ・ 流向 北東"]);
    expect(gist("43_01_01_200522_VFVO52.xml", "U-V")).toEqual(["噴煙 不明 ・ 流向不明"]);
    expect(gist(PLUME, "U-V", swap(HEIGHT, ""))).toEqual(["流向 西"]);
    expect(gist(PLUME, "U-V", swap(DIRECTION, ""))).toEqual(["噴煙 火口上1500m"]);
    expect(print(PLUME, "U-V")).toHaveLength(terminal()([reportUnit(short(PLUME, "U-V", (xml) => swap(HEIGHT, "")(swap(DIRECTION, "")(xml))))]).length + 1);

    expect(gist(TYPHOON, "U-Y")).toEqual(["台風(TY) ・ 非常に強い ・ 宮古島の北約80km"]);
    expect(gist(TYPHOON, "U-Y", swap("宮古島の北約80km", "宮古島の北約８０ｋｍ（推定）"))).toEqual(["台風(TY) ・ 非常に強い ・ 宮古島の北約80km（推定）"]);
    expect(gist(TYPHOON, "U-Y", undefined, 30)).toEqual(["台風(TY) ・ 非常に強い", "  宮古島の北約80km"]);
    // 実況の階級か要素が二重の報は、記録と同じくその欄を出さない。
    expect(gist(TYPHOON, "U-Y", (xml) => xml.replace(/<Property>\s*<Type>階級<[\s\S]*?<\/Property>/, (grade) => grade + swap("非常に強い", "強い")(grade)))).toEqual(["宮古島の北約80km"]);
    expect(gist(TYPHOON, "U-Y", (xml) => xml.replace(/<jmx_eb:IntensityClass[^>]*>非常に強い<\/jmx_eb:IntensityClass>/, (node) => node + swap("非常に強い", "強い")(node)))).toEqual(["台風(TY) ・ 宮古島の北約80km"]);
    expect(gist("synthetic_VPTW60_TC2606_lowering.xml", "U-Y")).toEqual(["温帯低気圧(LOW) ・ 日本の南"]);

    for (const [path, unit] of [["synthetic_VPFT50_cancel.xml", "U-M"], ["synthetic_VPHW50_tokyo_cancel.xml", "U-M"], ["43_03_01_200522_VFVO52.xml", "U-V"], ["synthetic_VPTW60_cancel.xml", "U-Y"]] as const)
      expect(short(path, unit), path).not.toHaveProperty("gist");
  });

  // P4-TLT-T05（受入条件、AC04 (1)。実配信の見本と合成）
  it("見出し文にも理由の行にも名前の無いレベル 4 以上の種類が、番号の昇順に 1 行ずつ出る。512 区域を越えた分と名前の長い区域は数だけ出る", () => {
    const FUKUI = "18_00_01_260830_VPWW55_fukui_L5.xml", ROW = "レベル４大雨危険警報  坂井市　永平寺町";
    // Body の、名前 name の区域の Item だけを書き換える。
    const town = (name: string, change: (item: string) => string) => (xml: string): string => {
      const at = xml.indexOf("<Body"), next = xml.slice(at).replace(/<Item>(?:(?!<\/Item>)[\s\S])*<\/Item>/g, (item) => item.includes(`<Name>${name}</Name>`) ? change(item) : item);
      expect(next).not.toBe(xml.slice(at));
      return xml.slice(0, at) + next;
    };
    const rows = (transform?: (xml: string) => string) => terminal()([reportUnit(short(FUKUI, "U-W", transform))]).slice(4, -1);
    expect(rows()).toEqual([ROW]);
    expect(rows(town("坂井市", swap(/レベル４大雨危険警報(<\/Name>\s*<Code>)43/, "レベル４土砂災害危険警報$149")))).toEqual(["レベル４大雨危険警報      永平寺町", "レベル４土砂災害危険警報  坂井市"]);
    expect(rows(town("坂井市", swap("<Status>継続</Status>", "<Status>解除</Status>")))).toEqual(["レベル４大雨危険警報  永平寺町"]);
    const long = (size: number) => rows(town("坂井市", swap("坂井市", "市".repeat(size))));
    expect([long(32).join("").includes("市".repeat(20)), long(32).some((line) => line.startsWith("ほか"))]).toEqual([true, false]);
    expect(long(33)).toEqual(["レベル４大雨危険警報  永平寺町", "ほか 1 区域は FlEq で処理していません"]);
    const many = rows(town("坂井市", (item) => Array.from({ length: 512 }, (_, index) => item.replace("坂井市", `第${index + 1}町`)).join("")));
    expect([many.join("").includes("第512町"), many.join("").includes("永平寺町"), many.at(-1)]).toEqual([true, false, "ほか 1 区域は FlEq で処理していません"]);
    // 理由の行に名前がある報と、取消の報には足さない。
    expect(print("18_00_01_260830_VPWW55_fukui_downgrade.xml", "U-W").filter((line) => line.includes("レベル４大雨危険警報  "))).toEqual([]);
    expect(short(FUKUI, "U-W", swap("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>"))).not.toHaveProperty("severe");
  });

  // P4-TLT-T05（受入条件、AC04 (1)。合成）。実の owner に受けさせ、記録に残る状態と端末の行を並べて見る。
  it("接頭辞の付いた同じ名前の要素や Type 属性が混ざっても、レベル 4 の行に出るのは、判定が発表中とした区域だけ", () => {
    const received = (from: string, to: string) => {
      const material = decodeFixture("18_00_01_260830_VPWW55_fukui_L5.xml", "live", (xml) => {
        const at = xml.indexOf("<Code>1821000</Code>", xml.indexOf("<Body")), start = from.startsWith("<Warning") ? xml.indexOf(from) : xml.lastIndexOf(from, at);
        expect(Math.min(at, start)).toBeGreaterThan(0);
        return xml.slice(0, start) + to + xml.slice(start + from.length);
      });
      const now = { wallTimeMs: Date.parse("2026-08-30T06:52:00+09:00"), monotonicMs: 0 }, result = { kind: "decoded", material } as const;
      const { state } = restoreOwner({ runId: "run", place: "weatherCurrent", clock: now, restored: { "U-W": { kind: "empty" } } }, linkedUnitTable, linkedUnitCodecs);
      const step = receiveOwner(state, { runId: "run", inputId: material.inputId, result }, now, linkedUnitTable), report = inputTerminal(result, step.outcomes, false);
      if (report == null) throw new Error("端末に出す報が無い");
      const kept = step.state.units["U-W"]!.partials.flatMap(({ phenomena }) => Object.entries(phenomena)).find(([token]) => token.includes("1821000"));
      return [kept?.[1], terminal()([reportUnit(report)]).slice(4, -1)];
    };
    const row = (status: string) => [expect.objectContaining({ code: "43", status })], x = (status: string) => `<x:Status xmlns:x="urn:x">${status}</x:Status>`;
    const WHOLE = ["レベル４大雨危険警報  坂井市　永平寺町"], STATUS = "<Status>継続</Status>", TOWN = 'type="気象警報・注意報（市町村等）"';
    expect(received(STATUS, `${x("継続")}<Status>解除</Status>`)).toEqual([row("解除"), ["レベル４大雨危険警報  永平寺町"]]);
    expect(received(STATUS, `${x("解除")}${STATUS}`)).toEqual([row("継続"), WHOLE]);
    expect(received(`<Warning ${TOWN}`, `<Warning ${TOWN.replace("type", "Type")}`)).toEqual([row("継続"), WHOLE]);
  });

  // P4-TLT-T05（受入条件、AC04 (2)）。1 報の形は tsunami.test.ts、時系列情報は layout11.test.ts。
  it("降灰予報（定時）のまとめは、読めなかった所のある報が 1 つでもあれば、末尾の行のすぐ上に 1 行を出す", () => {
    const ASH = "66_01_01_210517_VFVO53.xml", doubled = (xml: string): string => { const at = xml.indexOf("<Body"); return xml.slice(0, at) + swap(/<Area>\s*(<Name>[^<]*<\/Name>)/, "<Area>$1$1")(xml.slice(at)); };
    const whole = short(ASH, "U-V"), broken = short(ASH, "U-V", doubled);
    const ash = (...reports: (typeof whole)[]) => terminal()([{ kind: "ashfall", reports, prompt: null }]).slice(-2);
    expect(ash(whole, whole)[0]).not.toBe("内容の一部を処理できませんでした");
    expect(ash(whole, broken)).toEqual(["内容の一部を処理できませんでした", "VFVO53 ・ 気象庁"]);
  });

  it("処理できなかった報は帯と 1 行で出す（P3-TO-D-UNREADABLE、作者裁定 A）。発表時刻が無ければ受信の時刻と「受信」", () => {
    const card = { kind: "unreadable", inputId: "i", headType: "VXSE53", operation: "normal", receivedAt: new Date(2026, 10, 3, 2, 10, 30).getTime(),
      reason: "requiredStructureInvalid", title: "震源・震度に関する情報", headline: null, reportDateTimeRaw: "2026-11-03T02:10:00+09:00", rawCut: false,
      count: 1, hasRaw: true } as const;
    expect(terminal()([{ kind: "unreadable", card, prompt: null }])).toEqual(["", band("処理できなかった電文 VXSE53", "02:10:00"), "震源・震度に関する情報 を処理できませんでした。"]);
    expect(terminal()([{ kind: "unreadable", card: { ...card, title: null, reportDateTimeRaw: null }, prompt: null }])).toEqual([
      "", `━ 処理できなかった電文 VXSE53 ${"━".repeat(80 - 27 - 6 - 13)} 02:10:30 受信 ━`, "VXSE53 を処理できませんでした。"]);
  });
});
