import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import type { DecodedMaterial, Operation } from "../../contracts/p1-parser-boundary.types";
import type { WeatherCurrentSnapshot, WeatherCurrentUnitState } from "../../contracts/p2-weather-current-unit.types";
import type { WeatherCurrentDetailResponse } from "../../contracts/p3-uw-canon.types";
import { decodeMaterial } from "../../src/decode-material/decode-material";
import { VPNO_TYPE, reduceWeatherCurrentMeaning } from "../../src/domains/weather-current/weather-current";
import { ingestXmlData } from "../../src/ingress/ingress";
import { initialUnits } from "../../src/runtime/owner-runtime";
import { weatherCurrentAreas, weatherCurrentDetail, weatherCurrentVocabSources } from "../../src/units/weather-current/weather-current-public";
import { reduceWeatherCurrentUnit, toWeatherCurrentView, weatherCurrentUnitCodec } from "../../src/units/weather-current/weather-current-unit";

// P3-UW-CANON-001 の unit の側（件数・取消・合わせ・公開形・詳細の 1 ページ・受信経路の計算量）。
const NOW = 1_800_000_000_000;
const empty = (): WeatherCurrentUnitState => initialUnits["U-W"];
const clock = (monotonicMs = 0) => ({ wallTimeMs: NOW, monotonicMs });
const KYOTO = "15_16_02_251222_VPWW57", MATSUE = "15_17_01_251222_VPWW55", NATIONAL = "15_18_01_250630_VPWS50";
const FUKUI = "18_00_01_260830_VPWW55_fukui_L5", RELEASE = "18_00_01_260830_VPWW55_fukui_release";

function decode(file: string, headType: string, transform: (xml: string) => string = (xml) => xml, inputId = file): DecodedMaterial {
  const entered = ingestXmlData({ inputId, inputSequence: 1, receivedAt: NOW, origin: "replay", kind: "replay",
    body: Buffer.from(transform(readFileSync(`test/fixtures/${file}.xml`, "utf8"))), headType });
  if (entered.kind !== "accepted") throw new Error(entered.diagnostic.reason);
  const decoded = decodeMaterial(entered.item);
  if (decoded.kind !== "decoded") throw new Error(decoded.diagnostic.reason);
  return decoded.material;
}
const receive = (state: WeatherCurrentUnitState, material: DecodedMaterial, monotonicMs = 0) =>
  reduceWeatherCurrentUnit(state, { kind: "receive", material, clock: clock(monotonicMs) });
const office = (name: string) => (xml: string) => xml.replace(/<EditorialOffice>[^<]*<\/EditorialOffice>/, `<EditorialOffice>${name}</EditorialOffice>`);
const at = (time: string) => (xml: string) => xml.replace(/<ReportDateTime>[^<]*<\/ReportDateTime>/, `<ReportDateTime>${time}</ReportDateTime>`);
const operation = (value: Operation) => (xml: string) => xml.replace("<Status>通常</Status>", `<Status>${{ normal: "通常", training: "訓練", test: "試験" }[value]}</Status>`);
const inBody = (change: (body: string) => string) => (xml: string) => { const start = xml.indexOf("<Body"); return xml.slice(0, start) + change(xml.slice(start)); };
const cancel = (time: string) => (xml: string) => at(time)(xml).replace("<InfoType>発表</InfoType>", "<InfoType>取消</InfoType>").replace(/<Body[\s\S]*<\/Body>/, "<Body/>");
// 合成の全国報は Body の Warning を区域ごとの Item に直して使う（weather-current-unit.test.ts の bodyWarning と同じ）。
function bodyWarning(xml: string): string {
  const information = xml.match(/<Information type="気象警報・注意報（市町村等）">([\s\S]*?)<\/Information>/)?.[1];
  if (information == null) throw new Error("fixture has no warning information");
  const items = information.replace(/<\/Kind>/g, "<Status>発表</Status></Kind>").replace(/<Areas[^>]*>([\s\S]*?)<\/Areas>/g, "$1");
  return xml.replace(/<Body[^>]*\/>/, `<Body><Warning type="気象警報・注意報（市町村等）">${items}</Warning></Body>`);
}
const compose = (...steps: ((xml: string) => string)[]) => (xml: string) => steps.reduce((value, step) => step(value), xml);
// 公開形の比べ（版と復元の印の数は除く）。
const comparable = (state: WeatherCurrentUnitState) => weatherCurrentAreas(state).map(({ revision: _revision, restoredCellCount: _restored, names: _names, ...rest }) => rest)
  .sort((left, right) => left.subject < right.subject ? -1 : 1);
function rows(state: WeatherCurrentUnitState, prefecture: string, operationValue: Operation = "normal") {
  const area = weatherCurrentAreas(state).find((item) => item.prefecture === prefecture && item.operation === operationValue);
  if (area == null) return null;
  const pages: WeatherCurrentDetailResponse[] = [];
  for (let page = 0, count = 1; page < count; page++) {
    const value = weatherCurrentDetail(state, { unit: "U-W", part: "areas", id: area.id, revision: area.revision, page }, { contentRevision: String(state.contentRevision) });
    pages.push(value);
    count = value.kind === "ok" ? value.pageCount : 0;
  }
  return pages.flatMap((page) => page.kind === "ok" && page.part !== "index" ? page.rows.map((item) => item.row) : []);
}
const codeOf = (token: string): string => { const parsed: unknown = JSON.parse(token); return Array.isArray(parsed) && typeof parsed[4] === "string" ? parsed[4] : ""; };
const without = (values: readonly (readonly unknown[])[] | null) => (values ?? []).map((row) => row.slice(0, 6));

