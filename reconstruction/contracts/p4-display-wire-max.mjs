// P4-DISPLAY-WIRE-001（B0）の型の上限の表（p4-display-wire-tables.md §1）から最大の形の object を組み、
// JSON.stringify の UTF-8 byte で保護 3 分野の合計を数える。B0 の受入の「型の最大値の試験」の下書き。
// 実行: node reconstruction/contracts/p4-display-wire-max.mjs
// 鍵の名前は数えるための仮の名で、B0 の型で決め直したらここも直す（鍵 1 字の差が行の数だけ効く）。

const bytes = (value) => Buffer.byteLength(JSON.stringify(value), "utf8");
// 同じ欄に入りうる値のうち、直列化が最も長いものを選ぶ（null・false・負の番号を取りこぼさない、ヘルツ r2 #3）。
const widest = (...candidates) => candidates.reduce((a, b) => (bytes(b) > bytes(a) ? b : a));
// escape 後 n byte の字（引用符を除く）。1 byte 字で埋めると escape 後の byte と字数が同じになる。
const text = (n) => "x".repeat(n);
const MS = Number.MAX_SAFE_INTEGER;

// §1.3 の上限（escape 後の byte）
const LIMIT = {
  eventId: 40, time: 40, hypocenter: 192, coordinate: 64, valueRaw: 32, description: 96, place: 192,
  firstWave: 48, unkeyedName: 192, tsunamiEval: 384, cardTitle: 1536, cardHeadline: 1536,
  cardTitleShort: 96, cardHeadlineShort: 384, comment: 2048, cancelText: 192, condition: 36, removalTitle: 192, removalPart: 96, rawText: 40,
  // unit が持つ 4,096 字（tsunami.ts:197）を、1 字が \u00XX の 6 byte に escape される最悪で数えた値。
  commentFull: 4096 * 6,
};
const OPERATION = widest("normal", "training", "test");
const LEVEL = widest(null, -2, -1, 0, 9, 10); // 段の番号（§1.2）。欠けは null
const MINI_LEVEL = widest(null, -2, -1, 19); // カードの最小の欄（以上は ＋10）
const COMP_LEVEL = widest(-1, 9); // 合成（既知の最大の段、不明だけは −1）
const ARRIVAL = widest(null, -2, 0, 1, 9); // 区域の Kind/Code の下 1 桁
const CONDITION = { text: text(LIMIT.condition), cut: false }; // 区域の Condition の字（P4-EEW2-AC01）。cut は直列化の長い false で数える
const TSUNAMI_CLASS = widest("majorWarning", "warning", "advisory", "forecast", "released", "none", "unknown");
const MARKS = ["unconfirmed", "restored", "expiryPending", "capacityExceeded"];
const BOOL = widest(true, false);
const cut = (n) => ({ text: text(n), cut: BOOL });
const nullable = (value) => widest(null, value);
// 詳細の要求に要る参照（§2.1）: id＝sha256([unit, operation, subject]) の hex、rev＝その part が返す view の object の JSON の sha256 の hex
const REF = { id: text(64), rev: text(64) };

const array = (n, item) => Array.from({ length: n }, () => item);

// ---- EEW ----
const eewHeader = {
  eventId: text(LIMIT.eventId), operation: OPERATION, letter: "A", warning: BOOL, serial: MS, final: BOOL,
  reportTime: nullable(text(LIMIT.time)), max: { f: LEVEL, t: LEVEL },
  hypo: nullable(cut(LIMIT.hypocenter)),
  mag: nullable({ v: text(LIMIT.valueRaw), desc: text(LIMIT.description), cut: BOOL }),
  depth: nullable({ v: text(LIMIT.valueRaw), desc: text(LIMIT.description), cut: BOOL }),
  epi: nullable(cut(LIMIT.coordinate)), assumed: BOOL, detectOnly: BOOL, place: nullable(cut(LIMIT.place)),
  lg: { f: LEVEL, t: LEVEL }, unread: BOOL, marks: MARKS, unknownAreas: MS, dupAreas: MS, ref: REF, cancel: nullable({ at: text(LIMIT.time), text: cut(LIMIT.cancelText), form: "small" }), slot: { column: "right", row: 0 },
};
const eewRow = { c: "622", f: LEVEL, t: LEVEL, cd: nullable(CONDITION), ks: ARRIVAL, at: nullable(text(LIMIT.time)), lg: { f: LEVEL, t: LEVEL } };
const eewMini = ["622", MINI_LEVEL];
const subareaComposite = array(188, ["622", COMP_LEVEL]);
const municipalityComposite = array(1894, ["2230600", COMP_LEVEL]);

