import type { DecodedMaterial, Operation } from "./p1-parser-boundary.types";
import type {
  AdmissionEvidence,
  CurrentConfirmationEvidence,
  CarriedNotice, ClockReading, WallBasis,
  DiagnosticDetails,
  NoticeMark,
  NotificationIntent,
  NotificationIntentUpdate,
  PersistenceStatus,
  PublishedOutcome,
  ReportRef,
  RuntimeDisplayChange,
  RejectionReason,
  RuntimeUnitDeadline,
  UnitCodec,
  UnitView as SharedUnitView,
  MarkViewed,
  UnreadableMark,
} from "./p2-shared-runtime.types";

// P3-UNIT-R-001 (C11, I-U-R). 指定河川洪水予報（M13、VXKO50〜89）と水位周知河川に関する情報（VXSU50〜59）。
// 予報区域・発表区間（EventID）ごとの current（D）だけを持つ。報はその EventID の河川・観測所を全部載せるので、新しい報が current を置き換える。

// Headline の「（河川）」Information の Item ごとのまとまり（P3-C11-FACTS）。code は Kind/Code の trim（2 桁の数字）。
// level は Q-ENUM.codeTable（10→0 解除、20・21・22→2、30・31→3、40・41→4、51・53→5）。表に無い code は null で、解除として数えない（fail-bright）。
// rivers は Area の code（数字だけ、16 byte 以下）と name（32 単位をコードポイントの境界で切る）を電文順に。同じ報で Kind/Code は重複しない。
// 上限は P3-C11-BOUNDS=B（作者裁定 2026-10-10 朝）: group 16・河川の延べ 32。超えた分は捨てて truncated（group は段階の低い方から）。
export type FloodRiver = Readonly<{ code: string; name: string }>;

// 浸水想定地区（P3-RDT-AC04）。字は電文のままで、subCities は SubCityList を分けず「-」も読み替えない。
// 観測所の軸の区域は (stationCode, name) が FloodStation の (code, name) と同じ鍵。氾濫発生情報の区域は stationCode が null。
export type FloodInundationArea = Readonly<{
  name: string;
  stationCode: string | null;
  prefecture: string;
  city: string;
  cityCode: string | null;
  subCities: string;
}>;
// omittedAreaCount は 1 報の上限で落とした区域の数（P3-RDT-AC05）。落とした区域に自分の地区があるかは分からない。
export type FloodInundationGroup = Readonly<{
  kindName: string;
  text: string;
  areas: readonly FloodInundationArea[];
  omittedAreaCount: number;
}>;

export type FloodKindGroup = Readonly<{
  code: string;
  name: string;
  level: 0 | 2 | 3 | 4 | 5 | null;
  rivers: readonly FloodRiver[];
}>;

// 基準水位（流量）。Criteria の type の段で引く（P3-C11-STATIONS）。無効・欠落は null。単位は観測所の measurement のまま。
export type FloodCriteria = Readonly<{
  level1: number | null;
  level2: number | null;
  level3: number | null;
  level4: number | null;
  level4Plan: number | null;
}>;

// 観測所（P3-C11-STATIONS、R51）。HydrometricStationPart の Area の code（数字だけ、20 byte 以下）と name で一意。
// riverCodes は、各 ChargeSection の text の最初の改行より前（trim）と同じ名前の、切り捨ての後の rivers の code を
// ChargeSection の電文順に重複なく並べたもの（無ければ空。読む ChargeSection は 4 個まで、実配信の最大は 3）。
// values・levels は記録の times と同じ長さで、i=0 が現況、以降が予測。値の無い点は null（欠測を 0 や正常に読み替えない、spec:1468）。
// VXSU は観測 series を持たないので times も values も空（spec:526）。
export type FloodStation = Readonly<{
  code: string;
  name: string;
  riverCodes: readonly string[];
  measurement: "waterLevel" | "discharge";
  criteria: FloodCriteria;
  values: readonly (number | null)[];
  levels: readonly (0 | 1 | 2 | 3 | 4 | 5 | null)[];
}>;

// active の事実。kinds が空なのは河川の段階を一度も読めていない記録（P3-C11-UNKNOWN）。rivers が空の group 1 つは、予報区域の節から段だけを読んだ記録（P4-URS-AC01）。
// basisReportDateTimeRaw は、最新の採用報が河川の段階を持たず前の事実を保ったときの、その事実を出した報の ReportDateTime の raw。
// 最新の報から事実を作ったときは null。
// P3-UM-AC01 (2): 印の site の表（domain の warn の所の名）。codec は表の外の site を読まない。
export type FloodUnreadableSite = "serial" | "areaName" | "kindName" | "riverName" | "series" | "station";

type FloodCurrentFacts = Readonly<{
  effective: "active";
  title: string;
  areaName: string;
  kinds: readonly FloodKindGroup[];
  times: readonly string[];
  stations: readonly FloodStation[];
  inundation?: readonly FloodInundationGroup[]; // 保存しない（P3-RDT-D-F-SAVE）。鍵が無いのは「読めない」で「想定地区なし」ではない
  basisReportDateTimeRaw: string | null;
  truncated: boolean;
  expiryPending?: true; // P3-EF-AC05 (1): 時計を確かめる前に表示の期限が来た印（view から外し、事実と通知の印は残す）
  unreadable?: UnreadableMark; // P3-UM-AC01: 読めなかった所の印（site は FloodUnreadableSite）。印の無い記録は欄を書かない
  overflow?: true; // P4-NTS-AC15: 「氾濫発生」の印（浸水想定地区の Kind の字で付く）。続報と再起動の後の続報でもう一度鳴らさないために保存し、画面へも送る（P4-RVC-AC12）
  observedCompare?: number; // P3-UM-AC05: 現況の観測レベルの最大を確定できない版の比べの観測の最大（-1〜5）。確定できた版は欄を書かない
}>;