describe("P3-UWC-T01 acceptance (AC01): normal partials up to 384 without eviction, training・test 64 with eviction", () => {
  it("adopts the 129th and the 145th normal subjects, refuses only the 385th, and evicts only within training・test", () => {
    let state = empty();
    for (let index = 0; index < 384; index++) {
      const step = receive(state, decode(MATSUE, "VPWW55", office(`官署${index}`), `n${index}`));
      if (index === 128 || index === 144) expect([index, step.decisions[0].decision]).toEqual([index, "changed"]);
      state = step.state;
    }
    expect(state.partials).toHaveLength(384);
    const refused = receive(state, decode(MATSUE, "VPWW55", office("鍵の外の官署"), "n384"));
    expect(refused.state.unavailable).toMatchObject([{ subject: "normal/VPWW55/鍵の外の官署", reason: "capacityExceeded", lastKnown: null }]);
    expect(refused.diagnostics).toEqual([{ level: "WARN", component: "weather-current", reason: "capacityRejected", unit: "U-W", inputId: "n384" }]);
    expect(refused.state.partials).toEqual(state.partials);
    // training・test は合算 64 件。normal の満杯でも受け、65 件目は training・test の最古を 1 件退去する（normal は消えない）。
    for (let index = 0; index < 64; index++)
      state = receive(state, decode(MATSUE, "VPWW55", compose(office(`訓練${index}`), operation(index % 2 ? "test" : "training"),
        at(`2024-11-02T${12 + Math.floor(index / 60)}:${String(index % 60).padStart(2, "0")}:00+09:00`)), `t${index}`)).state;
    expect([state.partials.filter((item) => item.operation === "normal").length, state.partials.length]).toEqual([384, 448]);
    const evicting = receive(state, decode(MATSUE, "VPWW55", compose(office("訓練64"), operation("training"), at("2024-11-02T13:30:00+09:00")), "t64"));
    expect(evicting.diagnostics).toContainEqual({ level: "INFO", component: "weather-current", reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 });
    expect(evicting.state.partials.some((item) => item.source.inputId === "t0")).toBe(false);
    expect([evicting.state.partials.filter((item) => item.operation === "normal").length, evicting.state.partials.length]).toEqual([384, 448]);
  }, 60_000);
});

describe("P4-WH-T03 acceptance (P4-WH-AC03): a cancel removes the current value and never goes back to an earlier version", () => {
  const BASE = "synthetic_VPWS50_fukui_base";
  // 福井にだけ特別警報がある全国の報の、栃木県宇都宮市の行を特別警報に替える（福井は府県の報も同じ特別警報を持つので、全国の報だけが持つ区域が要る）。
  const utsunomiya = (xml: string) => xml.replace(/<Item>(?:(?!<\/Item>)[\s\S])*<Code>0920100<\/Code>[\s\S]*?<\/Item>/g, (item) => item.replace("<Code>10</Code>", "<Code>33</Code>"));
  const national = (time: string, inputId: string) => decode(BASE, "VPWS50", compose(at(`2026-08-30T${time}:00+09:00`), utsunomiya), inputId);
  const fukui = (time: string, inputId: string) => decode(FUKUI, "VPWW55", at(`2026-08-30T${time}:00+09:00`), inputId);
  const special = (state: WeatherCurrentUnitState, prefecture: string) => [...new Set((rows(state, prefecture) ?? []).filter((row) => row[2] === "33").map((row) => String(row[1])))].sort();
  const received = [national("06:50", "n1"), fukui("06:51", "p1"), fukui("06:52", "p2"), national("07:00", "n2")]
    .reduce((state, material) => receive(state, material).state, empty());
  it("(a) a national cancel leaves Fukui to its own report, removes the other rows as cancelled, and the next national report returns and rings once for Tochigi", () => {
    expect([special(received, "18").length, special(received, "09")]).toEqual([7, ["0920100"]]);
    const step = receive(received, decode(BASE, "VPWS50", cancel("2026-08-30T07:05:00+09:00"), "n-cancel"));
    expect([step.state.national, special(step.state, "18"), weatherCurrentAreas(step.state).map((item) => item.prefecture)]).toEqual([{}, special(received, "18"), ["18"]]);
    const gone = step.displayChanges.filter((change) => change.subject.startsWith("normal/area/") && change.after == null);
    expect([gone.length, gone.every((change) => change.removal === "cancelled")]).toEqual([weatherCurrentAreas(received).length - 1, true]);
    expect(step.state.unavailable.map((item) => [item.subject, item.reason, item.lastKnown?.source.inputId])).toEqual([["normal/VPWS50/気象庁本庁", "historyUnavailable", "n2"]]);
    const next = receive(step.state, national("07:10", "n3"));
    expect([next.state.national.normal?.source.inputId, next.state.unavailable, special(next.state, "09")]).toEqual(["n3", [], ["0920100"]]);
    // P4-WH-AC07 (8): 今の値が無い所からの特別警報なので、もう 1 回鳴る。府県の報が同じ特別警報を持つ福井は数えない。
    expect(next.intents.map((item) => [item.channel, item.payload.level, (Array.isArray(item.payload.targets) ? item.payload.targets : []).map((target) => Array.isArray(target) ? target[2] : null)]))
      .toEqual([["desktop", "critical", ["0920100"]], ["sound", "critical", ["0920100"]]]);
  });
  it("(b) a prefectural cancel shows the last national report again, even a special warning released since, and an older report stays out", () => {
    const released = receive(received, decode(RELEASE, "VPWW55", at("2026-08-30T07:02:00+09:00"), "release")).state;
    expect(special(released, "18")).toEqual([]);
    const step = receive(released, decode(RELEASE, "VPWW55", cancel("2026-08-30T07:03:00+09:00"), "p-cancel"));
    expect([step.state.partials, special(step.state, "18")]).toEqual([[], special(received, "18")]);
    expect(step.state.unavailable.map((item) => [item.subject, item.reason, item.lastKnown?.source.inputId])).toEqual([["normal/VPWW55/福井地方気象台", "historyUnavailable", "release"]]);
    const late = receive(step.state, fukui("06:55", "late"));
    expect([late.decisions[0], late.state.partials]).toMatchObject([{ decision: "unchanged", reason: "stale" }, []]);
  });
});

