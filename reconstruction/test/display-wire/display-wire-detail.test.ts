import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { describe, expect, it } from "vitest";

import type { ExecutionPlace } from "../../contracts/p3-execution-split.types";
import type { TsunamiObservationSubject, TsunamiStation } from "../../contracts/p3-tsunami-unit.types";
import type { WireDetailRequest } from "../../contracts/p4-display-wire.types";
import { startDisplayServer } from "../../src/http-sse/http-sse";
import { linkedUnitCodecs, linkedUnitTable } from "../../src/runtime/composition-root";
import { detailOwner, receiveOwner, restoreOwner } from "../../src/runtime/owner-runtime";
import type { OwnerState } from "../../src/runtime/owner-runtime";
import { classifyHeadType, executionPlaces, placeOfHeadType, runtimeUnits } from "../../src/runtime/unit-coverage";
import manifest from "../../tools/corpus/manifest.json";
import type { RuntimeUnitId } from "../../contracts/p2-shared-runtime.types";
import { toBriefingView } from "../../src/units/briefing/briefing-unit";
import { toFloodView } from "../../src/units/flood/flood-unit";
import { toLandslideView } from "../../src/units/landslide/landslide-unit";
import { toLocalBulletinsView } from "../../src/units/local-bulletins/local-bulletins-unit";
import { toSeismicView } from "../../src/units/seismic/seismic-unit";
import { toTsunamiView } from "../../src/units/tsunami/tsunami-unit";
import { toTyphoonView } from "../../src/units/typhoon/typhoon-unit";
import { eewStep, eewXml, emptyEew, material, projected, wire } from "./display-wire-fixture";
import { decodeFixture, receive as receiveQuake } from "../seismic-unit/seismic-fixture";
import { clock, decodeFixture as decodeTsunami, receive as receiveTsunami } from "../tsunami-unit/tsunami-fixture";
import { emptyState as emptyBriefing, eventId, replaceTag, retime, send as sendBriefing, serial, tick } from "../briefing-unit/briefing-fixture";
import { vocabItem } from "../../src/view-projector/display-vocab";

const AT = "2099-01-01T09:00:00+09:00";
const empty = (place: ExecutionPlace): OwnerState => restoreOwner({ runId: "run", place, clock: { wallTimeMs: Date.parse(AT), monotonicMs: 1 },
  restored: Object.fromEntries(runtimeUnits.filter((unit) => executionPlaces[unit] === place).map((unit) => [unit, { kind: "empty" }])) }, linkedUnitTable, linkedUnitCodecs).state;
const ask = (state: OwnerState, request: WireDetailRequest) => detailOwner(state, request);
// HTTP の本文（streamId 64 字）の全体。
const bodyBytes = (response: object) => Buffer.byteLength(JSON.stringify({ streamId: "x".repeat(64), ...response }));

