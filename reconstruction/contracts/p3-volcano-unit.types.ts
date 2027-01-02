import type { DecodedMaterial, MaterialValue, Operation } from "./p1-parser-boundary.types";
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

// P3-UNIT-V-001 (C9, I-U-V). 火山（M14 警報・M15 噴火・M16 降灰と短命情報）。三 slice（D）と、保存しない
// 定時降灰・解説（N）を一つの unit に置く（spec:484、:550）。
// VFSV は配信の headType（coverage の VFSV50〜61）。corpus の VFSVii は file 名の略記で、配信されない（P3-C0-MANIFEST-EXCEPTION）。
export type VolcanoMarineFamily =
  | "VFSV50" | "VFSV51" | "VFSV52" | "VFSV53" | "VFSV54" | "VFSV55"
  | "VFSV56" | "VFSV57" | "VFSV58" | "VFSV59" | "VFSV60" | "VFSV61";
export type VolcanoAlertFamily = "VFVO50" | "VFVO51" | VolcanoMarineFamily;
export type VolcanoReportFamily =
  | VolcanoAlertFamily | "VFVO52" | "VFVO53" | "VFVO54" | "VFVO55" | "VFVO56" | "VFVO60" | "VZVO40";

// Kind の code は XML の文字列の trim（P1 は "13" を number にするので使わない、Q-ENUM.codeTable）。
export type VolcanoKind = Readonly<{ code: string; name: string; condition: string | null }>;
// 対象市町村・対象海上予報区は Kind の名前ごとに code だけを持つ（名前は P4 の GIS と outcome の facts から。I-U-V.bounds）。
export type VolcanoAreaGroup = Readonly<{ kindName: string; codes: readonly string[] }>;

// P3-UM-AC01 (2): 印の site の表（domain の warn の所の名）。codec は表の外の site を読まない。
export type VolcanoUnreadableSite = "serial" | "cancelVolcano" | "lastKind" | "coordinate" | "name" | "eventTime" | "対象市町村等" | "対象海上予報区"
  | "entries" | "bulletinVolcano";

// 記録の共通部。source は subject の watermark と出典を兼ねる（その subject を変えた最新の採用報）。
// retainUntil は記録を除く時刻（source の ReportDateTime から、P3-C9-RETENTION）。
type VolcanoRecordBase = Readonly<{
  subject: string;
  operation: Operation;
  eventId: string;
  source: ReportRef;
  retainUntil: number; unconfirmed?: ReportRef; // P3-VM-AC04: 未確認の印。取消・期限で事実の消えた記録には無い
  notice?: NoticeMark; // P3-NL-AC02: 通知の印（記録と同じに生きる）。表示には出さない
}>;