describe("P3-UWC-T03 contractBoundary (AC08): a save restores the same merge", () => {
  it("keeps the public forms, the detail rows and a same-version winner across encode, decode and restore", () => {
    const kyoto = receive(empty(), decode(KYOTO, "VPWW57")).state.partials[0];
    const clone = (index: number, operationValue: Operation): WeatherCurrentSnapshot => {
      const subject = `${operationValue}/VPWW57/官署${index}`;
      return { ...kyoto, subject, operation: operationValue, office: `官署${index}`, source: { ...kyoto.source, subject, operation: operationValue, inputId: `k${operationValue}${index}` } };
    };
    let state = receive(empty(), decode(NATIONAL, "VPWS50")).state;
    // 同じ版（同じ報時刻と Control/DateTime）の 2 つの partial が同じ区域×Code を持つ。勝つのは compareSnapshot の順で先の報。
    state = receive(state, decode(FUKUI, "VPWW55", office("福井A"), "tie-a")).state;
    state = receive(state, decode(FUKUI, "VPWW55", compose(office("福井B"), inBody((body) => body.replace(/<Status>継続<\/Status>/g, "<Status>発表</Status>"))), "tie-b")).state;
    state = { ...state, partials: [...state.partials, ...Array.from({ length: 382 }, (_, index) => clone(index, "normal")),
      ...Array.from({ length: 64 }, (_, index) => clone(index, index % 2 ? "test" : "training"))] };
    const encoded = weatherCurrentUnitCodec.encode(state);
    const restored = reduceWeatherCurrentUnit(empty(), { kind: "restore", persisted: encoded, clock: clock() }).state;
    expect(weatherCurrentUnitCodec.decode(encoded)).toMatchObject({ kind: "restored", state: { partials: state.partials } });
    expect(comparable(restored).map(({ areas: _areas, codes: _codes, ...rest }) => rest)).toEqual(comparable(state).map(({ areas: _areas, codes: _codes, ...rest }) => rest));
    // 復元の印の行は active に数えないので、復元した直後は areas・codes が空。採用し直せば元と同じ。
    expect(weatherCurrentAreas(restored).every((item) => item.areas.length === 0 && item.restoredCellCount === item.cellCount)).toBe(true);
    for (const prefecture of ["18", "26", "13"]) expect(without(rows(restored, prefecture))).toEqual(without(rows(state, prefecture)));
    expect(rows(state, "18")?.find((row) => row[1] === "180011" && row[2] === "33")?.[3]).toBe("継続");
    const decoded = weatherCurrentUnitCodec.decode(encoded);
    if (decoded.kind !== "restored") throw new Error("decode");
    expect(comparable({ ...decoded.state, contentRevision: 0 })).toEqual(comparable(state));
  });
});