// EventID の current。subject = `${operation}/${headType}/${eventId}`（P3-C11-SUBJECTS）。
// source は subject の watermark と出典を兼ねる（その subject を変えた最新の採用報。解除・取消を含む）。
// retainUntil は記録を除く時刻: effective によらず source の ReportDateTime + 129,600,000 ms（36 時間、P3-C11-ACTIVE-EXPIRY=D）。
// active の回収では desktop だけの期限切れを 1 件作る。active 以外は事実を持たない。
export type FloodCurrent = Readonly<{
  subject: string;
  operation: Operation;
  headType: string;
  eventId: string;
  source: ReportRef; unconfirmed?: ReportRef; // P3-VM-AC04: 系列の未確認の印（取消の採用・期限で消えた記録には無い）
  notice?: NoticeMark; // P3-NL-AC02: 系列の通知の印（記録と同じに生きる）。表示には出さない
  retainUntil: number;
}> & (
  | FloodCurrentFacts
  | Readonly<{ effective: "ended" | "cancelled" | "expired" }> // expired: 期限切れの記憶（P3-EF-AC05、retainUntil は元報＋42 時間）
);

// 気象の音（sound-design-system.md の分野別根音表）。A7 の群は unit で決まり、U-R は other（P3-C11-NOTICE-GROUP）。
type FloodPayloadBase = Readonly<{
  domain: "weather";
  level: "info" | "normal" | "warning" | "critical" | "cancel";
  title: string;
  body: string;
}>; export type FloodNotificationPayload = FloodPayloadBase | (FloodPayloadBase & Readonly<{ reportDateTime: string; recovered: true }>); // P3-REC-AC10・AC12（C16 発注 4b-1）: H27 は発表時刻と「取り直しで拾った」印を対で持つ

export type FloodIntent = NotificationIntent & Readonly<{ payload: FloodNotificationPayload }>;

export type FloodUnitState = Readonly<{
  schemaVersion: "p3-flood-unit-v9";
  contentRevision: number;
  currents: readonly FloodCurrent[];
  // Pending only (P3-NL-AC05): a terminal intent leaves and its result stays in the series' notice mark.
  intents: readonly FloodIntent[];
  carried?: readonly CarriedNotice[]; // P4-NMK-AC04 (4): 保存しない。無いのは、印を立てた待ちが無い時
  persistence: PersistenceStatus;
}>;

export type PersistedFloodUnit = Readonly<{
  schemaVersion: "p3-flood-unit-v9";
  currents: readonly FloodCurrent[];
  intents: readonly FloodIntent[];
}>;

// active の current だけを載せる。表示用の観測所の複製や河川ごとの代表観測所は作らない（spec:485 の保存しないもの、P4）。
export type FloodUnitView = SharedUnitView & Readonly<{
  unit: "U-R";
  currents: readonly MarkViewed<Extract<FloodCurrent, Readonly<{ effective: "active" }>>>[];
}>;

export type FloodInput =
  | Readonly<{ kind: "receive"; material: DecodedMaterial; clock: ClockReading; basis?: WallBasis }>
  // recoveryBase は取り直しの候補の本文の受信の前の回収（shadow の基点）と採用の step の期限（採用の直前の live）が渡す基点。基点で見えていなかった記録は
  // 期限切れの intent を作らない（P3-REC-AC12、C16 発注 4b-1 の r3・投影の直し）。
  | Readonly<{ kind: "deadline"; clock: ClockReading; basis?: WallBasis; recoveryBase?: FloodUnitState }>
  | Readonly<{ kind: "restore"; persisted: PersistedFloodUnit; clock: ClockReading; basis?: WallBasis }>
  // A1-correlated updates; batch ids are distinct, with the same per-item semantics as a single update.
  | Readonly<{ kind: "intentUpdate"; intentUpdate: NotificationIntentUpdate | readonly NotificationIntentUpdate[]; clock: ClockReading }>
  | Readonly<{ kind: "shutdown"; clock: ClockReading; basis?: WallBasis }>;

export type FloodUnitStep = Readonly<{
  state: FloodUnitState;
  displayChanges: readonly RuntimeDisplayChange[];
  confirmationEvidence: readonly CurrentConfirmationEvidence[];
  nextDeadline: RuntimeUnitDeadline | null;
  // 一入力の subject は EventID の 1 つ（I-U-R.subjects）。識別できない拒否だけ subject は空文字。
  decisions: readonly (Readonly<{ subject: string; operation: Operation }> & (
    | Readonly<{ decision: "unchanged"; reason: "duplicate" | "stale" | "noChange" }>
    | Readonly<{ decision: "rejected"; reason: RejectionReason }>
    | Readonly<{ decision: "capacityExceeded"; rejection: AdmissionEvidence & Readonly<{ affectedScope: "subject" }> }>
    | Readonly<{ decision: "changed"; reason: null; change: "semantic" | "revisionOnly" | "deliveryOnly"; currentEstablished: (AdmissionEvidence & Readonly<{ affectedScope: "subject" }>) | null }>
  ))[];
  intents: readonly FloodIntent[];
  outcomes: readonly PublishedOutcome[];
  diagnostics: readonly DiagnosticDetails[];
}>;

export type FloodUnitCodec = UnitCodec<FloodUnitState, PersistedFloodUnit> & Readonly<{
  schemaVersion: "p3-flood-unit-v9";
}>;