// 受入条件 P4-DW-AC08（詳細）。
describe("P4-DW-T06 acceptance: the detail parts", () => {
  it("keeps a page within 65,536 bytes with the wrapper and omits what does not fit as pageBudget", () => {
    const station = (index: number) => ({ code: String(10000 + index), name: "観".repeat(400), areaCode: "100", areaName: null, sensor: null,
      firstHeight: { arrivalTimeRaw: null, initial: null, condition: null }, maxHeight: { dateTimeRaw: null, condition: null, height: null } });
    const observation: TsunamiObservationSubject = { subject: "normal/tsunamiObservation:VTSE51/E1", eventId: "E1", operation: "normal", family: "VTSE51",
      source: { inputId: "input-1", origin: "replay", operation: "normal", family: "VTSE51", subject: "normal/tsunamiObservation:VTSE51/E1", reportDateTimeRaw: AT,
        controlDateTimeRaw: AT, serialRaw: "1", infoTypeRaw: "発表" }, effective: "active", stations: Array.from({ length: 300 }, (_, index) => station(index)),
      estimations: [], validUntil: Date.parse(AT) + 3_600_000, retainUntil: null };
    const base = empty("urgent"), unit = base.units["U-T"]!;
    const state: OwnerState = { ...base, units: { ...base.units, "U-T": { ...unit, contentRevision: 1, observations: [observation] } } };
    const index = ask(state, { unit: "U-T", part: "index", revision: "1", page: 0 });
    if (index.kind !== "ok" || index.part !== "index" || !("omitted" in index)) throw new Error("no index");
    const entry = index.entries[0];
    expect(entry).toMatchObject({ operation: "normal", part: "stations" });
    const page = ask(state, { unit: "U-T", part: "stations", id: entry.id, revision: entry.revision, page: 0 });
    if (page.kind !== "ok" || page.part !== "stations") throw new Error("no page");
    expect(bodyBytes(page)).toBeLessThanOrEqual(65_536);
    expect(page.omitted.length).toBeGreaterThan(0);
    expect([...page.items.map((item) => item.index), ...page.omitted.map((item) => item.index)].sort((a, b) => a - b)).toEqual(Array.from({ length: 100 }, (_, index) => index));
    expect(page.pageCount).toBe(3);
  });

  it("changes the revision when the returned object changes with the same source (the held EEW mark)", async () => {
    const first = eewStep(emptyEew(), eewXml({ eventId: "20990101000001", at: AT, areas: [["622", "4", "4"]] }));
    const held = eewStep(first.state, eewXml({ eventId: "20990101000001", at: AT, areas: [["622", "5-", "5-"]] }));
    const card = projected(await wire({ eew: first.state }, first.displayChanges, null)).snapshot.current.eew.wire.cards[0];
    const base = empty("urgent");
    const before = { ...base, units: { ...base.units, "U-E": first.state } }, after = { ...base, units: { ...base.units, "U-E": held.state } };
    // 要求は operation を持たない（id の sha256 に入る）。
    const request: WireDetailRequest = { unit: "U-E", part: "areas", id: card.ref.id, revision: card.ref.rev, page: 0 };
    expect(Object.keys(request)).not.toContain("operation");
    expect(ask(before, request)).toMatchObject({ kind: "ok", part: "areas", itemCount: 1 });
    const stale = ask(after, request);
    expect(stale).toMatchObject({ kind: "error", reason: "versionChanged" });
    expect(held.state.current[0].source).toBe(first.state.current[0].source);
    expect(stale.revision).not.toBe(card.ref.rev);
  });

  it("answers every page of every new part over the legal corpus without an omitted item, and the U-N・U-V entries open the delivered text", () => {
    const owners = new Map<ExecutionPlace, OwnerState>((["urgent", "seismic", "weatherCurrent", "deferred"] as const).map((place) => [place, empty(place)]));
    let count = 0;
    for (const fixture of manifest.fixtures) {
      const headType = fixture.transport.headType;
      if (headType == null || classifyHeadType(headType).status !== "ready") continue;
      const xml = readFileSync(fixture.path, "utf8");
      let decoded;
      try { decoded = material(xml, headType); } catch { continue; }
      const place = placeOfHeadType(headType), at = Date.parse(decoded.reportDateTimeRaw);
      const clock = { wallTimeMs: Number.isFinite(at) ? at + 1000 : Date.parse(AT), monotonicMs: ++count };
      owners.set(place, receiveOwner(owners.get(place)!, { runId: "run", inputId: decoded.inputId, result: { kind: "decoded", material: decoded } }, clock, linkedUnitTable).state);
    }
    let pages = 0, texts = 0;
    for (const unit of ["U-T", "U-Q", "U-N", "U-V", "U-M", "U-L", "U-R", "U-B", "U-Y"] as const) {
      const state = owners.get(executionPlaces[unit])!, revision = String(state.units[unit]?.contentRevision);
      for (let page = 0; ; page++) {
        const index = ask(state, { unit, part: "index", revision, page });
        if (index.kind !== "ok" || index.part !== "index" || !("omitted" in index)) throw new Error(`${unit} index`);
        expect([unit, index.omitted]).toEqual([unit, []]);
        for (const item of index.entries) {
          if (item.part === "item") {
            // U-N の情報と U-V の解説の本文は項目の ref から開く（P4-DV-AC05 (1)）。U-M の地震の解説の本文の口は P4-QUAKE-COMMENTARY-TEXT-001 で足した。
            const ref = item.item.ref;
            if (ref?.part !== "text") continue;
            if (unit !== "U-N" && unit !== "U-V" && unit !== "U-M") throw new Error("text ref");
            const text = detailOwner(state, { unit, part: "text", id: ref.id, revision: ref.rev });
            expect(text).toMatchObject({ kind: "ok", part: "text", id: ref.id });
            texts++;
            continue;
          }
          if (item.part === "comment") continue;
          const part = item.part;
          for (let at = 0; ; at++) {
            const request: WireDetailRequest = part === "event" ? { unit: "U-Q", part, id: item.id, revision: item.revision, page: at }
              : part === "stations" ? { unit: "U-T", part, id: item.id, revision: item.revision, page: at } : { unit: "U-T", part, id: item.id, revision: item.revision, page: at };
            const response = ask(state, request);
            if (response.kind !== "ok" || !("omitted" in response)) throw new Error(`${unit} ${part}`);
            expect([unit, part, response.omitted]).toEqual([unit, part, []]);
            pages++;
            if (at + 1 >= response.pageCount) break;
          }
        }
        if (page + 1 >= index.pageCount) break;
      }
    }
    expect(pages).toBeGreaterThan(0);
    expect(texts).toBeGreaterThan(0);
    // owner の写した view の形が unit の toView と同じ（rev は view の object の JSON の sha256、表 §2.1）。
    const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
    const revisions = (unit: "U-T" | "U-Q" | "U-M" | "U-L" | "U-R" | "U-B" | "U-Y") => {
      const state = owners.get(executionPlaces[unit])!, all: string[] = [];
      for (let page = 0; ; page++) {
        const index = ask(state, { unit, part: "index", revision: String(state.units[unit]?.contentRevision), page });
        if (index.kind !== "ok" || index.part !== "index" || !("omitted" in index)) throw new Error("index");
        all.push(...index.entries.flatMap((entry) => "part" in entry && entry.part === "comment" ? [] : [entry.revision]));
        if (page + 1 >= index.pageCount) return all;
      }
    };
    const units = (unit: RuntimeUnitId) => owners.get(executionPlaces[unit])!.units;
    const tsunami = toTsunamiView(units("U-T")["U-T"]!), quake = toSeismicView(units("U-Q")["U-Q"]!), local = toLocalBulletinsView(units("U-M")["U-M"]!);
    const landslide = toLandslideView(units("U-L")["U-L"]!), flood = toFloodView(units("U-R")["U-R"]!), briefing = toBriefingView(units("U-B")["U-B"]!);
    const typhoon = toTyphoonView(units("U-Y")["U-Y"]!);
    expect(revisions("U-T")).toEqual([...tsunami.forecasts, ...tsunami.observations].map(sha));
    expect(revisions("U-Q")).toEqual([...quake.earthquakes, ...quake.longPeriods].map(sha));
    expect(revisions("U-M")).toEqual([...local.tornado, ...local.heat, ...local.transient].map(sha));
    expect(revisions("U-L")).toEqual(landslide.currents.map(sha));
    expect(revisions("U-R")).toEqual(flood.currents.map(sha));
    expect(revisions("U-B")).toEqual(briefing.currents.map(sha));
    expect(revisions("U-Y")).toEqual([...typhoon.analysis, ...typhoon.probability].map(sha));
    expect(quake.earthquakes.length + tsunami.forecasts.length).toBeGreaterThan(0);
  });

  it("opens a long-period heading by its ref, and builds the same view as toSeismicView for marked, capacity-refused and cancelled events", async () => {
    const seismic = empty("seismic");
    const lpMaterial = decodeFixture("synthetic_phase4a_VXSE62_special");
    const lp = receiveQuake(seismic.units["U-Q"]!, lpMaterial, clock(Date.parse(lpMaterial.reportDateTimeRaw) + 1000));
    const quake = receiveQuake(lp.state, decodeFixture("32-35_01_03_240613_VXSE53"), clock(Date.parse("2009-10-01T13:51:00+09:00")));
    const event = quake.state.earthquakes[0];
    // 読めない印・容量の印・取り消した地震の一覧の印の付いた event（owner の写しと toView がずれると ref が毎回 409 になる）。
    const marked = { ...event, unavailable: [{ reason: "capacityExceeded" as const, source: event.contributions[0].source }],
      contributions: event.contributions.map((item) => ({ ...item, unreadable: { parts: [{ site: "intensity", reason: "requiredStructureInvalid" as const, raw: "<x/>" }], headline: null } })) };
    const cancelled = { ...event, eventId: "20091001134501", contributions: event.contributions.map((item) => ({ ...item, effective: "cancelled" as const })),
      cancelledSummary: { hypocenterName: "取消の震源", originTimeRaw: "2009-10-01T13:45:00+09:00" } };
    const state = { ...quake.state, earthquakes: [marked, cancelled] };
    const owner: OwnerState = { ...seismic, units: { ...seismic.units, "U-Q": state } };
    const index = ask(owner, { unit: "U-Q", part: "index", revision: String(state.contentRevision), page: 0 });
    if (index.kind !== "ok" || index.part !== "index" || !("omitted" in index)) throw new Error("index");
    const view = toSeismicView(state);
    const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
    expect(index.entries.map((entry) => entry.revision)).toEqual([...view.earthquakes, ...view.longPeriods].map(sha));
    expect(view.earthquakes.map((item) => [item.unavailable != null, item.cancelledSummary != null, item.unreadableView != null])).toEqual([[true, false, true], [false, true, false]]);
    // 長周期の見出しの ref（wire が作る形）で event の part を開ける。
    const heading = projected(await wire({ quake: lp.state }, lp.displayChanges, null)).snapshot.current.earthquake.wire.longPeriods[0];
    const opened = ask({ ...seismic, units: { ...seismic.units, "U-Q": lp.state } }, { unit: "U-Q", part: "event", id: heading.ref.id, revision: heading.ref.rev, page: 0 });
    expect(opened).toMatchObject({ kind: "ok", part: "event", id: heading.ref.id, omittedFields: [] });
  });

  // acceptance: P4-NQ-T07 (h)（P4-NQ-AC05 (3)）。詳しい報の 28 秒後に送信された、発表の時刻も新しい震度速報（最大 3）を採っても、行の版で詳細が開く。
  it("P4-NQ-T07 (h) opens the detail of a quake by the row's revision after a later VXSE51", () => {
    const seismic = empty("seismic"), at = clock(Date.parse("2026-07-28T16:33:00+09:00"));
    const detail = receiveQuake(seismic.units["U-Q"]!, decodeFixture("telegram-foundation/phase7_5_VXSE53_20260728162718_99e82c812e72"), at);
    const state = receiveQuake(detail.state, decodeFixture("telegram-foundation/phase7_5_VXSE51_20260728162718_fd74a5616fbb",
      (xml) => xml.replace("<DateTime>2026-07-28T07:28:48Z<", "<DateTime>2026-07-28T07:32:16Z<").replaceAll("2026-07-28T16:28:00+09:00", "2026-07-28T16:33:00+09:00").replace("<MaxInt>7<", "<MaxInt>3<")), at).state;
    const owner: OwnerState = { ...seismic, units: { ...seismic.units, "U-Q": state } };
    const index = ask(owner, { unit: "U-Q", part: "index", revision: String(state.contentRevision), page: 0 });
    if (index.kind !== "ok" || index.part !== "index" || !("omitted" in index)) throw new Error("index");
    const revision = createHash("sha256").update(JSON.stringify(toSeismicView(state).earthquakes[0]), "utf8").digest("hex");
    expect(ask(owner, { unit: "U-Q", part: "event", id: index.entries[0].id, revision, page: 0 })).toMatchObject({ kind: "ok", part: "event" });
  });

  // acceptance: P4-TSW-T04（P4-TSW-AC04 (3)）。津波情報から到達の字を受けた後も、送った予報の値の ref で区域の詳細が開き、同じ字を返す。
  it("P4-TSW-T04 opens the areas of a forecast whose arrivals came from VTSE51, by the ref that was sent", async () => {
    const urgent = empty("urgent");
    const first = receiveTsunami(urgent.units["U-T"]!, decodeTsunami("32-39_11_09_250206_VTSE41", "VTSE41"), clock(Date.parse("2011-03-11T15:00:01+09:00")));
    const second = receiveTsunami(first.state, decodeTsunami("32-39_11_10_250206_VTSE51", "VTSE51"), clock(Date.parse("2011-03-11T15:01:56+09:00")));
    const { state } = projected(await wire({ tsunami: first.state }, first.displayChanges, null));
    const { ref } = projected(await wire({ tsunami: second.state }, second.displayChanges, state)).snapshot.current.tsunami.wire.forecasts[0];
    const opened = ask({ ...urgent, units: { ...urgent.units, "U-T": second.state } }, { unit: "U-T", part: "areas", id: ref.id, revision: ref.rev, page: 0 });
    if (opened.kind !== "ok" || opened.part !== "areas" || !("items" in opened)) throw new Error(JSON.stringify(opened));
    expect(opened.items.map((item) => item.item)).toContainEqual(expect.objectContaining({ code: "201", name: "青森県太平洋沿岸", firstHeight: { arrivalTimeRaw: null, condition: "第１波の到達を確認" } }));
  });

  // contractBoundary: P4-TSO-T04（P4-TSO-AC04 (5)）。見出しの ref で観測点の表が開き、続報の後は新しい ref だけで開く。
  it("P4-TSO-T04 opens the stations by the ref of the observation heading, and only by the new one after a later report", async () => {
    const urgent = empty("urgent"), at = clock(Date.parse("2011-03-11T15:01:56+09:00"));
    const first = receiveTsunami(urgent.units["U-T"]!, decodeTsunami("32-39_11_10_250206_VTSE51", "VTSE51"), at);
    const later = receiveTsunami(first.state, decodeTsunami("32-39_11_10_250206_VTSE51", "VTSE51", (xml) => xml.replace("06:01:55Z", "06:02:55Z").replace('description="３．２ｍ">3.2', 'description="４．１ｍ">4.1')), at);
    const { state, snapshot } = projected(await wire({ tsunami: first.state }, first.displayChanges, null));
    const [before] = snapshot.current.tsunami.wire.observations, [after] = projected(await wire({ tsunami: later.state }, later.displayChanges, state)).snapshot.current.tsunami.wire.observations;
    const open = (unit: typeof first.state, { ref }: typeof before) => ask({ ...urgent, units: { ...urgent.units, "U-T": unit } }, { unit: "U-T", part: "stations", id: ref.id, revision: ref.rev, page: 0 });
    for (const [unit, head, height] of [[first.state, before, "３．２ｍ"], [later.state, after, "４．１ｍ"]] as const) {
      const opened = open(unit, head);
      if (opened.kind !== "ok" || opened.part !== "stations" || !("items" in opened)) throw new Error(JSON.stringify(opened));
      expect([opened.items.length, head.top?.h.desc]).toEqual([5, height]);
      expect(opened.items.map((item) => item.item)).toContainEqual(expect.objectContaining({ name: "釜石", maxHeight: expect.objectContaining({ height: expect.objectContaining({ description: height }) }) }));
    }
    expect(open(later.state, before)).toMatchObject({ kind: "error", reason: "versionChanged" });
  });

  // contractBoundary: P4-BF-T04（P4-BF-AC04 (1)(2)）。発生に隠れた予測の区域は、一覧にも詳細にも画面へ送る値にも無い。
  it("P4-BF-T04 lists and opens a partly hidden forecast in its shown form, and omits a fully hidden one", () => {
    const TOYAMA_Y = "normal/VPBS50/YJPNA202608270448";
    const steps = ["HJPNA202608270258", "HJPNB202608270308", "YJPNA202608270448", "YJPNB202608270448"].reduce<ReturnType<typeof sendBriefing>[]>((all, name) =>
      [...all, sendBriefing(all.at(-1)?.state ?? emptyBriefing(), `VPBS50_${name}`)], []);
    const state = steps[3].state, deferred = empty("deferred"), owner: OwnerState = { ...deferred, units: { ...deferred.units, "U-B": state } };
    const index = ask(owner, { unit: "U-B", part: "index", revision: String(state.contentRevision), page: 0 });
    if (index.kind !== "ok" || index.part !== "index" || !("omitted" in index)) throw new Error("index");
    const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
    const view = toBriefingView(state).currents;
    expect(view.map((item) => item.subject)).toEqual(["HJPNA202608270258", "HJPNB202608270308", "YJPNA202608270448"].map((id) => `normal/VPBS50/${id}`));
    const items = view.map((value) => vocabItem({ k: "briefing.current", value }, { id: sha(["U-B", value.operation, value.subject]), rev: sha(value) }, true));
    expect(index.entries.map((entry) => entry.part === "item" ? [entry.id, entry.revision, entry.item] : entry.part)).toEqual(items.map((item, at) => [sha(["U-B", "normal", view[at].subject]), sha(view[at]), item]));
    for (const [at, entry] of index.entries.entries())
      expect(ask(owner, { unit: "U-B", part: "item", id: entry.id, revision: entry.revision })).toMatchObject({ kind: "ok", part: "item", revision: sha(view[at]), item: items[at] });
    // 画面へ送る差分の値も同じ object。
    const sent = steps[2].displayChanges[0]?.after;
    expect(sent?.unit === "U-B" && sha(sent.current)).toBe(index.entries[2].revision);
    expect(steps[3].displayChanges).toEqual([]);
    const toyama = view[2];
    expect(toyama.effective === "active" && [toyama.items.flatMap((item) => item.areas.map((area) => area.name)), toyama.observations.map((item) => item.areaName)])
      .toEqual([["東部"], ["東部", "西部"]]);
    const cancelled = sendBriefing(state, "VPBS50_YJPNB202608270448", (xml) => serial("2")(retime("2026-08-27T04:55:00+09:00")(replaceTag("InfoType", "取消")(xml))));
    expect([cancelled.decisions[0].decision, cancelled.intents, cancelled.displayChanges]).toEqual(["changed", [], []]);

    // 富山の発生の期限の後は、隠れていた西部の入った値が、画面へ送る差分と一覧・詳細で同じ revision になる。
    const last = (step: ReturnType<typeof sendBriefing>) => { const after = step.displayChanges.find((item) => item.subject === TOYAMA_Y)?.after; return after?.unit === "U-B" && after.current?.effective === "active" ? after.current : null; };
    const listed = (unit: typeof state) => {
      const at: OwnerState = { ...deferred, units: { ...deferred.units, "U-B": unit } }, page = ask(at, { unit: "U-B", part: "index", revision: String(unit.contentRevision), page: 0 });
      if (page.kind !== "ok" || page.part !== "index" || !("omitted" in page)) throw new Error("index");
      const entry = page.entries.find((item) => item.id === sha(["U-B", "normal", TOYAMA_Y]))!;
      return [entry.revision, ask(at, { unit: "U-B", part: "item", id: entry.id, revision: entry.revision }).kind];
    };
    const back = tick(state, Date.parse("2026-08-27T04:58:00+09:00")), whole = last(back);
    expect([whole?.items.flatMap((item) => item.areas.map((area) => area.name)), listed(back.state)]).toEqual([["東部", "西部"], [sha(whole), "ok"]]);
    // 未確認の印の付いた予測の隠れた西部を、後から発表された別の発生が覆うと、西部は後で出さない区域として記録から外れる。見える東部は同じなので
    // 差分は無く、画面が持つ revision のまま詳細が開く。
    const marked = sendBriefing(steps[2].state, "VPBS50_YJPNA202608270448", (xml) => xml.replace(/(<Headline>\s*<Text>)/, "$1別の"));
    const covered = sendBriefing(marked.state, "VPBS50_HJPNA202608270258", (xml) => eventId("HJPNA202608270450")(retime("2026-08-27T04:50:00+09:00")(xml)));
    expect([last(marked)?.unconfirmed == null, last(covered), listed(covered.state)]).toEqual([false, null, [sha(last(marked)), "ok"]]);
  });

  it("keeps the event heading inside the page budget, naming the fields it leaves out", () => {
    const seismic = empty("seismic");
    const quake = receiveQuake(seismic.units["U-Q"]!, decodeFixture("32-35_01_03_240613_VXSE53"), clock(Date.parse("2009-10-01T13:51:00+09:00")));
    const event = quake.state.earthquakes[0];
    // 4 byte の字 16,384 個の震源名（65,536 byte）。
    const huge = { ...event, contributions: event.contributions.map((item) => item.hypocenter == null ? item : { ...item, hypocenter: { ...item.hypocenter, name: "\u{20BB7}".repeat(16_384) } }) };
    const state = { ...quake.state, earthquakes: [huge] };
    const owner: OwnerState = { ...seismic, units: { ...seismic.units, "U-Q": state } };
    const index = ask(owner, { unit: "U-Q", part: "index", revision: String(state.contentRevision), page: 0 });
    if (index.kind !== "ok" || index.part !== "index" || !("omitted" in index)) throw new Error("index");
    const entry = index.entries[0];
    const page = ask(owner, { unit: "U-Q", part: "event", id: entry.id, revision: entry.revision, page: 0 });
    if (page.kind !== "ok" || page.part !== "event") throw new Error("event");
    expect(page.omittedFields).toEqual(["hypocenter"]);
    expect(page.event.hypocenter).toBeNull();
    expect(bodyBytes(page)).toBeLessThanOrEqual(65_536);
  });

  it("returns a card's raw text by its inputId and receivedAt, and the HTTP path reads the request field by field", async () => {
    const base = empty("urgent");
    const card = { kind: "unreadable" as const, inputId: "input-9", headType: "VXSE43", operation: "normal" as const, receivedAt: 123, reason: "xmlInvalid" as const,
      title: null, headline: null, reportDateTimeRaw: null, raw: "<Report/>", rawCut: false, count: 1 };
    const state: OwnerState = { ...base, unreadable: { "U-E": [card] } };
    expect(ask(state, { unit: "U-E", part: "raw", id: "input-9", revision: "123" })).toEqual({ kind: "ok", part: "raw", id: "input-9", revision: "123", raw: "<Report/>", rawCut: false, rawDropped: false });
    expect(ask(state, { unit: "U-E", part: "raw", id: "input-9", revision: "124" })).toEqual({ kind: "error", reason: "versionChanged", revision: "123" });
    const seen: unknown[] = [];
    const server = await startDisplayServer({ host: "127.0.0.1", port: 0, worker: { state: "healthy", lastProgressAtMonotonicMs: null, lastResponseAtMonotonicMs: null },
      detail: (input) => { seen.push(input); return { response: Promise.resolve({ kind: "error", reason: "unavailable", revision: null }), done: () => {} }; } });
    const get = (path: string) => new Promise<number>((resolve, reject) => {
      const sent = httpRequest({ host: "127.0.0.1", port: server.port, path, agent: false }, (response) => { response.resume(); resolve(response.statusCode ?? 0); });
      sent.on("error", reject);
      sent.end();
    });
    try {
      expect(await get("/api/display/wire/detail?streamId=s&unit=U-Q&part=index&revision=3&page=0")).toBe(503);
      expect(seen).toEqual([{ streamId: "s", detail: { unit: "U-Q", part: "index", revision: "3", page: 0 } }]);
      expect(await get("/api/display/wire/detail?streamId=s&unit=U-E&part=index&revision=3&page=0")).toBe(400);
      expect(await get("/api/display/wire/detail?streamId=s&unit=U-T&part=areas&id=zz&revision=3&page=0")).toBe(400);
    } finally {
      await server.close();
    }
  });
});