describe("P3-UWC-T04 acceptance (AC04): the national report and partials merge per area and Code", () => {
  const base = () => receive(empty(), decode(NATIONAL, "VPWS50")).state;
  const items = (pairs: readonly (readonly [string, string])[]) => (xml: string) => xml.replace(/<Body[\s\S]*<\/Body>/, `<Body><Warning type="気象警報・注意報（府県予報区等）">${
    pairs.map(([area, code]) => `<Item><Kind><Code>${code}</Code><Status>発表</Status></Kind><Area><Code>${area}</Code></Area></Item>`).join("")}</Warning></Body>`);
  const code15 = inBody((body) => body.replace(/<Code>(?:03|10)<\/Code>/g, "<Code>15</Code>"));
  it("a newer partial row (a release too) replaces the national row of the same area and Code; an older one does not", () => {
    const national = base();
    const nationalRow = rows(national, "18")!.find((row) => row[1] === "180000" && row[2] === "15")!;
    expect(nationalRow[5]).toBe("2019-10-12T09:09:00+09:00");
    const released = receive(receive(national, decode(FUKUI, "VPWW55")).state, decode(RELEASE, "VPWW55", code15)).state;
    expect(rows(released, "18")!.filter((row) => row[1] === "180000" && row[2] === "15").map((row) => [row[3], row[5]]))
      .toEqual([["解除", "2026-08-30T20:04:00+09:00"]]);
    // 『なし』（Code の無い行）は、その報の種類の Code に無い全国報の行を消さない（P3-USD-AC03）。180020 は partial が『なし』でも全国報の行のまま。
    expect(rows(released, "18")!.filter((row) => row[1] === "180020").map((row) => row[5])).toEqual(rows(national, "18")!.filter((row) => row[1] === "180020").map((row) => row[5]));
    const older = receive(national, decode(RELEASE, "VPWW55", compose(code15, at("2019-01-01T00:00:00+09:00")), "older")).state;
    expect(rows(older, "18")!.filter((row) => row[1] === "180000" && row[2] === "15").map((row) => [row[3], row[5]])).toEqual([[nationalRow[3], nationalRow[5]]]);
    // P3-USD-AC03 (1): 全国報より古い partial は、その報の種類（VPWW55）の Code の全国報の行も外さない。
    const rain = (value: WeatherCurrentUnitState) => rows(value, "18")!.filter((row) => ["03", "10", "33", "43"].includes(String(row[2]))).map((row) => [row[1], row[2], row[5]]);
    const fukuiBase = receive(empty(), decode("synthetic_VPWS50_fukui_base", "VPWS50")).state;
    const olderRelease = receive(fukuiBase, decode(RELEASE, "VPWW55", at("2019-01-01T00:00:00+09:00"), "older-release")).state;
    expect([rain(fukuiBase).length > 0, rain(olderRelease)]).toEqual([true, rain(fukuiBase)]);
    // P3-UTP-AC03: 報時刻が同じ（20:04）で Control/DateTime が後の全国報が 43・03 を載せていても、府県の解除が語った区域では VPWW55 の Code の全国報の行を外す。
    const sameTime = receive(receive(empty(), decode("synthetic_VPWS50_fukui_base", "VPWS50", compose(at("2026-08-30T20:04:00+09:00"), (xml) => xml.replace(/<DateTime>[^<]*<\/DateTime>/, "<DateTime>2026-08-30T11:04:59Z</DateTime>")), "same-time")).state, decode(RELEASE, "VPWW55")).state;
    expect(weatherCurrentAreas(sameTime).filter((item) => item.prefecture === "18").map((item) => item.areas.length)).toEqual([0]);
  });
  // 見直し P5-40（受入条件 P3-USD-AC03 (2)）: 種類と Code は気象庁の R06 解説資料の別表 1・別表 3 の字で、製品の表から取らない。
  it("a newer partial that no longer carries its Codes removes exactly the national rows of its own type, for every Code", () => {
    const families = { VPWW55: "03 10 33 43", VPWW57: "08 19 38 48", VPWW58: "02 05 13 15 32 35", VPWW59: "07 16 37", VPWW60: "06 12 36", VPWW61: "14 17 20 21 22 23 24 25 26 27" };
    const all = Object.values(families).join(" ").split(" ").sort();
    const national = receive(empty(), decode(FUKUI, "VPWS50", compose(items(all.map((code) => ["180000", code])), at("2026-08-30T10:00:00+09:00")), "all-codes")).state;
    const none = (xml: string) => items([["180000", ""]])(xml).replace("<Code></Code><Status>発表</Status>", "<Status>発表警報・注意報はなし</Status>");
    const left = (state: WeatherCurrentUnitState) => rows(state, "18")!.flatMap((row) => row[2] == null ? [] : [row[2]]);
    expect(left(national)).toEqual(all);
    for (const [family, codes] of Object.entries(families)) {
      const step = receive(national, decode(FUKUI, family, compose(none, at("2026-08-30T10:05:00+09:00")), family));
      expect([family, left(step.state)]).toEqual([family, all.filter((code) => !codes.split(" ").includes(code))]);
    }
  });
  it("an area the national report still carries after a VPNO50 ending stays the national report's, so an older partial row does not come back", () => {
    // r0 品質の P2: 06:00 の partial が 180000 に Code 03、07:00 の全国報が同じ区域に Code 33 と 180010 に Code 15、11:40 の VPNO50 が 33 を外す。
    let state = receive(empty(), decode(FUKUI, "VPWW55", compose(items([["180000", "03"]]), at("2026-08-30T06:00:00+09:00")), "old-partial")).state;
    state = receive(state, decode(FUKUI, "VPWS50", compose(items([["180000", "33"], ["180010", "15"]]), at("2026-08-30T07:00:00+09:00")), "national")).state;
    const ended = receive(state, decode("18_00_01_260830_VPNO50_switch", "VPNO50"));
    expect(Object.entries(ended.state.national.normal!.phenomena).map(([token, value]) => [codeOf(token), value])).toEqual([["180000", []], ["180010", [{ status: "発表", code: "15", name: null }]]]);
    const restored = reduceWeatherCurrentUnit(empty(), { kind: "restore", persisted: weatherCurrentUnitCodec.encode(ended.state), clock: clock() }).state;
    for (const value of [ended.state, restored]) expect(rows(value, "18")!.map((row) => [row[1], row[2]])).toEqual([["180010", "15"]]);
    // 空になった区域は府県の行も要約の active も変えない（active は 180010 の 15 だけ）。
    expect(weatherCurrentAreas(ended.state)).toMatchObject([{ prefecture: "18", codes: { "15": 1 }, areas: [["prefecture", "180010"]], cellCount: 1 }]);
  });
  it("a storm-surge area the national report does not carry comes from the partial even when it is older", () => {
    const state = receive(base(), decode(KYOTO, "VPWW57", at("2019-01-01T00:00:00+09:00"), "older-kyoto")).state;
    const kyoto = rows(state, "26")!;
    expect(kyoto.filter((row) => row[1] === "2635999").map((row) => row[5])).not.toEqual([]);
    expect(kyoto.filter((row) => row[1] === "2635999").every((row) => row[5] === "2019-01-01T00:00:00+09:00")).toBe(true);
    expect(kyoto.filter((row) => row[1] === "260000").every((row) => row[5] === "2019-10-12T09:09:00+09:00")).toBe(true);
  });
  it("of two partials of the same version the one earlier in the compareSnapshot order stays, before and after a restore", () => {
    let state = receive(empty(), decode(FUKUI, "VPWW55", office("福井B"), "tie-b")).state;
    state = receive(state, decode(FUKUI, "VPWW55", compose(office("福井A"), inBody((body) => body.replace(/<Status>継続<\/Status>/g, "<Status>発表</Status>"))), "tie-a")).state;
    // 福井A が subject の順で先なので、受けた順に依らず 発表 の行が勝つ。
    const winner = (value: WeatherCurrentUnitState) => rows(value, "18")!.filter((row) => row[1] === "180011").map((row) => row[3]);
    expect(winner(state)).toEqual(["発表"]);
    const restored = reduceWeatherCurrentUnit(empty(), { kind: "restore", persisted: weatherCurrentUnitCodec.encode(state), clock: clock() }).state;
    expect(winner(restored)).toEqual(["発表"]);
  });
});