// 警報（M14、D）。subject = `${operation}/volcano:alert/${volcanoCode}`。VFVO50・VFVO51 の火山 entry・VFSV が同じ subject を更新する。
// active は P3-C9-ALERT-ACTIVE の有効な区分だけ。active の間は期限で消えない（警報は解除の報まで続く）。
type VolcanoAlertFacts = Readonly<{
  effective: "active";
  volcanoName: string;
  kind: VolcanoKind;
  lastKind: Readonly<{ code: string; name: string }> | null;
  // 11〜15 の code だけが数値の level を持つ。非数値の区分（22・23・36 など）は null。
  level: 2 | 3 | 4 | 5 | null;
  headline: string | null; prevention?: string; // P3-RDT-AC01: VFVO50 の防災事項（電文の字のまま、字のある記録だけが鍵を持つ）
  municipalities: readonly VolcanoAreaGroup[];
  marineAreas: readonly VolcanoAreaGroup[];
  coordinate: string | null;
  truncated: boolean;
  // P3-UM-AC01 (5): 読めなかった所の印は陸上（source の報）と海上（marineSource の報）で別（unconfirmed と marineUnconfirmed の前例）。
  unreadable?: UnreadableMark;
  marineUnreadable?: UnreadableMark;
}>;
// 警報だけは watermark を family ごとに持つ（P3-C9-MARINE=A）: source は VFVO50・VFVO51、marineSource は VFSV。
// 少なくとも一方は非 null で、retainUntil は新しい方の ReportDateTime から数える。
// landKind は source の family（VFVO50・VFVO51）が最後に伝えた区分（source が null か、VFVO50 の取消の後は null）。VFSV の取消の後に
// active が残るかを、残る family が自分の区分で支えるかで決める（Q-C9-IMPL-AMEND(9)(a)）。marineKind はその鏡で marineSource の family（VFSV）が最後に伝えた区分（marineSource が null か、VFSV の取消の後は null）。VFVO50 の取消の後に active が残るかを決める（P3-UV2-D-LAND-CANCEL=B）。
// eventId は記録の最新の書き手の EventID（表示・outcome）。landEventId（source と組）・marineEventId（marineSource と組）は
// family ごとの取消の identity で、火山コードの無い取消はこれで結び付く。null はその側が無いか、旧保存で分からない（P3-AUTH-AC03・AC06）。
// P4-VCC-AC01: 採った噴火警報の [ReportDateTime, Control/DateTime]（1970 年からのミリ秒）。Control/DateTime が読めなければ null。
export type VolcanoWarnedAt = readonly [reportMs: number, controlMs: number | null];
export type VolcanoAlert = Readonly<{
  subject: string;
  operation: Operation;
  volcanoCode: string;
  eventId: string;
  source: ReportRef | null;
  marineSource: ReportRef | null;
  landEventId: string | null;
  marineEventId: string | null;
  landKind: VolcanoKind | null; marineKind: VolcanoKind | null;
  // P4-VREC-AC04 (2)(6): 陸の警報の本文の下限（Control/DateTime）。source が VFVO51 なら、この記録で受けた VFVO50 と、今の陸の区分と違う VFVO51 のうち
  // いちばん新しい時刻。source が VFVO50 の取消なら、当たる記録より先に届いた取消の覚え。表示と outcome の事実には出さない
  bodyDateTime?: string;
  // P4-VCC-AC01 (5): 陸の版だった VFVO50 か、本文を採った遅れた VFVO50 の時刻。source が VFVO51 で active の記録だけが持つ（source が VFVO50 なら source から読む）。outcome の事実には出さず、画面へは warned で出す
  landWarned?: VolcanoWarnedAt;
  retainUntil: number; unconfirmed?: ReportRef; marineUnconfirmed?: ReportRef; // P3-VM-AC04: 陸上・海上の系列ごとの未確認の印
  notice?: NoticeMark; marineNotice?: NoticeMark; // P3-NL-AC02: 陸上・海上の系列ごとの通知の印（その側の版がある側だけ）。表示には出さない
}> & (
  | VolcanoAlertFacts
  | Readonly<{ effective: "ended" | "cancelled" }>
);

// 噴火（M15、D）。subject = `${operation}/volcano:eruption/${eventId}`（VFVO52・VFVO56 で共通、P3-C9-ERUPTION-SUBJECT）。（P4-VOLCANO-CANCEL-SCOPE-001 で改めた。噴火・降灰の記録と取消の範囲は報の種類ごとで、P4-VOLCANO-CANCEL-SCOPE-001 の AC01（記録と取消）・AC02（降灰の速報と詳細をそれぞれの期限まで出す）・AC03（保存）による）
// volcanoCode は報の火山コード（EventID からは推測しない）。null は未受信の対象の取消の記憶だけ。
// validUntil は source の ReportDateTime + 86,400,000 ms（旧築 volcano-state.ts の DAY_MS）。
type VolcanoEruptionFacts = Readonly<{
  effective: "active";
  volcanoName: string;
  flash: boolean;
  phenomenon: Readonly<{ code: string; name: string }>;
  eventDateTimeRaw: string | null;
  craterName: string | null;
  plumeAboveCrater: MaterialValue;
  plumeAboveSeaLevel: MaterialValue;
  // P4-VREC-AC06: 電文の状態の字（「雲に入る」など）と、噴火の時刻の「頃」。字のある記録だけが欄を持つ
  plumeAboveCraterCondition?: string;
  plumeAboveSeaLevelCondition?: string;
  eventDateTimeDubious?: string;
  plumeDirection: string | null;
  headline: string | null;
  municipalities: readonly string[];
  truncated: boolean;
  validUntil: number;
  expiryPending?: true; // P3-EF-AC05 (1): 時計を確かめる前に validUntil が来た印（view から外し、事実と通知の印は残す）
  unreadable?: UnreadableMark; // P3-UM-AC01: 読めなかった所の印（site は VolcanoUnreadableSite）。印の無い記録は欄を書かない
}>;
export type VolcanoEruption = VolcanoRecordBase & (
  | (Readonly<{ volcanoCode: string }> & VolcanoEruptionFacts)
  | Readonly<{ volcanoCode: string | null; effective: "cancelled" | "expired" }>
);

