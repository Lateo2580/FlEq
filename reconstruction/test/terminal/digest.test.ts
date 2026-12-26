import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { ListHead, RecoveryDigestView, RecoveryProgressUnit } from "../../contracts/p3-recovery.types";
import { buildDigest } from "../../src/recovery/recovery";
import { rowsByHeadType } from "../../src/runtime/unit-coverage";
import { painter } from "../../src/terminal/color";
import { createRenderer, typeName } from "../../src/terminal/format";
import { harness, inputDoneOf, reportOf } from "./terminal-fixture";

// spec §6.6 の図の値に、0 件の分野（U-W）、同じ題名の 2 つの VXKO（U-R）、表に無い種類と取り直しの上限で切れた題名（U-V）を足した digest。
const head = (title: string, time: string) => ({ headType: "VXSE53", operation: "normal" as const, title, headline: "見出し文",
  reportDateTime: `2026-11-03T${time}:00+09:00`, receivedAt: 0 });
const DIGEST: RecoveryDigestView = { units: [
  { unit: "U-T", beforeWindow: false, kind: "unsatisfied", reason: "fetchFailed" },
  { unit: "U-Q", beforeWindow: true, kind: "listed", heads: [head("震源・震度に関する情報", "06:12"), head("震度速報", "04:40"), head("震度速報", "02:31")],
    omitted: { VXSE52: 2 } },
  { unit: "U-W", beforeWindow: false, kind: "listed", heads: [], omitted: {} },
  { unit: "U-V", beforeWindow: false, kind: "listed", heads: [head("降灰予報（定時）[truncated:fieldLimit]", "05:00")], omitted: { VFVO52: 1, VFVO53: 300, VXXX99: 2 } },
  { unit: "U-R", beforeWindow: false, kind: "listed", heads: [], omitted: { VXKO50: 2, VXKO61: 3 } },
] };

// 見本の報の日の時計（日の違う報には日が付く、P4-RDG-AC03 (2)）。
const clockAt = (time: string) => () => ({ wallTimeMs: Date.parse(time), monotonicMs: 0 }), TODAY = "2026-11-03T07:00:00+09:00";

describe("P3-TO-T15 起動時のまとめ（spec §6.6、AC14）", () => {
  // P3-TL7-T01（受入条件 P3-TL7-AC01・AC02）
  it("最初の digest だけを図の形で出し、digest の無い snapshot と 2 枚目以後は何も出さない", async () => {
    const h = harness({ clock: clockAt(TODAY) });
    h.output.sink.digest(null);
    expect(h.lines).toEqual([]);
    h.output.sink.digest(DIGEST);
    h.output.sink.digest(DIGEST);
    expect(h.lines).toEqual([
      `━ FlEq が止まっていた間に出た情報（7 日前まで） ${"━".repeat(80 - 45 - 3)}`,
      "7 日より前の情報は再取得していません",
      "津波       再取得に失敗しました",
      "地震         5 件",
      "  06:12  震源・震度に関する情報",
      "  04:40  震度速報",
      "  02:31  震度速報",
      "  ほか 震源に関する情報 2 件",
      "火山       304 件",
      "  05:00  降灰予報（定時）…",
      "  ほか 降灰予報（定時） 300 件　その他 2 件　噴火に関する火山観測報 1 件",
      "洪水         5 件",
      "  ほか 指定河川洪水予報 5 件",
    ]);
    await h.output.close();
    // 分野の名前は太字（Q-TO8-DIGEST）。
    const strong = painter(3)("strong", "地震");
    expect(createRenderer(3).render({ columns: 80, dropped: 0, units: [{ kind: "notice", notice: { kind: "digest", digest: DIGEST, nowMs: Date.parse(TODAY) }, prompt: null }] })).toContain(strong);
  });
  // 受入条件（作者裁定 A、2026-11-08）: 全部 0 件なら 7 日より前の印があっても帯ごと出さない。取り直せなかった分野があれば出す。
  it("全部の分野が 0 件のまとめは何も出さず、取り直せなかった分野が 1 つあれば帯から出す", async () => {
    const empty: RecoveryDigestView = { units: [{ unit: "U-Q", beforeWindow: true, kind: "listed", heads: [], omitted: {} },
      { unit: "U-W", beforeWindow: true, kind: "listed", heads: [], omitted: {} }] };
    const quiet = harness({ clock: clockAt(TODAY) });
    quiet.output.sink.digest(empty);
    expect(quiet.lines.join("")).toBe("");
    await quiet.output.close();
    const failed = harness({ clock: clockAt(TODAY) });
    failed.output.sink.digest({ units: [...empty.units, { unit: "U-T", beforeWindow: false, kind: "unsatisfied", reason: "fetchFailed" }] });
    expect(failed.lines).toEqual([`━ FlEq が止まっていた間に出た情報（7 日前まで） ${"━".repeat(80 - 45 - 3)}`, "7 日より前の情報は再取得していません", "津波       再取得に失敗しました"]);
    await failed.output.close();
  });
});