describe("P3-UWC-T05 contractBoundary (AC05): the view carries public forms only", () => {
  it("has no phenomena, exactly the typed fields, areas and codes from the active winners, and a new object when only a winner's value changes", () => {
    // 府県 18 の source は新しい別の報（福井X、Code を 2x に替えて行が重ならない）なので、福井の続報で変わるのは勝った行の値だけ。
    const newest = decode(FUKUI, "VPWW55", compose(office("福井X"), at("2026-08-30T10:00:00+09:00"), inBody((body) => body.replace(/<Code>\d(\d)<\/Code>/g, "<Code>2$1</Code>"))), "newest");
    const first = receive(receive(receive(empty(), decode(NATIONAL, "VPWS50")).state, newest).state, decode(FUKUI, "VPWW55"));
    const view = toWeatherCurrentView(first.state);
    expect(JSON.stringify([view, first.displayChanges]).includes("phenomena")).toBe(false);
    const area = view.areas.find((item) => item.prefecture === "18")!;
    expect(area.source.reportDateTimeRaw).toBe("2026-08-30T10:00:00+09:00"); // 見直し P5-40: 府県の発表時刻は、勝った行のうち最も新しい報の物
    expect(Object.keys(area).sort()).toEqual(["areas", "cellCount", "codes", "id", "names", "operation", "prefecture", "restoredCellCount", "revision", "source", "subject"]);
    const active = rows(first.state, "18")!.filter((row) => row[2] != null && row[2] !== "00" && row[3] !== "解除" && row[3] !== "発表警報・注意報はなし");
    expect(Object.values(area.codes).reduce((sum, value) => sum + value, 0)).toBe(new Set(active.map((row) => `${row[0]}|${row[1]}|${row[2]}`)).size);
    expect(area.areas.length).toBe(new Set(active.map((row) => `${row[0]}|${row[1]}`)).size);
    // 同じ Code のまま 継続→発表 だけが変わる続報（公開形の欄は同じでも勝った行の値が変わる）。
    const next = receive(first.state, decode(FUKUI, "VPWW55", compose(at("2026-08-30T06:52:00+09:00"),
      inBody((body) => body.replace(/<Status>継続<\/Status>/g, "<Status>発表</Status>"))), "status-only"));
    const after = toWeatherCurrentView(next.state).areas.find((item) => item.prefecture === "18")!;
    expect([after === area, after.source, after.codes, after.revision, next.displayChanges.some((change) => change.subject === "normal/area/18")])
      .toEqual([false, area.source, area.codes, String(next.state.contentRevision), true]);
  });
});