function eew(paintOperations) {
  const one = { cards: [{ ...eewHeader, rows: array(188, eewRow) }], composites: [subareaComposite], omitted: MS };
  const two = { cards: array(2, { ...eewHeader, mini: array(188, eewMini), top: array(23, eewRow), home: eewRow }),
    composites: array(Math.min(2, paintOperations), subareaComposite), omitted: MS };
  const six = { cards: array(6, { ...eewHeader, mini: array(188, eewMini), home: eewRow }),
    composites: array(paintOperations, subareaComposite), omitted: MS };
  return Math.max(bytes(one), bytes(two), bytes(six));
}

// ---- 津波 ----
// 高さは地震の M・深さと同じ形（P4-TSW-AC03）。
const tsunamiHeight = { v: text(LIMIT.valueRaw), desc: text(LIMIT.description), cut: BOOL };
function tsunami(events, paintOperations, commentLimit) {
  const header = {
    eventId: text(LIMIT.eventId), operation: OPERATION, serial: MS, reportTime: nullable(text(LIMIT.time)),
    comment: nullable(cut(commentLimit)), unread: BOOL, marks: MARKS, omittedUnkeyed: MS, unknownAreas: MS, dupAreas: MS, ref: REF,
  };
  const row = { c: "100", k: TSUNAMI_CLASS, first: { raw: nullable(text(LIMIT.time)), cond: nullable(cut(LIMIT.firstWave)) },
    h: nullable(tsunamiHeight) };
  const unkeyed = { name: cut(LIMIT.unkeyedName), k: TSUNAMI_CLASS };
  const forecast = { ...header, rows: array(66, row), unkeyed: array(8, unkeyed) };
  // 観測の見出し（P4-TSO-RES-01）。推定の行は沖合の報だけが持つので、海岸 3 件は空で数える。
  const observation = { eventId: text(LIMIT.eventId), operation: OPERATION, family: widest("VTSE51", "VTSE52"), reportTime: nullable(text(LIMIT.time)), stations: MS,
    top: nullable({ name: cut(LIMIT.unkeyedName), h: tsunamiHeight, hCond: nullable(cut(LIMIT.firstWave)), cond: nullable(cut(LIMIT.firstWave)), at: nullable(text(LIMIT.time)) }),
    unread: BOOL, marks: MARKS, unknownAreas: MS, ref: REF };
  const estimation = { c: "100", first: { raw: nullable(text(LIMIT.time)), cond: nullable(cut(LIMIT.firstWave)) }, h: nullable(tsunamiHeight),
    hCond: nullable(cut(LIMIT.firstWave)), cond: nullable(cut(LIMIT.firstWave)) };
  const closed = { eventId: text(LIMIT.eventId), family: widest("VTSE51", "VTSE52"), closedAt: MS }; // 閉じた印は開ける part が無いので ref を持たない（統合担当の決め 2026-11-21）
  return bytes({
    forecasts: array(events, forecast), omittedEvents: MS,
    observations: [...array(3, { ...observation, estimations: [] }), ...array(3, { ...observation, estimations: array(66, estimation) })], omittedObservations: MS,
    composites: array(paintOperations, { forecast: array(66, ["100", TSUNAMI_CLASS]), observed: array(66, ["100", tsunamiHeight]) }),
    // 閉じた観測の印は塗りと別で、3 区分とも残す（ヘルツ r2 #4）。
    closed: array(3, { items: array(4, closed), omitted: MS }),
  });
}