// 降灰予報の速報・詳細（M16、D）。subject = `${operation}/volcano:ashfall/${volcanoCode}`、VFVO54/55 の共通系列。（P4-VOLCANO-CANCEL-SCOPE-001 で改めた。噴火・降灰の記録と取消の範囲は報の種類ごとで、P4-VOLCANO-CANCEL-SCOPE-001 の AC01（記録と取消）・AC02（降灰の速報と詳細をそれぞれの期限まで出す）・AC03（保存）による）
// forecastEndsAt の到来で expired（旧築 sweep の forecastEndsAtMs）。group と地域の形は旧築 volcano-ashfall-projector.ts の投影。
export type VolcanoAshfallGroup = Readonly<{
  hazardClass: "ballistic" | "ash" | "unknown";
  ashCode: string;
  ashName: string;
  areaCount: number;
  topAreas: readonly Readonly<{ code: string | null; name: string; firstForecastEndAt: number }>[];
  omittedAreaCount: number;
}>;
type VolcanoAshfallFacts = Readonly<{
  effective: "active";
  volcanoName: string;
  variant: "VFVO54" | "VFVO55";
  headline: string | null;
  forecastStartsAt: number;
  forecastEndsAt: number;
  groups: readonly VolcanoAshfallGroup[];
  omittedGroupCount: number;
  truncated: boolean;
  expiryPending?: true; // P3-EF-AC05 (1): 時計を確かめる前に予報の終わりが来た印
  unreadable?: UnreadableMark; // P3-UM-AC01: 同上
}>;
export type VolcanoAshfall = VolcanoRecordBase & Readonly<{ volcanoCode: string }> & (
  | VolcanoAshfallFacts
  | Readonly<{ effective: "cancelled" | "expired" }>
);

// 定時の降灰予報（VFVO53、N）。subject = `${operation}/VFVO53/${volcanoCode}`。重複判定と batch の材料だけで、view に載らない。
export type VolcanoScheduledAshfall = VolcanoRecordBase & Readonly<{
  volcanoCode: string;
  effective: "active" | "cancelled";
  volcanoName: string;
  // 最も重い降灰の区分名（通知の body、旧築 buildAshfallSummary）。
  topAshName: string | null;
  // P3-UM-AC07: 火山名が読めなかった印（part (name, volcano) だけ、原文は持たない）。batch の通知の本文の「（読めず）」に使う。保存しない
  unreadable?: UnreadableMark;
}>;

// VFVO53 の待機 batch（N、spec:582）。鍵は運用区分と ReportDateTime。quiet・maxWait は単調時計で数える（時計の逆行で止まらない）。
export type VolcanoAshfallBatch = Readonly<{
  operation: Operation;
  reportDateTimeRaw: string;
  startedAtMonotonicMs: number;
  lastAtMonotonicMs: number;
  subjects: readonly string[];
}>;

// 解説・短命情報（VFVO51・VFVO60・VZVO40、N）。subject = `${operation}/${family}/${eventId}`（P3-C9-BULLETIN）。
type VolcanoBulletinBase = Readonly<{
  subject: string;
  family: "VFVO51" | "VFVO60" | "VZVO40";
  eventId: string;
  operation: Operation;
  source: ReportRef;
  retainUntil: number; unconfirmed?: ReportRef; // P3-VM-AC04: 未確認の印（解説と同じく保存しない）
  notice?: NoticeMark; // P3-NL-AC02: 通知の印（解説と同じく保存しない）。表示には出さない
}>;
type VolcanoBulletinHeading = Readonly<{
  effective: "active";
  title: string;
  headline: string | null;
  volcanoCodes: readonly string[];
  extraordinary: boolean;
  truncated: boolean;
  unreadable?: UnreadableMark; // P3-UM-AC01: 同上（解説と同じく保存しない）
}>;
export type VolcanoBulletin = VolcanoBulletinBase & (
  | (VolcanoBulletinHeading & Readonly<{ text: string | null; nextAdvisory: string | null;
    expiryPending?: true }>) // P3-EF-AC02 (2): 時計を確かめる前に retainUntil が来た解説の印（view から外し、verified で除く）
  | Readonly<{ effective: "cancelled" }>
);
// view・snapshot には見出しだけを載せる（本文を外す、P3-C9-SNAPSHOT）。
export type VolcanoBulletinView = MarkViewed<VolcanoBulletinBase & VolcanoBulletinHeading>;

// 火山の音（sound-design-system.md の分野別根音表、G4）。
type VolcanoPayloadBase = Readonly<{
  domain: "volcano";
  level: "info" | "normal" | "warning" | "critical" | "cancel";
  title: string;
  body: string;
}>; export type VolcanoNotificationPayload = VolcanoPayloadBase | (VolcanoPayloadBase & Readonly<{ reportDateTime: string; recovered: true }>); // P3-REC-AC10・AC12（C16 発注 4a）: H27 は発表時刻と「取り直しで拾った」印を対で持つ