describe("P3-UWC-T06 contractBoundary (AC06): one detail page", () => {
  const state = () => {
    const national = receive(empty(), decode(NATIONAL, "VPWS50")).state;
    const lost = receive(receive(national, decode(KYOTO, "VPWW57")).state, decode(KYOTO, "VPWW57", cancel("2020-06-22T23:10:00+09:00"), "kyoto-cancel")).state;
    return lost;
  };
  it("answers the last pages, refuses pageCount, and reports a changed version or a vanished id", () => {
    const value = state(), view = { contentRevision: String(value.contentRevision) };
    const index = weatherCurrentDetail(value, { unit: "U-W", part: "index", revision: view.contentRevision, page: 0 }, view);
    if (index.kind !== "ok" || index.part !== "index") throw new Error("index");
    const last = index.pageCount - 1, entries = Array.from({ length: index.pageCount }, (_, page) => {
      const listed = weatherCurrentDetail(value, { unit: "U-W", part: "index", revision: view.contentRevision, page }, view);
      return listed.kind === "ok" && listed.part === "index" ? listed.entries : [];
    }).flat();
    // (operation, part, key) の順。areas の後に lastKnown。
    expect([entries.length, entries.at(-1)?.part, index.entryCount]).toEqual([index.entryCount, "lastKnown", entries.length]);
    expect(weatherCurrentDetail(value, { unit: "U-W", part: "index", revision: view.contentRevision, page: last }, view)).toMatchObject({ kind: "ok", page: last });
    expect(weatherCurrentDetail(value, { unit: "U-W", part: "index", revision: view.contentRevision, page: index.pageCount }, view)).toEqual({ kind: "error", reason: "invalidRequest", revision: null });
    expect(weatherCurrentDetail(value, { unit: "U-W", part: "index", revision: "999", page: 0 }, view)).toEqual({ kind: "error", reason: "versionChanged", revision: view.contentRevision });
    for (const entry of entries.filter((item) => item.part === "lastKnown" || item.key === "13")) {
      const pageCount = Math.max(1, Math.ceil(entry.rowCount / 256));
      expect(weatherCurrentDetail(value, { unit: "U-W", part: entry.part, id: entry.id, revision: entry.revision, page: pageCount - 1 }, view)).toMatchObject({ kind: "ok", rowCount: entry.rowCount, pageCount });
      expect(weatherCurrentDetail(value, { unit: "U-W", part: entry.part, id: entry.id, revision: entry.revision, page: pageCount }, view)).toEqual({ kind: "error", reason: "invalidRequest", revision: null });
      expect(weatherCurrentDetail(value, { unit: "U-W", part: entry.part, id: entry.id, revision: "0", page: 0 }, view)).toEqual({ kind: "error", reason: "versionChanged", revision: entry.revision });
    }
    expect(weatherCurrentDetail(value, { unit: "U-W", part: "areas", id: "0".repeat(64), revision: "1", page: 0 }, view)).toEqual({ kind: "error", reason: "versionChanged", revision: null });
  });
  it("keeps the HTTP body with a 64-character streamId at or under 65,536 bytes and names every row of the page once", () => {
    const longName = "名".repeat(20_480), name = "x".repeat(1_000);
    const phenomena = Object.fromEntries(Array.from({ length: 256 }, (_, index) => [
      JSON.stringify(["VPWW55", "partial", "福井地方気象台", "気象警報・注意報（市町村等）", String(1_800_000 + index)]),
      [{ status: "発表", code: "03", name: index === 0 ? longName : name }]]));
    const fukui = receive(empty(), decode(FUKUI, "VPWW55")).state;
    const value: WeatherCurrentUnitState = { ...fukui, partials: [{ ...fukui.partials[0], phenomena }] };
    const area = weatherCurrentAreas(value)[0];
    const page = weatherCurrentDetail(value, { unit: "U-W", part: "areas", id: area.id, revision: area.revision, page: 0 }, { contentRevision: "0" });
    if (page.kind !== "ok" || page.part === "index") throw new Error("page");
    const body = JSON.stringify({ streamId: "s".repeat(64), ...page });
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(65_536);
    expect(JSON.parse(body)).toEqual({ streamId: "s".repeat(64), ...page });
    expect(page.omitted).toContainEqual({ index: 0, reason: "pageBudget" });
    expect([...page.rows.map((item) => item.index), ...page.omitted.map((item) => item.index)].sort((a, b) => a - b)).toEqual(Array.from({ length: 256 }, (_, index) => index));
    expect(page.rows.length).toBeGreaterThan(0);
  });
});

