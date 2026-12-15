import type { DecodedMaterial, MaterialValue, Operation } from "./p1-parser-boundary.types";
import type {
  AdmissionEvidence,
  CurrentConfirmationEvidence,
  ClockReading, WallBasis,
  DiagnosticDetails,
  FailureMark,
  NoticeMark,
  NotificationIntent,
  NotificationIntentUpdate,
  PersistenceStatus,
  PublishedOutcome,
  ReportRef,
  RuntimeDisplayChange,
  RejectionReason,
  RuntimeUnitDeadline,
  SubjectUnavailable,
  UnitCodec,
  UnitView as SharedUnitView,
  MarkViewed,
  UnreadableMark,
  UnreadableMarkView,
} from "./p2-shared-runtime.types";

// P3-UNIT-Q-001 (C7, I-U-Q). 地震（M02）は operation・EventID ごとの event に family ごとの寄与を持ち、
// 長周期（M03、VXSE62）は同じ EventID の別 subject にする（I-U-Q.subjects）。
export type EarthquakeFamily = "VXSE51" | "VXSE52" | "VXSE53" | "VXSE61";

// 震源。深さは km。欠落（missing）と 0 を区別し、「600km以上」は下限 range（P1 の MaterialValue と同じ種類）。
// depthConflict は Coordinate の数値と description の範囲が食い違うとき true（数値を採る。Q-ENUM.invalid）。
export type SeismicHypocenter = Readonly<{
  originTimeRaw: string | null;
  arrivalTimeRaw: string | null;
  name: string | null;
  code: string | null;
  coordinateRaw: string | null;
  latitude: MaterialValue;
  longitude: MaterialValue;
  depthKm: MaterialValue;
  depthConflict: boolean;
  magnitude: MaterialValue;
  magnitudeType: string | null;
  magnitudeCondition: string | null;
  magnitudeDescription: string | null;
}>;

// 震度・長周期階級の値。From/To を持つ MaxInt（synthetic_phase4a_VXSE51_special の Pref）だけ fromTo、ほかは P1 の MaterialValue のまま。
// 段階と safety rank は I-U-Q.intensityScale の 1 つの表で決める。
export type SeismicIntensityValue = MaterialValue | Readonly<{ kind: "fromTo"; from: MaterialValue; to: MaterialValue }>;

// Intensity/Observation の Pref・Area・City・IntensityStation を一列にした要素。code が null の要素は名前で表示し、
// 区域の鍵・差分に使わない（P3-C5-KIND-ENUM=B の型）。値は P1 の MaterialValue のまま（全角・未入電の下限 range・
// 空・欠落・unknown を区別する）。
export type SeismicIntensityItem = Readonly<{
  level: "pref" | "area" | "city" | "station";
  code: string | null;
  name: string;
  parentCode: string | null;
  maxInt: SeismicIntensityValue;
  maxLgInt: SeismicIntensityValue;
}>;

export type SeismicIntensityObservation = Readonly<{
  maxInt: SeismicIntensityValue;
  maxLgInt: SeismicIntensityValue;
  lgCategory: string | null;
  items: readonly SeismicIntensityItem[];
}>;

// Comments/ForecastComment の固定付加文。未確認を「なし」にしない（spec:1466）ので、欠落は null。
export type SeismicTsunamiComment = Readonly<{ codes: readonly string[]; text: string | null }>;

// family ごとの最新の採用報。source が family の watermark と取消記憶を兼ねる。cancelled は事実を捨てて source だけ残し、
// title は空文字、ほかは null（取消記憶の byte の上限を件数から決めるため、P3-C7-CAPACITY）。expired は期限切れの記憶で、cancelled と
// 同じ形（P3-QC-AC08、H23）。folded は器の都合で観測点を外した印で、外した要素の列の JSON の sha256 の先頭 16 桁（P3-QC-AC03）。
// targetDateTimeRaw は Head/TargetDateTime。Body に OriginTime の無い VXSE51 の発生時刻に使う（I-U-Q.originTime）。
export type EarthquakeContribution = Readonly<{
  family: EarthquakeFamily;
  source: ReportRef;
  effective: "active" | "cancelled" | "expired";
  targetDateTimeRaw: string | null;
  title: string;
  headline: string | null;
  hypocenter: SeismicHypocenter | null;
  intensity: SeismicIntensityObservation | null;
  tsunamiComment: SeismicTsunamiComment | null; unconfirmed?: ReportRef; // P3-VM-AC04: family の系列の未確認の印。取消・期限切れの寄与にもその後の印を付ける報で付く（P3-QC-AC08 (4)）。期限切れにするときと取消の採用で外れる
  notice?: NoticeMark; // P3-NL-AC02: family の系列の通知の印（寄与と同じに生き、取消記憶にも残る）。表示には出さない
  folded?: string;
  unreadable?: UnreadableMark; // P3-UM-AC01: 読めなかった所の印（site は SeismicUnreadableSite）。active の寄与だけが持つ
}>;