// ---- 地震 ----
function earthquake(paintOperations, municipality) {
  const row = {
    eventId: text(LIMIT.eventId), operation: OPERATION, origin: nullable(text(LIMIT.time)), reportTime: nullable(text(LIMIT.time)),
    hypo: nullable(cut(LIMIT.hypocenter)), mag: nullable({ v: text(LIMIT.valueRaw), desc: text(LIMIT.description), cut: BOOL }),
    depth: nullable({ v: text(LIMIT.valueRaw), desc: text(LIMIT.description), cut: BOOL }), maxInt: LEVEL, cancelled: BOOL,
    tsunami: nullable(cut(LIMIT.tsunamiEval)), tsunamiCodes: array(4, "9999"), omittedTsunamiCodes: MS, depthBound: widest(null, "lower", "upper"), strongest: array(8, "99999999"), omittedStrongest: MS, marks: MARKS, overseas: BOOL, maxLg: LEVEL,
    // 既知でない区域の件数（EEW・津波と同じ置き方、表 §1.1）。市町村の重なりは受けて重い方だけを塗るので、dupAreas は持たない（P4-QR-AC01）。
    unknownAreas: MS,
    // 最も強い地域のコードは decode が通す 8 桁で数える（統合担当の決め 2026-11-21）。日次行の ref は id だけが必ずあり、rev は同じ snapshot に event があるときだけ（表 §5.6）。
    ref: { id: text(64), rev: nullable(text(64)) },
  };
  const longPeriod = { eventId: text(LIMIT.eventId), operation: OPERATION, reportTime: nullable(text(LIMIT.time)), maxLg: LEVEL, marks: MARKS, unknownAreas: MS, ref: REF };
  return bytes({
    rows: array(55, row), heldRows: MS, // P4-UQR3-D-WIRE-ROWS=A: 3 区分を混ぜた表示の順の先頭 55 行と、持っている行の数
    daily: array(3, { operation: OPERATION, count: MS, droppedOld: MS }),
    // 合成は行に出ない地震（前の日・6 件目から）も含むので、合成ごとに既知でない区域の件数を持つ。
    composites: array(paintOperations, { areas: municipality ? municipalityComposite : subareaComposite, unknownAreas: MS }),
    longPeriods: array(2, longPeriod), omittedLongPeriods: MS,
    longPeriodComposites: array(paintOperations, { areas: array(188, ["622", COMP_LEVEL]), unknownAreas: MS }),
  });
}

// ---- 3 分野共通 ----
// summary wrapper の最大 3,882（p2-snapshot-sse.json:73）。full の wrapper はこれより小さいので上界に使う。
const WRAPPER = 3882;
// 気象の要約だけに在る nationalReportMs の最大（P4-NTM-RES-01）。
const NATIONAL_REPORT = 102;
// 気象と土砂災害の要約だけに在る home の最大（P4-HAC-RES-02）。名前と時刻は display-vocab.ts の WIRE_LIMITS。番号は 2 桁なので、気象は 100 種で数える。
const homeKinds = (n) => bytes({ home: { time: text(LIMIT.time), kinds: array(n, ["49", text(1536)]) } }) - 1;
const HOME = { weather: homeKinds(100), landslide: homeKinds(1) };
// 読めない報のカード 8 枚（checkpoint.ts:688〜:690）。1 枚の題と見出し以外の欄は r3 §3 の 459 byte。
const CARD_OTHER = 3531 - 2 * 1536;
// 短く切るカードは題と見出しを {text, cut} にする（表 §1.3、契約 AC03）。字の欄を object にした分の増え（1 欄 21 byte）。
const CUT_OVERHEAD = bytes(cut(0)) - bytes(text(0));
const cards = (title, headline, cutMarks) => 8 * (CARD_OTHER + title + headline + (cutMarks ? 2 * CUT_OVERHEAD : 0)) + 28;