// P3-TL7-T02（契約境界 P3-TL7-AC01）
describe("P3-TL7-T02 まとめの題名の表", () => {
  it("まとめに載る分野の ready の型は全部表で引け、実物の電文の Control の Title から版の印と末尾の a を除いた名前と一致する", () => {
    const listed = [...rowsByHeadType].filter(([, row]) => row.status === "ready" && row.unit !== "U-E").map(([type]) => type);
    expect(listed.filter((type) => typeName(type) === "その他")).toEqual([]);
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);
    let compared = 0;
    for (const path of files("test/fixtures").filter((name) => name.endsWith(".xml"))) {
      const type = /_(V[A-Z]{3}\d\d)/.exec(path)?.[1], title = /<Control>[\s\S]*?<Title>(.*?)<\/Title>/.exec(readFileSync(path, "utf8"))?.[1];
      if (type == null || title == null || !listed.includes(type)) continue;
      expect(typeName(type), path).toBe(title.replace(/（Ｒ０６）|（Ｈ３０）/g, "").replace(/a$/, ""));
      compared += 1;
    }
    expect(compared).toBeGreaterThan(100);
  });
});

describe("P4-RDG-T03 起動のまとめの取消と日", () => {
  const NOW = Date.parse("2022-05-10T19:00:00+09:00");
  // 一覧の頭は見本の電文の字から作る（dmdata の一覧の題・発表の時刻・InfoType と同じ字）。
  const listed = (path: string, unit: "U-Q" | "U-R", change: Partial<ListHead> = {}): ListHead => {
    const xml = readFileSync(`test/fixtures/${path}`, "utf8"), headXml = xml.slice(xml.indexOf("<Head")), tag = (name: string) => new RegExp(`<${name}>([^<]*)<`).exec(headXml)![1];
    return { id: path, unit, headType: /V[A-Z]{3}\d\d/.exec(path)![0], receivedAtMs: NOW - 60_000, operation: "normal", title: tag("Title"), headline: null, reportDateTime: tag("ReportDateTime"), infoType: tag("InfoType"),
      serial: null, eventId: null, controlDateTime: null, controlStatus: "通常", test: false, editorialOffice: null, ...change };
  };
  async function linesAt(time: string, heads: readonly ListHead[]): Promise<readonly string[]> {
    const h = harness({ clock: clockAt(time) });
    h.output.sink.digest(buildDigest([{ unit: heads[0].unit, kind: "listed", heads }], {}).digest);
    await h.output.close();
    return h.lines.filter((line) => line.startsWith("  "));
  }
  const CANCEL = "32-35_10_01_220510_VXSE51.xml";

  it("acceptance / P4-RDG-AC03 (1): 取消の見本の震度速報に「 取消」が付き、題に「取消」のある洪水には付かず、切れた題は「… 取消」", async () => {
    expect(await linesAt("2022-05-10T18:30:00+09:00", [listed(CANCEL, "U-Q")])).toEqual(["  18:10  震度速報 取消"]);
    expect(await linesAt("2019-05-27T12:30:00+09:00", [listed("synthetic_VXKO50_cancel.xml", "U-R")])).toEqual(["  12:00  ○○川上流氾濫警戒情報の取消"]);
    const long = (await linesAt("2022-05-10T18:30:00+09:00", [listed(CANCEL, "U-Q", { title: "川".repeat(100) })])).join("");
    expect(long.replace(/\s/g, "")).toMatch(/^18:10川+…取消$/);
  });

  it("acceptance / P4-RDG-AC03 (2): 日の違う報だけに日が付き、日の境は日本時間の 0 時、発表の時刻の無い行は受信の日で決まる", async () => {
    const TITLE = "善福寺川レベル４氾濫危険警報";
    const flood = (reportDateTime: string | null) => listed("synthetic_VXKO50_cancel.xml", "U-R", { title: TITLE, infoType: "発表", reportDateTime, receivedAtMs: Date.parse("2026-08-20T21:51:00+09:00") });
    for (const [now, day] of [["2026-08-20T23:59:59+09:00", ""], ["2026-08-21T00:00:00+09:00", "20日 "], ["2026-08-21T08:59:00+09:00", "20日 "]] as const) {
      expect([now, await linesAt(now, [flood("2026-08-20T21:50:00+09:00")]), await linesAt(now, [flood(null)])]).toEqual([now, [`  ${day}21:50  ${TITLE}`], [`  ${day}21:51  ${TITLE}`]]);
    }
    // UTC で書かれた時刻は日本時間に直し、時刻として読めない字は受信の時刻にする。
    expect(await linesAt("2026-08-21T08:00:00+09:00", [flood("2026-08-20T15:30:00Z")])).toEqual([`  00:30  ${TITLE}`]);
    const unread = ["2026-08-20T99:99:00+09:00", "2026-08-20", "2026-08-20T20:00:00", "2026-02-30T20:00:00+09:00"], shown: (readonly string[])[] = [];
    for (const raw of unread) shown.push([raw, ...await linesAt("2026-08-21T08:00:00+09:00", [flood(raw)])]);
    expect(shown).toEqual(unread.map((raw) => [raw, `  20日 21:51  ${TITLE}`]));
  });
});