// P3-UM-AC01 (2): 印の site の表（domain の warn の所の名。U-Q は K14 で足した名）。codec は表の外の site を読まない。
export type SeismicUnreadableSite = "serial" | "intensity" | "hypocenter" | "name";

// P3-QC-AC01 (2): 守りの欄（normal の記録だけ）。from は operation・EventID ごとに 1 つの守りの起点（event と長周期で同じ、記録を作る
// 採用で決めて動かさない）。on は自分の記録の根拠の bit（1: event の全体 MaxInt が 5 弱以上、2: 自分の全体 MaxLgInt の階級が 2 以上）。
// 守るかは保存せず、同じ operation・EventID の active の記録の on から導く。
export type SeismicGuard = Readonly<{ from: number; on: 0 | 1 | 2 | 3 }>;

// P3-QC-AC07 (4): 全部の寄与が取消になった event の一覧の印（取消の前の公開事実の震源名と発生時刻）。
export type CancelledSummary = Readonly<{ hypocenterName: string | null; originTimeRaw: string | null }>;

// 強震保持の根拠（event が導いた全体の震度が既知の段階の 7、event の発生時刻から 12 時間。旧築 QUAKE_EXTREME_HOLD_MS）。
export type StrongShakingHold = Readonly<{
  originTimeRaw: string;
  until: number;
  establishedBy: Pick<ReportRef, "family" | "reportDateTimeRaw" | "serialRaw" | "infoTypeRaw">;
}>;

// 一つの地震。contributions は family ごとに最大 1 件。retainUntil = 最新の採用報の ReportDateTime + 24 時間。
export type EarthquakeEvent = Readonly<{
  eventId: string;
  operation: Operation;
  contributions: readonly EarthquakeContribution[];
  strongHold: StrongShakingHold | null;
  retainUntil: number;
  // P3-CC-AC03: 容量で入らなかった報の印（family ごとに 1 つ、1〜4 件）。visible な event だけが鍵を持つ。
  unavailable?: readonly SubjectUnavailable[];
  guard?: SeismicGuard;
  cancelledSummary?: CancelledSummary;
  expiryPending?: true; // P3-SEV-AC01: 時計を確かめられない間に表示の期限が来た印。active の寄与を持つ event だけが持つ
}>;

// VXSE62。subject = `${operation}/VXSE62/${eventId}`。retainUntil = 最新の採用報の ReportDateTime + 36 時間。
// cancelled・expired は寄与と同じく事実を持たない（title は空文字、headline・hypocenter・intensity は null）。
export type LongPeriodSubject = Readonly<{
  subject: string;
  eventId: string;
  operation: Operation;
  source: ReportRef;
  effective: "active" | "cancelled" | "expired";
  title: string;
  headline: string | null;
  hypocenter: SeismicHypocenter | null;
  intensity: SeismicIntensityObservation | null;
  retainUntil: number;
  // P3-CC-AC03: 容量で入らなかった報の印。active の記録だけが鍵を持つ。
  unavailable?: SubjectUnavailable; unconfirmed?: ReportRef; // P3-VM-AC04: 未確認の印。取消・期限切れの記録にもその後の印を付ける報で付く（P3-QC-AC08 (4)）
  notice?: NoticeMark; // P3-NL-AC02: 通知の印（記録と同じに生きる）。表示には出さない
  folded?: string;
  guard?: SeismicGuard;
  unreadable?: UnreadableMark; // P3-UM-AC01: 読めなかった所の印。active の記録だけが持つ
  expiryPending?: true; // P3-SEV-AC01: 時計を確かめられない間に表示の期限が来た印。active の記録だけが持つ
}>;