function total({ paint, events, municipality, shortCards, fullComment }) {
  const paintOperations = paint === "operation" ? 3 : 1;
  const parts = {
    eew: eew(paintOperations),
    tsunami: tsunami(events, paintOperations, fullComment ? LIMIT.commentFull : LIMIT.comment),
    earthquake: earthquake(paintOperations, municipality),
    wrapperAndCards: 3 * WRAPPER + 3 * (shortCards ? cards(LIMIT.cardTitleShort, LIMIT.cardHeadlineShort, true) : cards(LIMIT.cardTitle, LIMIT.cardHeadline, false)),
  };
  const sum = Object.values(parts).reduce((a, b) => a + b, 0);
  return { ...parts, sum };
}

const base = { paint: "normal", events: 3, municipality: true, shortCards: false, fullComment: false };
const groups = {
  "A": base,
  "A短": { ...base, shortCards: true },
  "A-B": { ...base, municipality: false },
  "A-C": { ...base, events: 2 },
  "R": { ...base, paint: "operation" },
  "R短": { ...base, paint: "operation", shortCards: true },
  "R-B": { ...base, paint: "operation", municipality: false },
  "R-C": { ...base, paint: "operation", events: 2 },
  // 作者の分岐の選んだ組（§6）
  "付加文全部": { ...base, fullComment: true },
  "付加文全部＋短": { ...base, fullComment: true, shortCards: true },
  "区分ごと＋短＋付加文全部": { ...base, paint: "operation", shortCards: true, fullComment: true },
  "区分ごと＋短＋付加文全部＋津波2": { ...base, paint: "operation", shortCards: true, fullComment: true, events: 2 },
  "区分ごと＋短＋細分区域": { ...base, paint: "operation", shortCards: true, municipality: false },
};
const rows = Object.entries(groups).map(([name, group]) => ({ name, ...total(group) }));

// ---- U-Q の当日の行に足す欄の増え（表 §4、契約 AC16）----
// 復元の境界（seismic-unit.ts の boundedValue と recent）は字の長さだけを確かめるので、保存の byte は 1 字が JSON の escape で
// \u00XX の 6 byte になる最悪で数える（1 字 3 byte では足りない）。strongest の区域コードは decode が 1〜8 桁の数字かを確かめる前提。
const esc = (n) => "\u0001".repeat(n);
const mv = widest({ kind: "text", value: esc(32), raw: esc(32) }, { kind: "range", bound: "upper", value: -1.2345678901234567e-300, raw: esc(32) },
  { kind: "missing" });
const rowAdded = { depth: mv, magnitudeDescription: nullable(esc(32)), tsunamiComment: nullable(esc(128)), strongest: array(8, "99999999"), omittedStrongest: MS, tsunamiCodes: array(4, "9999"), omittedTsunamiCodes: MS, overseas: BOOL }; const baseRow = { eventId: "E".repeat(40), originTimeRaw: nullable(esc(40)), reportDateTimeRaw: nullable(esc(40)), hypocenterName: nullable(esc(64)), magnitude: mv, maxInt: widest(mv, { kind: "fromTo", from: mv, to: mv }), cancelled: BOOL };
// 行の object に足す鍵の分（外の括弧 2 を除き、前の鍵との区切り 1 を足す）。区分の上限の和 274 行（通常 256・訓練と試験 9、P4-UQR3-D-LIMIT）。元の欄（baseRow）も 1 字 6 byte で数え、283_209 の中の P3-C7 の 15 行（1 行 1,206）を引く（P4-UQR-AC04 (2)）。
const recentRow = bytes(rowAdded) - 2 + 1;
const seismicRecent = { perRow: recentRow, baseRow: bytes(baseRow) + 1, rows: 274, reservedRows: 15, reservedRow: 1206, growth: 274 * (recentRow + bytes(baseRow) + 1) - 15 * 1206 };

