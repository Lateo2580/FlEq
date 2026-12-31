import { describe, expect, it } from "vitest";

import { answerStations, askStations, followStations, NO_STATIONS, type StationReport, type StationState } from "../../src/display/screen/stations";

const SECOND = 1_000;
const report = (id: string, rev: string, stations = 1): StationReport => ({ id, rev, stations });
const station = (code: string) => ({ code, name: `観測点${code}`, areaCode: null, areaName: null, sensor: null, firstHeight: { arrivalTimeRaw: null, initial: null, condition: null },
  maxHeight: { dateTimeRaw: null, condition: null, height: { value: { kind: "number", value: 0.5, raw: "0.5" }, condition: null, description: "０．５ｍ" } } });
type Ask = NonNullable<StationState["asking"]>;
// 製品の詳細の応答と同じ形（1 ページ 100 地点）
const answer = ({ id, revision, page }: Ask, count = 1): object => ({ streamId: "s", kind: "ok", part: "stations", id, revision, page, pageCount: Math.max(1, Math.ceil(count / 100)), itemCount: count, omitted: [],
  items: Array.from({ length: Math.min(100, count - page * 100) }, (_, i) => ({ index: page * 100 + i, item: station(String(page * 100 + i)) })) });

// 時刻を持つ 1 本の列。受信・応答・1 秒の処理のどれの後にも、次の要求を出す（main.ts と同じ）
function line() {
  let state: StationState = NO_STATIONS, now = 0;
  const asked: string[] = [];
  const step = (next: StationState): void => {
    const last = state.asking;
    state = askStations(next, now);
    if (state.asking != null && state.asking !== last) asked.push(`${state.asking.id}${state.asking.revision}/${state.asking.page}`);
  };
  return {
    asked, get state() { return state; },
    get ask(): Ask { if (state.asking == null) throw new Error("no request"); return state.asking; },
    follow(reports: readonly StationReport[], stream = "s") { step(followStations(state, stream, reports)); },
    reply(body: unknown = answer(state.asking!), ask = state.asking!) { step(answerStations(state, ask, body)); },
    wait(seconds: number) { for (let i = 0; i < seconds; i++) { now += SECOND; step(state); } },
    shown: (id = "A") => { const table = state.tables.get(id); return table == null ? "まだ無い" : table.kind === "failed" ? "取れない" : `そろった ${table.rev} ${table.stations.length}`; },
  };
}