describe("P3-UWC-T09 contractBoundary (AC09・AC04 (5)): only the touched prefectures are rebuilt", () => {
  it("a partial changes one prefecture row and its monitor row; a national report leaves a partial-only prefecture out", () => {
    const kyoto = receive(empty(), decode(KYOTO, "VPWW57"));
    expect(kyoto.displayChanges.map((change) => change.subject)).toEqual(["normal/VPWW57/京都地方気象台", "normal/area/26"]);
    const before = receive(kyoto.state, decode("weather-alert-kind-area/synthetic-vpws50-change-density-before", "VPWS50", bodyWarning, "national-before")).state;
    const after = receive(before, decode("weather-alert-kind-area/synthetic-vpws50-change-density-after", "VPWS50", (xml) => at("2026-09-06T11:00:00+09:00")(bodyWarning(xml)), "national-after"));
    expect(after.displayChanges.length).toBeGreaterThan(1);
    expect(after.displayChanges.some((change) => change.subject === "normal/area/26")).toBe(false);
  });
  it("an evicted training partial's prefecture is rebuilt: its Code 03 leaves, the row goes when nothing wins, and a save restores the same", () => {
    const fukui = receive(empty(), decode(FUKUI, "VPWW55", operation("training"), "fukui-training")).state;
    expect(weatherCurrentAreas(fukui)[0]).toMatchObject({ operation: "training", prefecture: "18", codes: expect.objectContaining({ "03": expect.any(Number) }) });
    const kyoto = receive(empty(), decode(KYOTO, "VPWW57", operation("training"), "kyoto-training")).state.partials[0];
    const clones = Array.from({ length: 63 }, (_, index) => ({ ...kyoto, subject: `training/VPWW57/官署${index}`, office: `官署${index}`,
      source: { ...kyoto.source, subject: `training/VPWW57/官署${index}`, inputId: `k${index}`, reportDateTimeRaw: "2026-08-30T07:00:00+09:00" } }));
    const full: WeatherCurrentUnitState = { ...fukui, partials: [...fukui.partials, ...clones] };
    const step = receive(full, decode(KYOTO, "VPWW57", compose(office("新京都"), operation("training"), at("2026-08-30T08:00:00+09:00")), "kyoto-new"));
    expect(step.diagnostics).toContainEqual({ level: "INFO", component: "weather-current", reason: "weatherCurrentCapacityEvicted", unit: "U-W", count: 1 });
    expect(step.displayChanges.find((change) => change.subject === "training/area/18")).toMatchObject({ after: null });
    expect(weatherCurrentAreas(step.state).map((item) => item.prefecture)).toEqual(["26"]);
    const decoded = weatherCurrentUnitCodec.decode(weatherCurrentUnitCodec.encode(step.state));
    if (decoded.kind !== "restored") throw new Error("decode");
    expect(comparable({ ...decoded.state, contentRevision: 0 })).toEqual(comparable(step.state));
  });
});

describe("P3-UWC-T15 contractBoundary (AC09 (5)): ending and tombstone scans do not multiply", () => {
  it("(a) N VPNO50 tombstones mask an older national report like one at a time, reading another held report the same number of times", () => {
    const national = decode(NATIONAL, "VPWS50");
    const nationalState = receive(empty(), national).state.national.normal!;
    const read = (count: number) => {
      const tombstones = Array.from({ length: count }, (_, index) => {
        const subject = `normal/VPNO50/官署${index}`, code = `${String(index + 1).padStart(2, "0")}0000`;
        return { subject, operation: "normal" as const, source: { ...nationalState.source, family: "VPNO50", subject, inputId: `t${index}`, reportDateTimeRaw: "2020-01-01T00:00:00+09:00" },
          affectedScope: [JSON.stringify(["VPNO50", "partial", `官署${index}`, VPNO_TYPE, code])] };
      });
      // ほかの運用区分の報の object を Proxy にして operation の読みを数える。
      let reads = 0;
      const held = new Proxy({ ...nationalState, operation: "training" as const }, {
        get(target, key, receiver) { if (key === "operation") reads++; return Reflect.get(target, key, receiver); } });
      const step = reduceWeatherCurrentMeaning({ ...empty(), national: { training: held }, tombstones }, { kind: "receive", material: national, clock: clock() });
      const reference = Object.fromEntries(Object.entries(nationalState.phenomena).map(([token, value]) => {
        const ended = tombstones.some((item) => codeOf(item.affectedScope[0]).slice(0, 2) === codeOf(token).slice(0, 2));
        return [token, ended && Array.isArray(value) ? value.filter((row) => !(row != null && typeof row === "object" && !Array.isArray(row)
          && typeof row.code === "string" && /^3\d$/.test(row.code))) : value];
      }));
      expect(step.state.national.normal?.phenomena).toEqual(reference);
      return reads;
    };
    expect(read(1)).toBe(read(64));
  });
  it("(b) an ending report builds and spreads its Code sets the same number of times for 16 and 1,024 held areas", () => {
    const ending = decode("18_00_01_260830_VPNO50_switch", "VPNO50");
    const counts = (areas: number) => {
      const phenomena = Object.fromEntries(Array.from({ length: areas }, (_, index) => [
        JSON.stringify(["VPWS50", "national", "気象庁", "気象警報・注意報（市町村等）", String(1_800_000 + index)]), [{ status: "継続", code: "33", name: null }]]));
      const national: WeatherCurrentSnapshot = { subject: "normal/VPWS50/気象庁", operation: "normal", scope: "national", office: "気象庁", phenomena,
        source: { inputId: "n", origin: "replay", operation: "normal", family: "VPWS50", subject: "normal/VPWS50/気象庁",
          reportDateTimeRaw: "2026-08-30T06:00:00+09:00", controlDateTimeRaw: "2026-08-29T21:00:00Z", serialRaw: "", infoTypeRaw: "発表" } };
      let built = 0, spread = 0;
      const Original = Set;
      class Counted<T> extends Original<T> {
        constructor(values?: Iterable<T> | null) { super(values); built++; }
        [Symbol.iterator]() { spread++; return super[Symbol.iterator](); }
      }
      vi.stubGlobal("Set", Counted);
      let step: ReturnType<typeof reduceWeatherCurrentMeaning>;
      try { step = reduceWeatherCurrentMeaning({ ...empty(), national: { normal: national } }, { kind: "receive", material: ending, clock: clock() }); }
      finally { vi.unstubAllGlobals(); }
      expect(Object.values(step.state.national.normal!.phenomena).every((rows) => Array.isArray(rows) && rows.length === 0)).toBe(true);
      return [built, spread];
    };
    expect(counts(16)).toEqual(counts(1_024));
  });
});