export type VolcanoIntent = NotificationIntent & Readonly<{ payload: VolcanoNotificationPayload }>;

export type VolcanoUnitState = Readonly<{
  schemaVersion: "p3-volcano-unit-v9";
  contentRevision: number;
  alerts: readonly VolcanoAlert[];
  eruptions: readonly VolcanoEruption[];
  ashfalls: readonly VolcanoAshfall[];
  // N: 保存しない。復元の後は空から始まる（spec:484、:504）。
  scheduledAshfalls: readonly VolcanoScheduledAshfall[];
  batch: VolcanoAshfallBatch | null;
  bulletins: readonly VolcanoBulletin[];
  // Pending only (P3-NL-AC05): a terminal intent leaves and its result stays in the series' notice mark.
  intents: readonly VolcanoIntent[];
  carried?: readonly CarriedNotice[]; // P4-NMK-AC04 (4): 保存しない。無いのは、印を立てた待ちが無い時
  persistence: PersistenceStatus;
}>;

export type PersistedVolcanoUnit = Readonly<{
  schemaVersion: "p3-volcano-unit-v9";
  alerts: readonly VolcanoAlert[];
  eruptions: readonly VolcanoEruption[];
  ashfalls: readonly VolcanoAshfall[];
  shortfalls: readonly []; // P4-VREC-AC02 (3): 空の一覧だけを書く。無いと、直す前の製品がこの保存を読めず、もう片方の古い保存を選ぶ
  intents: readonly VolcanoIntent[];
}>;

// active の三 slice と解説の見出しを載せる。unavailable を「警報なし」に読み替えない。
export type VolcanoUnitView = SharedUnitView & Readonly<{
  unit: "U-V";
  // warned は有効な側だけ（P4-VCC-AC01 (1)(2)）。
  alerts: readonly (MarkViewed<Extract<VolcanoAlert, Readonly<{ effective: "active" }>>> & Readonly<{ warned?: Readonly<{ land?: VolcanoWarnedAt; sea?: VolcanoWarnedAt }> }>)[];
  eruptions: readonly MarkViewed<Extract<VolcanoEruption, Readonly<{ effective: "active" }>>>[];
  ashfalls: readonly MarkViewed<Extract<VolcanoAshfall, Readonly<{ effective: "active" }>>>[];
  bulletins: readonly VolcanoBulletinView[];
}>;

export type VolcanoInput =
  | Readonly<{ kind: "receive"; material: DecodedMaterial; clock: ClockReading; basis?: WallBasis }>
  | Readonly<{ kind: "deadline"; clock: ClockReading; basis?: WallBasis }>
  | Readonly<{ kind: "restore"; persisted: PersistedVolcanoUnit; clock: ClockReading; basis?: WallBasis }>
  // A1-correlated updates; batch ids are distinct, with the same per-item semantics as a single update.
  | Readonly<{ kind: "intentUpdate"; intentUpdate: NotificationIntentUpdate | readonly NotificationIntentUpdate[]; clock: ClockReading }>
  | Readonly<{ kind: "shutdown"; clock: ClockReading; basis?: WallBasis }>;

export type VolcanoUnitStep = Readonly<{
  state: VolcanoUnitState;
  displayChanges: readonly RuntimeDisplayChange[];
  confirmationEvidence: readonly CurrentConfirmationEvidence[];
  nextDeadline: RuntimeUnitDeadline | null;
  // subject は I-U-V.subjects の形。VFVO51 は火山 entry ごとの警報 subject と解説 subject の両方を返す。
  decisions: readonly (Readonly<{ subject: string; operation: Operation }> & (
    | Readonly<{ decision: "unchanged"; reason: "duplicate" | "stale" | "noChange" }>
    | Readonly<{ decision: "rejected"; reason: RejectionReason }>
    | Readonly<{ decision: "capacityExceeded"; rejection: AdmissionEvidence & Readonly<{ affectedScope: "subject" }> }>
    | Readonly<{ decision: "changed"; reason: null; change: "semantic" | "revisionOnly" | "deliveryOnly"; currentEstablished: (AdmissionEvidence & Readonly<{ affectedScope: "subject" }>) | null }>
  ))[];
  intents: readonly VolcanoIntent[];
  outcomes: readonly PublishedOutcome[];
  diagnostics: readonly DiagnosticDetails[];
}>;

export type VolcanoUnitCodec = UnitCodec<VolcanoUnitState, PersistedVolcanoUnit> & Readonly<{
  schemaVersion: "p3-volcano-unit-v9";
}>;