// P4-TSS-T02 契約境界（P4-TSS-AC02・AC03）
describe("P4-TSS-T02 観測点の表の要求と状態は、見出し・応答・時刻だけで決まる", () => {
  it("(a)〜(h) ページ・版の替わり・失敗・取り直し・stream・順番・戻り", () => {
    // (a) 250 地点は 3 ページ
    const pages = line(), seen: string[] = [];
    pages.follow([report("A", "1", 250)]);
    for (let i = 0; i < 3; i++) { seen.push(pages.shown()); pages.reply(answer(pages.ask, 250)); }
    expect([pages.asked, seen, pages.shown(), pages.state.asking]).toEqual([["A1/0", "A1/1", "A1/2"], ["まだ無い", "まだ無い", "まだ無い"], "そろった 1 250", null]);

    // (b) 2 ページ目の前に版が替わる。遅れて届いた旧い版の応答は使わない
    const replaced = line();
    replaced.follow([report("A", "1", 250)]); replaced.reply(answer(replaced.ask, 250));
    const old = replaced.ask;
    replaced.follow([report("A", "2", 1)]);
    expect(replaced.ask).not.toBe(old);
    const kept = replaced.state;
    replaced.reply(answer(old, 250), old);
    expect(replaced.state).toBe(kept);
    replaced.reply();
    expect([replaced.asked, replaced.shown()]).toEqual([["A1/0", "A1/1", "A2/0"], "そろった 2 1"]);

    // (c) そろった後の版の替わりと、0 地点の版。同じ見出しの続報では、表も状態も同じ物のまま
    const done = line();
    done.follow([report("A", "1")]); done.reply();
    const before = done.state.tables;
    done.follow([report("A", "1")]); done.wait(1);
    expect(done.state.tables).toBe(before);
    done.follow([report("A", "2")]);
    expect([done.shown(), done.ask.revision]).toEqual(["まだ無い", "2"]);
    done.follow([report("A", "3", 0)]);
    expect([done.shown(), done.state.asking, done.asked]).toEqual(["そろった 3 0", null, ["A1/0", "A2/0"]]);

    // (d) 失敗（null は、通信の失敗・5 秒・200 のほかの応答）と、形の合わない 1 地点。30 秒の取り直し
    const broken = (change: object) => { const ask = { id: "A", revision: "1", page: 0 } as Ask, whole = answer(ask, 2); return { ...whole, items: [{ index: 0, item: station("0") }, { index: 1, item: { ...station("1"), ...change } }] }; };
    const bodies: readonly (readonly [string, unknown])[] = [["503", null], ["名前が無い", broken({ name: undefined })], ["高さの数が字", broken({ maxHeight: { dateTimeRaw: null, condition: null, height: { value: { kind: "number", value: "1", raw: "1" }, condition: null, description: null } } })],
      ["知らない種類の値", broken({ maxHeight: { dateTimeRaw: null, condition: null, height: { value: { kind: "other", raw: "1" }, condition: null, description: null } } })], ["違う版", { ...answer({ id: "A", revision: "1", page: 0 } as Ask, 2), revision: "9" }], ["409 の中身", { kind: "error", reason: "versionChanged", revision: null }]];
    for (const [name, body] of bodies) {
      const failed = line();
      failed.follow([report("A", "1", 2)]); failed.wait(3); failed.reply(body);
      failed.wait(26);
      expect([name, failed.shown(), failed.asked.length]).toEqual([name, "取れない", 1]);
      failed.wait(1); // 前の要求を出してから 30 秒
      expect([name, failed.shown(), failed.asked]).toEqual([name, "取れない", ["A1/0", "A1/0"]]);
      failed.reply(body); failed.follow([report("A", "2")]); // 失敗の後に版が替わるとすぐ
      expect([name, failed.shown(), failed.asked.at(-1)]).toEqual([name, "取れない", "A2/0"]);
      failed.reply();
      expect([name, failed.shown()]).toEqual([name, "そろった 2 1"]);
    }

    // (e) 1 度もそろわないまま、1 秒ごとに版が替わる
    const never = line(), states: string[] = [];
    for (let rev = 1; rev <= 5; rev++) { never.follow([report("A", String(rev))]); states.push(never.shown()); never.wait(1); }
    expect(states).toEqual(["まだ無い", "取れない", "取れない", "取れない", "取れない"]);

    // (f) 同じ版で streamId だけが替わる
    const stream = line();
    stream.follow([report("A", "1"), report("B", "1", 250)]); stream.reply(); stream.reply(answer(stream.ask, 250));
    stream.follow([report("A", "1"), report("B", "1", 250)], "t");
    expect([stream.asked, stream.ask.streamId, stream.shown("A"), stream.shown("B")]).toEqual([["A1/0", "B1/0", "B1/1", "B1/0"], "t", "そろった 1 1", "まだ無い"]);
    // 失敗の後の 30 秒を待つ間に streamId が替わると、待たずに取り直す
    const early = line();
    early.follow([report("A", "1")]); early.reply(null); early.follow([report("A", "1")], "t");
    expect([early.asked, early.shown()]).toEqual([["A1/0", "A1/0"], "取れない"]);

    // (g) A と B の版が交互に替わり続けても、2 ページの C がそろう。失敗して 30 秒を待つ見出しは、後ろの見出しを止めない
    const queue = line(), revs = { A: 1, B: 1 };
    const heads = () => [report("A", String(revs.A)), report("B", String(revs.B)), report("C", "1", 150)];
    queue.follow(heads());
    for (let i = 0; i < 6; i++) { const { id } = queue.ask; queue.reply(answer(queue.ask, id === "C" ? 150 : 1)); if (id !== "C") { revs[id as "A" | "B"]++; queue.follow(heads()); } }
    expect([queue.asked.slice(0, 6), queue.shown("C")]).toEqual([["A1/0", "B1/0", "C1/0", "A2/0", "B2/0", "C1/1"], "そろった 1 150"]);
    // 待つ間に版が替わっても、列の順は変わらない
    const waiting = line();
    waiting.follow([report("A", "1"), report("B", "1"), report("C", "1")]); waiting.follow([report("A", "1"), report("B", "2"), report("C", "1")]); waiting.reply(); waiting.reply();
    expect(waiting.asked).toEqual(["A1/0", "B2/0", "C1/0"]);
    const gate = line();
    gate.follow([report("A", "1"), report("B", "1")]); gate.reply(null); gate.reply();
    expect([gate.shown("A"), gate.shown("B")]).toEqual(["取れない", "そろった 1 1"]);

    // (h) 503 の後に見出しが消えて、同じ版で戻る。要求の途中で消えた見出しの要求は打ち切る
    const back = line();
    back.follow([report("A", "1")]); back.reply(null); back.follow([]);
    expect(back.shown()).toBe("まだ無い");
    back.follow([report("A", "1")]);
    expect([back.shown(), back.asked]).toEqual(["まだ無い", ["A1/0", "A1/0"]]);
    back.follow([]);
    expect([back.state.asking, back.state.tables.size]).toEqual([null, 0]);
    // 同じ id の見出しが 2 つ届いても、要求は 1 巡
    const twice = line();
    twice.follow([report("A", "1"), report("A", "1")]); twice.reply();
    expect([twice.asked, twice.shown()]).toEqual([["A1/0"], "そろった 1 1"]);
  });

  it("(i) 届いた番号が見出しの数まで 1 つずつ続かない応答は、欠けたまま完了にも、要求の繰り返しにもならない", () => {
    const seats = (...indexes: readonly number[]) => indexes.map((index) => ({ index, item: station(String(index)) })), lost = (...indexes: readonly number[]) => indexes.map((index) => ({ index, reason: "pageBudget" }));
    const rows: readonly (readonly [string, object, string])[] = [
      ["空のページ", { items: [] }, "取れない"], ["空のページで、続きが在る", { items: [], pageCount: 1000 }, "取れない"], ["全部届いたのに、続きが在る", { items: seats(0, 1, 2), pageCount: 1000 }, "取れない"],
      ["全部届いたのに、ページの数が 0", { items: seats(0, 1, 2), pageCount: 0 }, "取れない"], ["途中なのに、続きが無い", { items: seats(0, 1) }, "取れない"], ["見出しより多い", { items: seats(0, 1, 2, 3) }, "取れない"], ["1 地点ずつ届く", { items: seats(0), pageCount: 3 }, "取れない"], ["重複", { items: seats(0, 1, 1) }, "取れない"], ["欠番", { items: seats(0, 2, 3) }, "取れない"],
      ["落ちた地点と重なる", { items: seats(0, 1), omitted: lost(1) }, "取れない"], ["落ちた地点に番号が無い", { items: seats(0, 1), omitted: [{}] }, "取れない"], ["間の 1 地点が落ちた", { items: seats(0, 2), omitted: lost(1) }, "そろった 1 2"]];
    for (const [name, change, want] of rows) {
      const one = line();
      one.follow([report("A", "1", 3)]); one.reply({ ...answer(one.ask, 3), ...change });
      expect([name, one.shown(), one.asked]).toEqual([name, want, ["A1/0"]]);
    }
    // ページの数が、見出しの数と合わない
    const three = line();
    three.follow([report("A", "1", 150)]); three.reply({ ...answer(three.ask, 150), pageCount: 3 });
    expect([three.shown(), three.asked]).toEqual(["取れない", ["A1/0"]]);
    // 2 ページ目が、1 ページ目の続きから始まらない
    const again = line();
    again.follow([report("A", "1", 150)]); again.reply(answer(again.ask, 150)); again.reply({ ...answer(again.ask, 150), items: seats(...Array.from({ length: 50 }, (_, i) => i)) });
    expect([again.shown(), again.asked]).toEqual(["取れない", ["A1/0", "A1/1"]]);
  });
});