describe("P4-WH-T01 acceptance (P4-WH-AC01): an area that appears twice in one report keeps its active warnings", () => {
  // 福井市（1820100）の Item を items（Item ごとの [Code, Status] の並び。Code が null は『なし』の行）に置き換える。
  type Kinds = readonly (readonly [string | null, string])[];
  const NONE = [null, "発表警報・注意報はなし"] as const;
  const city = (items: readonly Kinds[]) => inBody((body) => {
    let found = 0;
    const next = body.replace(/<Item>(?:(?!<\/Item>)[\s\S])*<Code>1820100<\/Code>[\s\S]*?<\/Item>/g, () => { found++; return items.map((kinds) => `<Item>${kinds.map(([code, status]) =>
      `<Kind>${code == null ? "" : `<Code>${code}</Code>`}<Status>${status}</Status></Kind>`).join("")}<Area><Name>福井市</Name><Code>1820100</Code></Area></Item>`).join(""); });
    if (found !== 1) throw new Error(`福井市の Item が ${found}`);
    return next;
  });
  const active = (state: WeatherCurrentUnitState) => rows(state, "18")!.filter((row) => row[1] === "1820100" && row[2] != null && row[3] !== "解除").map((row) => row[2]);
  const kinds = (state: WeatherCurrentUnitState) => weatherCurrentVocabSources(state).find((item) => item.prefecture === "18")!.areaKinds
    .filter((item) => item[0] === "municipality" && item[1] === "1820100").map((item) => item[2]);
  const targets = (step: ReturnType<typeof receive>) => step.intents.map((item) => [item.channel, item.payload.level, (Array.isArray(item.payload.targets) ? item.payload.targets : [])
    .flatMap((target) => Array.isArray(target) && String(target[2]).split(" ").includes("1820100") ? [target[4]] : [])]);
  const cases: readonly (readonly [string, string, string, readonly Kinds[], readonly string[]])[] = [
    ["33 発表 / 15 発表", FUKUI, "VPWW55", [[["33", "発表"]], [["15", "発表"]]], ["15", "33"]],
    ["15 発表 / 33 発表", FUKUI, "VPWW55", [[["15", "発表"]], [["33", "発表"]]], ["15", "33"]],
    ["33 解除 / 33 発表", FUKUI, "VPWW55", [[["33", "解除"]], [["33", "発表"]]], ["33"]],
    ["33 発表 / 33 解除", FUKUI, "VPWW55", [[["33", "発表"]], [["33", "解除"]]], ["33"]],
    ["33 発表 / なし", FUKUI, "VPWW55", [[["33", "発表"]], [NONE]], ["33"]],
    ["なし / 33 発表", FUKUI, "VPWW55", [[NONE], [["33", "発表"]]], ["33"]],
    ["1 つの Item の中の 33 解除・33 発表", FUKUI, "VPWW55", [[["33", "解除"], ["33", "発表"]]], ["33"]],
    ["全国の報の 1 つの Item の中の 33 解除・33 発表", "synthetic_VPWS50_fukui_base", "VPWS50", [[["33", "解除"], ["33", "発表"]]], ["33"]],
  ];
  it("shows the same active codes in the merge, the public kinds, the notice targets and after a restore", () => {
    // P4-WH-D-DUP-TIE: 1 つの Item の中で両方が発表中なら先の行。後の行（引下げ）を残すと、危険警報の通知から福井市が落ちる（P3-USD-AC01）。
    const lowered = receive(empty(), decode(FUKUI, "VPWW55", compose((xml) => xml.replace(/<Code>33<\/Code>/g, "<Code>03</Code>"),
      city([[["43", "発表"], ["43", "特別警報から危険警報"]]]))));
    expect(targets(lowered)).toEqual([["desktop", "warning", [4]], ["sound", "warning", [4]]]);
    const seen = cases.map(([name, file, headType, items]) => {
      const step = receive(empty(), decode(file, headType, city(items)));
      const restored = reduceWeatherCurrentUnit(empty(), { kind: "restore", persisted: JSON.parse(JSON.stringify(weatherCurrentUnitCodec.encode(step.state))), clock: clock() }).state;
      return [name, active(step.state), kinds(step.state), active(restored), targets(step)];
    });
    expect(seen).toEqual(cases.map(([name, , , , codes]) => [name, codes, [codes], codes, [["desktop", "critical", [5]], ["sound", "critical", [5]]]]));
  });
});