// ---- 共通部（P4-TSW-AC02 (2)）----
// 12 分野の中身とお知らせの中身を除いた snapshot の全部。欄の名と形は型 DisplayWireSnapshot と同じで、display-wire.test.ts の P4-DW-T01 が型から組んだ数と照らす。
// 数える条件は P3-REC-RES-06 の検算と同じ: 12 unit の保存がどれも failed で reason の 256 byte が全部 6 倍の escape、復元がどれも unavailable、streamId は ASCII 256 byte、日時は 27 字。
const UNITS = ["U-E", "U-W", "U-F", "U-T", "U-Q", "U-N", "U-V", "U-L", "U-R", "U-B", "U-M", "U-Y"];
const perUnit = (value) => Object.fromEntries(UNITS.map((unit) => [unit, value]));
// 単調時計の値は小数を持ちうるので、正の数の最も長い直列化で数える。
const MONOTONIC = 1.2345678901234567e-300;
const persistence = { currentGeneration: MS, savedGeneration: MS, savedCapturedAt: MS, savedAckAt: MS, dirtySince: MONOTONIC, kind: "failed",
  stage: widest("encode", "write", "fileSync", "close", "rename", "directorySync", "verify"), reason: esc(256) };
const restoration = { kind: "unavailable", reason: widest("noValidSlot", "unknownSchema", "conflictingGeneration") };
const progress = { unit: "U-E", state: "unsatisfied", reason: widest("fetchFailed", "baseMissing", "clockEvidenceMissing", "generationConflict", "recoveryLimit", "authRejected",
  "ownerStopped", "notAdopted") };
const CHANNEL = widest("checking", "available", "unavailable", "isolated", "failing");
// 取り直しのまとめは作るときに 16,384 byte に収める（P3-REC-RES-06）ので、その上限で数える（引用符の 2 byte を含む）。
const digest = text(16384 - 2);
// 消えた理由の一覧は 12 分野 × 新しい 4 件と分野ごとの落とした件数（P4-RL-D-WIRE-CAP=B）。1 件は一覧に載る最長の語と、分野ごとの一番長い名前（P4-RN-RES-01）で数える。
// H39 の欄は 12 unit の 5 区分・欠け・rev と U-E の区間（P4-RL-D-H39-SHAPE=B）。
const REMOVAL_REASON = widest("cancelled", "ended", "expired", "retentionEnded", "evicted", "replaced", "mixed", "unknown");
const removalItem = { unit: "U-E", operation: OPERATION, at: MS, ref: { id: text(64) }, reason: REMOVAL_REASON, updatedAt: MS };
// 名前の無い分野（U-E・U-F・U-Q）は null。火山は題・区分のある形・降灰（区分が無く、電文の種類を持つ）の長い方。府県の番号は、数字だけと確かめた区域コード（parseScopeToken）の先頭 2 字（cellsOf）。
const removalTitle = { k: "title", text: cut(LIMIT.removalTitle) }, removalPart = nullable(cut(LIMIT.removalPart));
const removalNames = { ...perUnit(removalTitle), "U-E": null, "U-F": null, "U-Q": null, "U-W": { k: "prefecture", code: "18" }, "U-T": { k: "tsunami", cls: TSUNAMI_CLASS },
  "U-V": widest(removalTitle, { k: "volcano", volcano: removalPart, text: removalPart, family: null }, { k: "volcano", volcano: removalPart, text: null, family: nullable(text(LIMIT.rawText)) }),
  "U-Y": { k: "typhoon", number: nullable(text(LIMIT.rawText)), name: removalPart, kana: removalPart, text: removalPart } };