// 地震 24 時間の履歴（operation ごと。P4-UQR3-D-WINDOW: 行と組は鍵の時刻〔発生時刻、無ければ報の時刻〕から 24 時間。0 時では空にしない）。件数は組の数で、取消を除いた 24 時間の地震の数（P4-UQR3-D-COUNT-CAP）、
// 震度の分からない地震も 1 件（組の段階 −1、最大震度は既知の段階だけから作る、P4-UQR2-D-COUNT）。全部の寄与が取消になった地震は組を外し、最大震度を数え直す（P3-QC-AC07、H18）。recent は鍵の降順（同じ鍵は EventID の降順）に通常 256 行・訓練と試験 9 行まで（P4-UQR3-D-LIMIT）、
// counted は数えた [EventID, 段階（I-U-Q.intensityScale の rank、震度の分からない地震は −1）, 鍵の時刻 ms（最後に揃えた鍵、P4-UQR3-D-PAIR-TIME）] の組で最大 2048 組（P3-C7-DAILY、P3-QC-D-DAILY-MAX=A）。
// 文字列の上限（P3-C7-DAILY）: originTimeRaw・reportDateTimeRaw は 40 文字を超えたら null、hypocenterName は 64 文字に切り詰め、
// magnitude・maxInt の raw と value は 32 文字に切り詰める。1 行の最大は 1,206 byte（JSON で 1 文字 3 byte、ReportDateTime 25 文字、I-U-Q.capacityReserve）。P4-DW-AC16・P4-UQR-AC04: 足した欄は 1 行 1,673 byte（overseas を含む）・元の欄は 1 行 2,310 byte（1 字 6 byte）で 274 行（P4-UQR3-RES-01）を数え、283_209 の中の 15×1,206 を引いて MEMORY_GROWTH に足す。tsunamiCodes は 4 桁の数字を 4 個まで、omittedTsunamiCodes は 0 以上の安全整数。
export type SeismicRecentQuake = Readonly<{
  eventId: string;
  originTimeRaw: string | null;
  reportDateTimeRaw: string | null;
  hypocenterName: string | null;
  magnitude: MaterialValue;
  maxInt: SeismicIntensityValue;
  cancelled: boolean; depth: MaterialValue; magnitudeDescription: string | null; tsunamiComment: string | null; strongest: readonly string[]; omittedStrongest: number; tsunamiCodes: readonly string[]; omittedTsunamiCodes: number; overseas: boolean; // P4-UQR2-D-OVERSEAS: 海外の地震の報（active な VXSE53 の最も新しい寄与の題が「遠地地震に関する情報」）。P4-DW-AC16 (2): depth は magnitude と同じ上限、magnitudeDescription 32 字、tsunamiComment 128 字（VXSE52・VXSE53 の評価の文だけ）、strongest は震度速報だけの行の最も強い地域のコード 8 個まで
}>;

export type SeismicDailyHistory = Readonly<{
  // dayKey・count は P4-UQR3-D-COUNT-CAP で外した（件数は counted の数、期限は行と組の時刻）。
  // 行と組は確かめた時計の期限の入力で外れる（受信では外さない、P4-UQR3-AC03）。
  maxInt: MaterialValue | null;
  counted: readonly (readonly [eventId: string, stage: number, keyMs: number])[];
  recent: readonly SeismicRecentQuake[];
}>;

// 地震・EEW の音（sound-design-system.md の分野別根音表）。A7 の優先群は unit で決め、domain では決めない（P3-C7-NOTICE-GROUP）。
export type SeismicNotificationPayload = Readonly<{
  domain: "earthquake-eew";
  level: "info" | "normal" | "warning" | "critical" | "cancel";
  title: string;
  body: string;
}>;

export type SeismicIntent = NotificationIntent & Readonly<{ payload: SeismicNotificationPayload }>;

export type SeismicUnitState = Readonly<{
  schemaVersion: "p3-seismic-unit-v12";
  contentRevision: number;
  earthquakes: readonly EarthquakeEvent[];
  longPeriods: readonly LongPeriodSubject[];
  daily: Readonly<Record<Operation, SeismicDailyHistory>>;
  // Pending only (P3-NL-AC05): a terminal intent leaves and its result stays in the series' notice mark.
  intents: readonly SeismicIntent[];
  failureMarks: readonly FailureMark[];
  persistence: PersistenceStatus;
}>;