describe("P4-RDG-T04 失敗の後に取れた事の 1 行", () => {
  it("contractBoundary / P4-RDG-AC04: まとめに失敗と出した分野だけ、取れた行を 1 回、同じ採用のブロックの後に出す", async () => {
    const h = harness({ clock: clockAt(TODAY) }), DONE = "起動時に再取得できなかった情報を、再取得しました（津波）";
    const failed = (unit: "U-T" | "U-V") => ({ unit, beforeWindow: false, kind: "unsatisfied" as const, reason: "fetchFailed" as const });
    const view: RecoveryDigestView = { units: [failed("U-T"), failed("U-V"), { unit: "U-Q", beforeWindow: false, kind: "listed", heads: [head("震度速報", "04:40")], omitted: {} }] };
    let read = 0;
    const step = (...progress: readonly RecoveryProgressUnit[]) => { h.output.sink.digest(view, progress); const added = h.lines.slice(read); read = h.lines.length; return added; };
    const unsatisfied = (unit: "U-T" | "U-V", reason: "fetchFailed" | "notAdopted"): RecoveryProgressUnit => ({ unit, state: "unsatisfied", reason });
    expect(step(unsatisfied("U-T", "fetchFailed"), unsatisfied("U-V", "fetchFailed"), { unit: "U-Q", state: "running" }).filter((line) => line.startsWith("起動時に"))).toEqual([]);
    expect(step({ unit: "U-T", state: "running" }, unsatisfied("U-V", "fetchFailed"), { unit: "U-Q", state: "recovered" })).toEqual([]);
    expect(step(unsatisfied("U-T", "notAdopted"), { unit: "U-V", state: "running" })).toEqual([]);
    // host は、反映した採用の返信の後に、進み具合の変わった snapshot を渡す。
    h.output.sink.recoveryDone({ kind: "recoveryDone", recoveryId: "r1", unit: "U-T", output: inputDoneOf("r1", null).output,
      result: { kind: "adopted", generation: 1, inputs: [], cancelled: [], reports: [{ report: reportOf("32-39_11_02_250206_VTSE41.xml", "U-T"), always: false }] } });
    const taken = step({ unit: "U-T", state: "recovered" }, unsatisfied("U-V", "notAdopted"));
    expect([taken.filter((line) => line.includes("（再取得）")).length, taken.at(-1), taken.filter((line) => line.startsWith("起動時に")).length]).toEqual([1, DONE, 1]);
    expect(step(unsatisfied("U-T", "fetchFailed"))).toEqual([]);
    expect(step({ unit: "U-T", state: "recovered" })).toEqual([]);
    await h.output.close();
  });
});