const lossRow = { dropped: MS, evicted: MS, missed: MS, outcomeUnknown: MS, unreadable: MS, hole: widest(true, false, null), rev: text(64) };
const removals = Object.fromEntries(UNITS.map((unit) => [unit, { items: array(4, { ...removalItem, name: removalNames[unit] }), omitted: MS }]));
const losses = { ...perUnit(lossRow), "U-E": { ...lossRow, eewWindow: { count: MS, from: MS, to: MS } } };
// host の欄（P4-SN-RES-01）。faults は場所ごとに 1 つで 4 件まで。1 件は一番長い語で数える。home は津波予報区が 2 つの形（P4-RGN-RES-01）。scale は 3 桁の 100（P4-DSC-RES-01）。clock は P4-ECM-RES-01。古い経路には載らない。
const host = { failure: widest("network", "dmdata", "authRejected", "capacity", "startUncertain", "noContract", null), lostFrameAt: MS,
  faults: array(4, { place: widest("urgent", "seismic", "weatherCurrent", "deferred"), kind: widest("stopped", "unresponsive") }), home: widest("notFound", { pref: "09", city: "0920600", weather: nullable("0920601"), eew: "310", tsunami: array(2, "102") }), tsunamiBlink: false, scale: 100, clock: "unverified" };
// 分野の値は 0 と数えて、その 1 byte を引く（display-wire.ts の commonBytes と同じ数え方）。
const DOMAIN_KEYS = ["eew", "tsunami", "earthquake", "weatherCurrent", "weatherTimeseries", "nankai", "volcano", "landslide", "flood", "briefing", "localBulletins", "typhoon"];
const legacyShell = {
  schemaVersion: 1, streamId: text(256), sequence: MS, generatedAt: text(27), semanticRevision: JSON.stringify(array(12, String(MS))),
  connection: { state: widest("connected", "reconnecting", "stopped"), disconnectedAt: MS, lastInputAt: MS },
  worker: { state: widest("healthy", "stalled", "unresponsive", "stopped"), lastProgressAtMonotonicMs: MONOTONIC, lastResponseAtMonotonicMs: MONOTONIC },
  persistence: perUnit(persistence),
  recovery: { restoration: perUnit(restoration), digest, eewUnverified: { fromWallMs: MS, toWallMs: MS }, progress: UNITS.map(() => progress) },
  channels: { desktop: CHANNEL, sound: CHANNEL }, current: Object.fromEntries(DOMAIN_KEYS.map((key) => [key, 0])), notices: [],
};
// legacy は古い経路にも載る分。古い経路は 65,536 を超えると snapshot 全体を断る（P2-A8-RES-04、T0 で消える）。
const common = { legacy: bytes(legacyShell) - DOMAIN_KEYS.length,
  sum: bytes({ ...legacyShell, schemaVersion: "p4-display-wire-v3", removals, losses, host }) - DOMAIN_KEYS.length };
const removalLoss = { removals: bytes(removals), losses: bytes(losses) };

// ---- 新しい経路の全体（P4-TSW-AC02 (1)）----
// 余りは全体の 1 つだけ。sum（display-wire.ts の NEW_PATH_FIXED_BOUND）は保護 3 分野・お知らせ・共通部の最大の和で、共通部は予約の 65,536 を下限にし、越えた分だけ増える。
// 9 分野を全部要約にした最大を足しても 1 MiB を越えないことが、公開する snapshot がいつも 1 MiB に入る条件（P4-TSW-AC01 (5)）。
const ruled = rows.find((row) => row.name === "A短"); // 裁定の組（作者裁定 2026-11-21 08:24）
const newPath = { protected: ruled.sum, notices: 131072, common: Math.max(65536, common.sum), summaries: 9 * WRAPPER + NATIONAL_REPORT + HOME.weather + HOME.landslide };
newPath.sum = newPath.protected + newPath.notices + newPath.common;
newPath.margin = 1048576 - newPath.sum - newPath.summaries;

console.log(JSON.stringify({ groups: rows, common, newPath, home: { ...HOME, weatherSummary: WRAPPER + NATIONAL_REPORT + HOME.weather, landslideSummary: WRAPPER + HOME.landslide }, seismicRecent, removalLoss }, null, 1));
if (newPath.margin < 0) process.exitCode = 1;