// 実不具合: 256 地点のページでは、1 通が約 166 地点を越えると、入らない地点がどのページでも読めなかった（P0 spec §8.8 の「通常の電文で省略が出ない」）。
it("P4-DW-AC08 reads every station of a nationwide tsunami observation (191 coastal or 268 offshore) without an omission", () => {
  for (const [count, family, name, sensor] of [[191, "VTSE51", "石巻市鮎川新町漁港", "水圧計"], [268, "VTSE52", "静岡御前崎沖３５ｋｍＡ", "ＧＰＳ波浪計"]] as const) {
    const stations = Array.from({ length: count }, (_, index): TsunamiStation => ({ code: String(10000 + index), name, areaCode: family === "VTSE51" ? "100" : null, areaName: family === "VTSE51" ? "北海道太平洋沿岸東部" : null, sensor,
      firstHeight: { arrivalTimeRaw: AT, initial: "押し", condition: "第１波識別不能" }, maxHeight: { dateTimeRaw: AT, condition: "重要", height: { value: { kind: "number", value: 8.5, raw: "8.5" }, description: "８．５ｍ以上", condition: "上昇中" } } }));
    const observation = { subject: `normal/tsunamiObservation:${family}/E1`, eventId: "E1", operation: "normal", family,
      source: { inputId: "input-1", origin: "replay", operation: "normal", family, subject: `normal/tsunamiObservation:${family}/E1`, reportDateTimeRaw: AT,
        controlDateTimeRaw: AT, serialRaw: "1", infoTypeRaw: "発表" }, effective: "active", stations, estimations: [], validUntil: Date.parse(AT) + 3_600_000, retainUntil: null } as const;
    const base = empty("urgent"), unit = base.units["U-T"]!;
    const state: OwnerState = { ...base, units: { ...base.units, "U-T": { ...unit, contentRevision: 1, observations: [observation] } } };
    const index = ask(state, { unit: "U-T", part: "index", revision: "1", page: 0 });
    if (index.kind !== "ok" || index.part !== "index" || !("omitted" in index)) throw new Error("no index");
    const { id, revision } = index.entries[0], codes: string[] = [];
    for (let page = 0, pageCount = 1; page < pageCount; page++) {
      const reply = ask(state, { unit: "U-T", part: "stations", id, revision, page });
      if (reply.kind !== "ok" || reply.part !== "stations") throw new Error("no page");
      expect(reply.omitted).toEqual([]);
      codes.push(...reply.items.map(({ item }) => item.code)); pageCount = reply.pageCount;
    }
    expect(codes).toEqual(stations.map(({ code }) => code));
  }
});