export type PersistedSeismicUnit = Readonly<{
  schemaVersion: "p3-seismic-unit-v12";
  earthquakes: readonly EarthquakeEvent[];
  longPeriods: readonly LongPeriodSubject[];
  daily: Readonly<Record<Operation, SeismicDailyHistory>>;
  intents: readonly SeismicIntent[];
  failureMarks: readonly FailureMark[];
}>;

// event の公開事実（I-U-Q.earthquakeSemantics）。subject は event の鍵 `${operation}/earthquake/${eventId}` で、判定の
// family subject とは別（RuntimeDisplaySubject と表示差分の鍵）。originTimeRaw は OriginTime、無ければ VXSE51 の Head/TargetDateTime。
// tsunamiCommentFamily が VXSE51 のときは「今後の情報に注意」などで、津波の評価ではない。view の intensity.items は station を含まない（Q-C7-IMPL-AMEND）。
export type EarthquakeEventView = Readonly<{
  subject: string;
  eventId: string;
  operation: Operation;
  sources: readonly ReportRef[];
  originTimeRaw: string | null;
  hypocenter: SeismicHypocenter | null;
  intensity: SeismicIntensityObservation | null;
  tsunamiComment: SeismicTsunamiComment | null;
  tsunamiCommentFamily: "VXSE51" | "VXSE52" | "VXSE53" | null;
  strongHold: StrongShakingHold | null;
  // event の印の写し（P3-CC-AC03）。
  unavailable?: readonly SubjectUnavailable[];
  // P3-QC-AC07 (4): 取り消した地震の印。持つ view は事実が null で sources が空（active に数えない）。
  cancelledSummary?: CancelledSummary;
  // P3-UM-AC10: active の寄与の読めなかった所の印（family の順）。印のある寄与が無ければ欄を書かない。
  unreadableView?: readonly (Readonly<{ family: EarthquakeFamily }> & UnreadableMarkView)[];
}>;

// active な event と長周期 subject と、cancelledSummary を持つ取り消した地震を載せる（P3-QC-AC07 (4)）。
export type SeismicUnitView = SharedUnitView & Readonly<{
  unit: "U-Q";
  earthquakes: readonly EarthquakeEventView[];
  longPeriods: readonly MarkViewed<LongPeriodSubject>[];
  daily: Readonly<Record<Operation, SeismicDailyHistory>>;
}>;

export type SeismicInput =
  | Readonly<{ kind: "receive"; material: DecodedMaterial; clock: ClockReading; basis?: WallBasis }>
  | Readonly<{ kind: "deadline"; clock: ClockReading; basis?: WallBasis }>
  | Readonly<{ kind: "restore"; persisted: PersistedSeismicUnit; clock: ClockReading; basis?: WallBasis }>
  // A1-correlated updates; batch ids are distinct, with the same per-item semantics as a single update.
  | Readonly<{ kind: "intentUpdate"; intentUpdate: NotificationIntentUpdate | readonly NotificationIntentUpdate[]; clock: ClockReading }>
  | Readonly<{ kind: "shutdown"; clock: ClockReading; basis?: WallBasis }>;

export type SeismicUnitStep = Readonly<{
  state: SeismicUnitState;
  displayChanges: readonly RuntimeDisplayChange[];
  confirmationEvidence: readonly CurrentConfirmationEvidence[];
  nextDeadline: RuntimeUnitDeadline | null;
  // subject は family の subject（`${operation}/${headType}/${eventId}`、sequences の期待と同じ）。
  decisions: readonly (Readonly<{ subject: string; operation: Operation }> & (
    | Readonly<{ decision: "unchanged"; reason: "duplicate" | "stale" | "noChange" }>
    | Readonly<{ decision: "rejected"; reason: RejectionReason }>
    | Readonly<{ decision: "capacityExceeded" }>
    | Readonly<{ decision: "changed"; reason: null; change: "semantic" | "revisionOnly" | "deliveryOnly"; currentEstablished: (AdmissionEvidence & Readonly<{ affectedScope: "subject" }>) | null }>
  ))[];
  intents: readonly SeismicIntent[];
  outcomes: readonly PublishedOutcome[];
  diagnostics: readonly DiagnosticDetails[];
}>;

export type SeismicUnitCodec = UnitCodec<SeismicUnitState, PersistedSeismicUnit> & Readonly<{
  schemaVersion: "p3-seismic-unit-v12";
}>;
