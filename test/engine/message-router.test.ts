import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import {
  createMessageHandler,
  LEGACY_DISPLAY_RECEIPT_CAPACITY,
  LEGACY_DISPLAY_RECEIPT_EVENT_KEY_CAPACITY,
  LEGACY_DISPLAY_RECEIPT_RETENTION_MS,
} from "../../src/engine/messages/message-router";
import { createDisplayAdapter } from "../../src/ui/display-adapter";
import { TelegramStats } from "../../src/engine/messages/telegram-stats";
import { IGNORED_HEAD_TYPES as ROUTE_CATALOG_IGNORED_HEAD_TYPES } from "../../src/engine/messages/route-catalog";
import {
  createMockWsDataMessage,
  createMockWsDataMessageFromXml,
  readFixture,
  FIXTURE_VXSE51_SHINDO,
  FIXTURE_VXSE51_CANCEL,
  FIXTURE_VXSE53_ENCHI,
  FIXTURE_VXSE53_DRILL_1,
  FIXTURE_VXSE52_HYPO_1,
  FIXTURE_VXSE56_ACTIVITY_1,
  FIXTURE_VXSE60_1,
  FIXTURE_VXSE61_1,
  FIXTURE_VTSE41_WARN,
  FIXTURE_VTSE41_CANCEL,
  FIXTURE_VTSE51_INFO,
  FIXTURE_VTSE52_OFFSHORE,
  FIXTURE_VXSE43_WARNING_S1,
  FIXTURE_VXSE43_WARNING_S2,
  FIXTURE_VXSE44_S10,
  FIXTURE_VXSE45_S1,
  FIXTURE_VXSE45_S26,
  FIXTURE_VXSE45_CANCEL,
  FIXTURE_VXSE45_FINAL,
  FIXTURE_VFVO53_ASH_REGULAR,
  FIXTURE_VFVO54_ASH_RAPID,
  FIXTURE_VFVO50_ALERT_LV3,
  FIXTURE_VFVO51_NORMAL,
  FIXTURE_VPZJ51_SENJOU,
  FIXTURE_VPFJ51_KANTO,
  FIXTURE_VPCI50_KANTO_TSUYU,
  FIXTURE_VPFT50_SAITAMA,
  FIXTURE_VMCJ53_OSHIO,
  FIXTURE_VMCJ54_OSHIO,
  FIXTURE_VMCJ55_FUKUSHINDO,
  FIXTURE_VPTW60_2020,
  FIXTURE_VPTA50_DAMREY,
} from "../helpers/mock-message";
import { notifyMock } from "../setup";
import { WsDataMessage } from "../../src/types";
import type { DisplayStatsV1 } from "../../src/engine/display/types";
import type { DisplayIngestSink } from "../../src/engine/display/types";
import type { PresentationEvent } from "../../src/engine/presentation/types";
import { parseTsunamiTelegram } from "../../src/dmdata/telegram-parser";
import { createTelegramMeta } from "../../src/dmdata/telegram-meta";
import { projectDisplayEvent } from "../../src/engine/display/project-event";
import { playSound } from "../../src/engine/notification/sound-player";
import { TsunamiStateHolder } from "../../src/engine/messages/tsunami-state";
import * as fs from "fs";
import { TelegramRevisionGate } from "../../src/engine/messages/telegram-revision-gate";
import { normalizeTelegramMessage } from "../../src/dmdata/telegram-ingress";
import {
  LegacyCounterpartCorrelator,
  type LegacyCounterpartAction,
  type LegacyCounterpartCorrelatorFactory,
} from "../../src/engine/messages/legacy-counterpart-correlator";
import {
  createLegacyCounterpartRegistry,
  LEGACY_CORRELATION_WINDOW_AFTER_MS,
  LEGACY_CORRELATION_WINDOW_BEFORE_MS,
  LEGACY_SOURCE_HOLDBACK_MS,
  type LegacyCounterpartCorrelationKey,
} from "../../src/engine/messages/legacy-counterpart-registry";

const LEGACY_ROUTER_KEYS = new Map<string, LegacyCounterpartCorrelationKey | null>();
const LEGACY_ROUTER_BASE_MS = Date.parse("2026-08-11T00:00:00.000Z");

function legacyRouterKey(
  overrides: Partial<LegacyCounterpartCorrelationKey> = {},
): LegacyCounterpartCorrelationKey {
  return {
    officeCode: "OFFICE-01",
    areaCodes: ["AREA-01"],
    phenomenonCodes: ["PHENOM-01"],
    kindCodes: ["KIND-01"],
    targetTimeMs: LEGACY_ROUTER_BASE_MS,
    ...overrides,
  };
}

function makeLegacyRouterMessage(options: {
  type?: "VPOA50" | "VPNO50" | "VXWW50" | "SYNTH-CP" | "SYNTH-CP-2";
  id: string;
  eventId?: string | null;
  reportDateTimeMs?: number;
  receivedAtMs?: number;
  serial?: string | null;
  infoType?: "発表" | "訂正" | "取消";
  key?: LegacyCounterpartCorrelationKey | null;
}): WsDataMessage {
  const type = options.type ?? "VPOA50";
  const source = createMockWsDataMessageFromXml(readFixture(FIXTURE_VXSE51_SHINDO), type);
  if (source.xmlReport == null) throw new Error("fixture envelope is missing");
  const reportDateTimeMs = options.reportDateTimeMs ?? LEGACY_ROUTER_BASE_MS;
  const receivedAtMs = options.receivedAtMs ?? reportDateTimeMs;
  LEGACY_ROUTER_KEYS.set(
    options.id,
    options.key === undefined ? legacyRouterKey() : options.key,
  );
  return normalizeTelegramMessage({
    ...source,
    id: options.id,
    classification: "classification.synthetic",
    head: {
      ...source.head,
      type,
      time: new Date(receivedAtMs).toISOString(),
    },
    xmlReport: {
      ...source.xmlReport,
      control: {
        ...source.xmlReport.control,
        title: "旧形式防災情報",
        publishingOffice: "テスト官署",
      },
      head: {
        ...source.xmlReport.head,
        title: type.startsWith("SYNTH") ? "synthetic counterpart" : "旧形式情報",
        reportDateTime: new Date(reportDateTimeMs).toISOString(),
        eventId: options.eventId === undefined ? "LEGACY-EVENT" : options.eventId,
        serial: options.serial === undefined ? "1" : options.serial,
        infoType: options.infoType ?? "発表",
        headline: "旧形式の見出し",
      },
    },
    meta: undefined,
  }, receivedAtMs).message;
}

function syntheticLegacyCorrelatorFactory(options: {
  sourceCapacity?: number;
  counterpartCapacity?: number;
  clock?: { nowMs(): number };
  timerScheduler?: { set(delayMs: number, callback: () => void): unknown; clear(handle: unknown): void };
  releasedSeverity?: "high" | "nonHigh";
  actionTap?: (action: LegacyCounterpartAction) => void;
} = {}): LegacyCounterpartCorrelatorFactory {
  const registry = createLegacyCounterpartRegistry([{
    sourceType: "VPOA50",
    status: "confirmed",
    counterpartTypes: ["SYNTH-CP", "SYNTH-CP-2"],
    extractEventKey: (meta) => LEGACY_ROUTER_KEYS.get(meta.messageId) ?? null,
    windowBeforeMs: LEGACY_CORRELATION_WINDOW_BEFORE_MS,
    windowAfterMs: LEGACY_CORRELATION_WINDOW_AFTER_MS,
    holdbackMs: LEGACY_SOURCE_HOLDBACK_MS,
  }]);
  return ({ actionSink, lifecycleEventSink }) => {
    const mappedActionSink: typeof actionSink = (action) => {
      options.actionTap?.(action);
      if (options.releasedSeverity != null && action.kind === "releaseSource") {
        actionSink({
          ...action,
          outcome: { ...action.outcome, severity: options.releasedSeverity },
        });
        return;
      }
      actionSink(action);
    };
    return new LegacyCounterpartCorrelator({
      registry,
      clock: options.clock,
      timerScheduler: options.timerScheduler,
      sourceCapacity: options.sourceCapacity,
      counterpartCapacity: options.counterpartCapacity,
      onAction: mappedActionSink,
      onLifecycleEvent: lifecycleEventSink,
    });
  };
}

function cancellationForWarning() {
  const cancellation = createMockWsDataMessage(FIXTURE_VTSE41_CANCEL);
  return {
    ...cancellation,
    xmlReport: cancellation.xmlReport == null
      ? undefined
      : {
          ...cancellation.xmlReport,
          head: { ...cancellation.xmlReport.head, eventId: "20110311144640" },
        },
  };
}

function vpws50L5Message(
  name: string,
  reportDateTime: string,
  serial: string,
  options: {
    headType?: "VPWS50" | "VPWW55" | "VPWW57" | "VPWW58" | "VPWW59" | "VPWW60" | "VPWW61";
    infoType?: "発表" | "訂正";
    publishingOffice?: string;
  } = {},
): WsDataMessage {
  const headType = options.headType ?? "VPWS50";
  const infoType = options.infoType ?? "発表";
  const publishingOffice = options.publishingOffice ?? "気象庁";
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Report xmlns="http://xml.kishou.go.jp/jmaxml1/">
<Control><Title>気象警報・注意報（Ｒ０６）（集約通報）</Title><DateTime>${reportDateTime}</DateTime><Status>通常</Status><EditorialOffice>気象庁本庁</EditorialOffice><PublishingOffice>${publishingOffice}</PublishingOffice></Control>
<Head xmlns="http://xml.kishou.go.jp/jmaxml1/informationBasis1/"><Title>警戒・注意事項集約定時通報</Title><ReportDateTime>${reportDateTime}</ReportDateTime><TargetDateTime>${reportDateTime}</TargetDateTime><EventID></EventID><InfoType>${infoType}</InfoType><Serial>${serial}</Serial><InfoKind>気象警報・注意報</InfoKind><InfoKindVersion>1.5_0</InfoKindVersion><Headline><Text></Text><Information type="気象警報・注意報（府県予報区等）"><Item><Kind><Name>${name}</Name><Code>33</Code></Kind><Areas codeType="気象情報／府県予報区・細分区域等"><Area><Name>神奈川県</Name><Code>140000</Code></Area></Areas></Item></Information></Headline></Head>
<Body xmlns="http://xml.kishou.go.jp/jmaxml1/body/meteorology1/"></Body></Report>`;
  return createMockWsDataMessageFromXml(xml, headType);
}

// sound-player をモックしてテスト中に通知音が鳴るのを抑制
vi.mock("../../src/engine/notification/sound-player", () => ({
  playSound: vi.fn(),
}));

// fs をモックして eew-logger のファイル書き込みを抑制
const { appendFileMock } = vi.hoisted(() => {
  const appendFileMock = vi.fn().mockResolvedValue(undefined);
  return { appendFileMock };
});
vi.mock("fs", async () => {
  const actual = await vi.importActual<typeof import("fs")>("fs");
  return {
    ...actual,
    appendFileSync: vi.fn(),
    existsSync: (p: string) => {
      // eew-logs ディレクトリのチェックは true を返す
      if (typeof p === "string" && p.includes("eew-logs")) return true;
      return actual.existsSync(p);
    },
    mkdirSync: vi.fn(),
    promises: {
      ...actual.promises,
      appendFile: appendFileMock,
    },
  };
});

describe("message-router 統合テスト", () => {
  let consoleSpy: MockInstance<typeof console.log>;
  const display = createDisplayAdapter();

  beforeEach(() => {
    LEGACY_ROUTER_KEYS.clear();
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    consoleSpy.mockRestore();
    vi.restoreAllMocks();
  });

  function getOutput(): string {
    return consoleSpy.mock.calls.map((c) => String(c[0])).join("\n");
  }

  /** display adapter 付きで createMessageHandler を呼ぶヘルパー */
  function createHandler(opts?: Parameters<typeof createMessageHandler>[0]) {
    return createMessageHandler({ display, ...opts });
  }

  function deliveryCapabilities(
    guaranteedHeadTypes: readonly string[],
    connected = true,
  ) {
    return {
      connected,
      effectiveClassifications: connected ? ["eew.forecast"] : [],
      guaranteedHeadTypes: new Set(guaranteedHeadTypes),
      source: guaranteedHeadTypes.length > 0
        ? "contract-and-socket" as const
        : "unknown" as const,
    };
  }

  it("L5 継続中の表示名だけの変更は critical 通知音と OS 通知を再発火しない", () => {
    const playSoundMock = vi.mocked(playSound);
    playSoundMock.mockClear();
    notifyMock.mockClear();
    const { handler } = createHandler();

    handler(vpws50L5Message("大雨特別警報", "2026-08-13T12:00:00+09:00", "1"));
    expect(playSoundMock).toHaveBeenLastCalledWith("critical");
    expect(notifyMock).toHaveBeenCalledTimes(1);
    playSoundMock.mockClear();
    notifyMock.mockClear();

    handler(vpws50L5Message("大雨極端危険情報", "2026-08-13T12:01:00+09:00", "2"));

    expect(playSoundMock).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("内容不変の VPWW55 訂正も一回通知し foundation stats に記録する", () => {
    const { handler, notifier, stats } = createHandler();
    const notifyWeatherSpy = vi.spyOn(notifier, "notifyWeatherWarning");
    const options = {
      headType: "VPWW55" as const,
      publishingOffice: "横浜地方気象台",
    };

    handler(vpws50L5Message(
      "大雨特別警報",
      "2026-08-13T12:00:00+09:00",
      "1",
      options,
    ));
    notifyWeatherSpy.mockClear();

    handler(vpws50L5Message(
      "大雨特別警報",
      "2026-08-13T12:00:00+09:00",
      "1",
      { ...options, infoType: "訂正" },
    ));

    expect(notifyWeatherSpy).toHaveBeenCalledTimes(1);
    expect(notifyWeatherSpy.mock.calls[0]?.[0].infoType).toBe("訂正");
    expect(stats.getSnapshot().foundation.correctionNotified).toBe(1);
  });

  it("内容不変の VPWW57 訂正も stateful weather の通知例外として一回通知する", () => {
    const { handler, notifier, stats } = createHandler();
    const notifyWeatherSpy = vi.spyOn(notifier, "notifyWeatherWarning");
    const options = {
      headType: "VPWW57" as const,
      publishingOffice: "横浜地方気象台",
    };

    handler(vpws50L5Message(
      "高潮特別警報",
      "2026-08-13T12:00:00+09:00",
      "1",
      options,
    ));
    notifyWeatherSpy.mockClear();

    handler(vpws50L5Message(
      "高潮特別警報",
      "2026-08-13T12:00:00+09:00",
      "1",
      { ...options, infoType: "訂正" },
    ));

    expect(notifyWeatherSpy).toHaveBeenCalledTimes(1);
    expect(notifyWeatherSpy.mock.calls[0]?.[0].infoType).toBe("訂正");
    expect(stats.getSnapshot().foundation.correctionNotified).toBe(1);
  });

  describe("EEW ルーティング", () => {
    it("VXSE43 EEW 警報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE43_WARNING_S1);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("緊急地震速報");
    });

    it("capability unknown の VXSE44 EEW 予報は fail-open で表示・通知する", () => {
      const { handler, stats } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE44_S10);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("緊急地震速報");
      expect(stats.getSnapshot().countByType.get("VXSE44")).toBe(1);
    });

    it("切断中の capability は保証集合があっても VXSE44 を fail-open にする", () => {
      const { handler } = createHandler({
        getDeliveryCapabilities: () => deliveryCapabilities(["VXSE45"], false),
      });
      handler(createMockWsDataMessage(FIXTURE_VXSE44_S10));

      expect(getOutput()).toContain("緊急地震速報");
    });

    it("VXSE45 capability がある場合だけ VXSE44 を抑止し理由別 stats を一回記録する", () => {
      const { handler, stats } = createHandler({
        getDeliveryCapabilities: () => deliveryCapabilities(["VXSE45"]),
      });
      handler(createMockWsDataMessage(FIXTURE_VXSE44_S10));

      expect(getOutput()).not.toContain("緊急地震速報");
      const snapshot = stats.getSnapshot();
      expect(snapshot.foundation.vxse44SuppressedByCapability).toBe(1);
      expect(snapshot.foundation.vxse44SuppressedByObservedVxse45).toBe(0);
      expect(
        snapshot.foundationByHeadType.get("VXSE44")
          ?.vxse44SuppressedByCapability,
      ).toBe(1);
    });

    it("実受信 VXSE45 と capability が両方真なら observed 理由だけを記録する", () => {
      const getDeliveryCapabilities = vi.fn(
        () => deliveryCapabilities(["VXSE45"]),
      );
      const { handler, stats } = createHandler({
        getDeliveryCapabilities,
      });
      handler(createMockWsDataMessage(FIXTURE_VXSE45_S1));
      handler(createMockWsDataMessage(FIXTURE_VXSE44_S10));

      const snapshot = stats.getSnapshot();
      expect(snapshot.foundation.vxse44SuppressedByObservedVxse45).toBe(1);
      expect(snapshot.foundation.vxse44SuppressedByCapability).toBe(0);
      expect(getDeliveryCapabilities).not.toHaveBeenCalled();
      expect(
        snapshot.foundationByHeadType.get("VXSE44")
          ?.vxse44SuppressedByObservedVxse45,
      ).toBe(1);
    });

    it("期限切れ VXSE45 は unknown capability の VXSE44 を observed 抑止しない", () => {
      vi.useFakeTimers();
      try {
        notifyMock.mockClear();
        const { handler, stats } = createHandler();
        handler(createMockWsDataMessage(FIXTURE_VXSE45_S1));
        notifyMock.mockClear();

        vi.advanceTimersByTime(10 * 60 * 1000 + 1);
        handler(createMockWsDataMessage(FIXTURE_VXSE44_S10));

        const snapshot = stats.getSnapshot();
        expect(snapshot.countByType.get("VXSE44")).toBe(1);
        expect(snapshot.foundation.vxse44SuppressedByObservedVxse45).toBe(0);
        expect(notifyMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("各 message で capability getter の fresh snapshot を読む", () => {
      const getDeliveryCapabilities = vi.fn()
        .mockReturnValueOnce(deliveryCapabilities([]))
        .mockReturnValueOnce(deliveryCapabilities(["VXSE45"]));
      const { handler, stats } = createHandler({ getDeliveryCapabilities });
      const firstXml = readFixture(FIXTURE_VXSE44_S10);
      const secondXml = firstXml.replace(
        /<EventID>[^<]*<\/EventID>/,
        "<EventID>fresh-capability-second</EventID>",
      );
      handler({
        ...createMockWsDataMessageFromXml(firstXml, "VXSE44"),
        id: "fresh-capability-first",
      });
      handler({
        ...createMockWsDataMessageFromXml(secondXml, "VXSE44"),
        id: "fresh-capability-second",
      });

      expect(getDeliveryCapabilities).toHaveBeenCalledTimes(2);
      expect(stats.getSnapshot().countByType.get("VXSE44")).toBe(1);
      expect(stats.getSnapshot().foundation.vxse44SuppressedByCapability).toBe(1);
    });

    it("transport / semantic replay は suppression metric を二重加算しない", () => {
      const { handler, stats } = createHandler({
        getDeliveryCapabilities: () => deliveryCapabilities(["VXSE45"]),
      });
      const first = createMockWsDataMessage(FIXTURE_VXSE44_S10);
      handler(first);
      handler(first);
      handler({ ...first, id: "vxse44-semantic-replay" });

      const foundation = stats.getSnapshot().foundation;
      expect(foundation.vxse44SuppressedByCapability).toBe(1);
      expect(foundation.transportDuplicate).toBe(1);
      expect(foundation.semanticDuplicate).toBe(1);
    });

    it("VXSE45 EEW 地震動予報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE45_S1);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("緊急地震速報");
    });

    it("fail-open VXSE44 → VXSE45 は EventID ごとに第1報通知を一回へ畳む", () => {
      notifyMock.mockClear();
      const { handler } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VXSE44_S10));
      handler(createMockWsDataMessage(FIXTURE_VXSE45_S1));

      expect(notifyMock).toHaveBeenCalledTimes(1);
    });

    it("VXSE45 → VXSE44 は 45 だけを通知し 44 を observed 抑止する", () => {
      notifyMock.mockClear();
      const { handler } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VXSE45_S1));
      handler(createMockWsDataMessage(FIXTURE_VXSE44_S10));

      expect(notifyMock).toHaveBeenCalledTimes(1);
    });

    it("capability-suppressed VXSE44 → VXSE45 は 45 が第1報通知を得る", () => {
      notifyMock.mockClear();
      const { handler } = createHandler({
        getDeliveryCapabilities: () => deliveryCapabilities(["VXSE45"]),
      });
      handler(createMockWsDataMessage(FIXTURE_VXSE44_S10));
      handler(createMockWsDataMessage(FIXTURE_VXSE45_S1));

      expect(notifyMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["取消", FIXTURE_VXSE45_CANCEL],
      ["最終報", FIXTURE_VXSE45_FINAL],
    ])("capability-suppressed VXSE44 %s は router 経路でも通知・音を出さない", (_label, fixture) => {
      notifyMock.mockClear();
      const playSoundMock = vi.mocked(playSound);
      playSoundMock.mockClear();
      const { handler } = createHandler({
        getDeliveryCapabilities: () => deliveryCapabilities(["VXSE45"]),
      });

      handler(createMockWsDataMessage(fixture, {
        classification: "eew.forecast",
        head: {
          type: "VXSE44",
          author: "気象庁",
          time: new Date().toISOString(),
          test: false,
          xml: true,
        },
      }));

      expect(notifyMock).not.toHaveBeenCalled();
      expect(playSoundMock).not.toHaveBeenCalled();
    });

    it("display lifecycle 専用の終端・復元は display ingest だけを更新する", () => {
      const finalXml = readFixture(FIXTURE_VXSE45_FINAL);
      const activeXml = finalXml
        .replace(/<NextAdvisory>[^<]*<\/NextAdvisory>/, "")
        .replace(/<Serial>[^<]*<\/Serial>/, "<Serial>29</Serial>")
        .replace(
          /<ReportDateTime>[^<]*<\/ReportDateTime>/,
          "<ReportDateTime>2026-01-01T12:00:29+09:00</ReportDateTime>",
        );
      const newerXml = activeXml
        .replace(/<Serial>[^<]*<\/Serial>/, "<Serial>99</Serial>")
        .replace(
          /<ReportDateTime>[^<]*<\/ReportDateTime>/,
          "<ReportDateTime>2026-01-01T12:01:39+09:00</ReportDateTime>",
        );
      let capabilityConfirmed = false;
      const ingest = vi.fn();
      const publishStats = vi.fn();
      const outcomeTap = vi.fn();
      const playSoundMock = vi.mocked(playSound);
      const { handler, stats, summaryTracker } = createHandler({
        getDeliveryCapabilities: () => capabilityConfirmed
          ? deliveryCapabilities(["VXSE45"])
          : deliveryCapabilities([]),
        displaySink: { ingest, publishStats },
        outcomeTaps: [outcomeTap],
      });

      handler(createMockWsDataMessageFromXml(activeXml, "VXSE44"));
      const baselineFoundation = stats.getSnapshot().foundation;
      const baselineTypeCount = stats.getSnapshot().countByType.get("VXSE44");
      const baselineSummary = summaryTracker.getSnapshot();
      capabilityConfirmed = true;
      ingest.mockClear();
      publishStats.mockClear();
      outcomeTap.mockClear();
      notifyMock.mockClear();
      playSoundMock.mockClear();
      consoleSpy.mockClear();

      handler(createMockWsDataMessageFromXml(finalXml, "VXSE44"));
      handler(createMockWsDataMessageFromXml(newerXml, "VXSE44"));

      expect(ingest).toHaveBeenCalledTimes(2);
      expect(ingest.mock.calls[0][0]).toMatchObject({
        domain: "eew",
        type: "VXSE44",
        serial: "30",
        isFinal: true,
      });
      expect(ingest.mock.calls[1][0]).toMatchObject({
        domain: "eew",
        type: "VXSE44",
        serial: "29",
        infoType: "発表",
        reportDateTime: "2026-01-01T12:00:29+09:00",
        eewDisplayRestoreRevision: {
          sourceType: "VXSE44",
          serial: "99",
          isCorrection: false,
        },
      });
      expect(publishStats).not.toHaveBeenCalled();
      expect(outcomeTap).not.toHaveBeenCalled();
      expect(notifyMock).not.toHaveBeenCalled();
      expect(playSoundMock).not.toHaveBeenCalled();
      expect(getOutput()).toBe("");
      expect(summaryTracker.getSnapshot()).toEqual(baselineSummary);
      const after = stats.getSnapshot();
      expect(after.countByType.get("VXSE44")).toBe(baselineTypeCount);
      expect(after.foundation.notified).toBe(baselineFoundation.notified);
      expect(after.foundation.presented).toBe(baselineFoundation.presented);
    });

    it("fail-open VXSE44 後の VXSE43 警報昇格は第1報 signal と独立に通知する", () => {
      notifyMock.mockClear();
      const playSoundMock = vi.mocked(playSound);
      playSoundMock.mockClear();
      const { handler } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VXSE45_S1, {
        head: {
          type: "VXSE44",
          author: "気象庁",
          time: new Date().toISOString(),
          test: false,
          xml: true,
        },
      }));
      handler(createMockWsDataMessage(FIXTURE_VXSE43_WARNING_S1));

      expect(notifyMock).toHaveBeenCalledTimes(2);
      expect(playSoundMock).toHaveBeenCalledTimes(2);
      expect(playSoundMock).toHaveBeenLastCalledWith("critical");
    });

    it("同一 serial の受理済み EEW 訂正は第1報 signal なしでも一回通知する", () => {
      notifyMock.mockClear();
      const { handler, stats } = createHandler();
      const source = readFixture(FIXTURE_VXSE45_S1);
      const correction = source
        .replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")
        .replace(">4.2<", ">4.3<");
      handler({
        ...createMockWsDataMessageFromXml(source, "VXSE45"),
        id: "eew-correction-source",
      });
      handler({
        ...createMockWsDataMessageFromXml(correction, "VXSE45"),
        id: "eew-correction-accepted",
      });

      expect(notifyMock).toHaveBeenCalledTimes(2);
      expect(notifyMock.mock.calls[1][0].title).toContain("訂正");
      expect(stats.getSnapshot().foundation.correctionNotified).toBe(1);
    });

    it("VXSE45 取消報を処理する", () => {
      const { handler } = createHandler();
      // まず初報を送る
      const first = createMockWsDataMessage(FIXTURE_VXSE45_S1);
      handler(first);

      const cancel = createMockWsDataMessage(FIXTURE_VXSE45_CANCEL);
      handler(cancel);

      const output = getOutput();
      expect(output).toContain("取消");
    });
  });

  describe("EEW 最終報", () => {
    it("NextAdvisory 付き電文で最終報テキストが表示される", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE45_FINAL);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("最終報");
    });

    it("NextAdvisory 付き電文でログが '最終報' 理由で閉じられる", async () => {
      const { handler } = createHandler();
      appendFileMock.mockClear();

      const msg = createMockWsDataMessage(FIXTURE_VXSE45_FINAL);
      handler(msg);

      // 非同期書き込みが完了するのを待つ
      await vi.waitFor(() => {
        const calls = appendFileMock.mock.calls.map((c: unknown[]) => String(c[1]));
        const hasCloseCall = calls.some((text: string) => text.includes("記録終了 (最終報)"));
        expect(hasCloseCall).toBe(true);
      });
    });
  });

  describe("EEW 重複報スキップ", () => {
    it("同一 EventID・同一 Serial の重複報をスキップする", () => {
      const { handler } = createHandler();

      const msg1 = createMockWsDataMessage(FIXTURE_VXSE43_WARNING_S1);
      handler(msg1);
      const firstCallCount = consoleSpy.mock.calls.length;

      // 同一メッセージを再送信
      const msg2 = createMockWsDataMessage(FIXTURE_VXSE43_WARNING_S1);
      handler(msg2);
      const secondCallCount = consoleSpy.mock.calls.length;

      // 重複報はスキップされるので追加の console.log がない
      expect(secondCallCount).toBe(firstCallCount);
    });

    it("同一 EventID でも異なる Serial は処理する", () => {
      const { handler } = createHandler();

      const msg1 = createMockWsDataMessage(FIXTURE_VXSE43_WARNING_S1);
      handler(msg1);
      const firstCallCount = consoleSpy.mock.calls.length;

      const msg2 = createMockWsDataMessage(FIXTURE_VXSE43_WARNING_S2);
      handler(msg2);
      const secondCallCount = consoleSpy.mock.calls.length;

      // 異なる Serial なので追加表示される
      expect(secondCallCount).toBeGreaterThan(firstCallCount);
    });
  });

  describe("地震情報ルーティング", () => {
    it("VXSE51 震度速報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE51_SHINDO);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("震度速報");
    });

    it("VXSE51 取消報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE51_CANCEL);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("取消");
    });

    it("VXSE52 震源に関する情報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE52_HYPO_1);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("駿河湾");
    });

    it("VXSE53 震源・震度情報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE53_ENCHI);
      handler(msg);

      const output = getOutput();
      // XMLから解析されたタイトルまたは震源名が含まれる
      expect(output).toContain("南太平洋");
    });

    it("VXSE61 震源要素更新を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE61_1);
      handler(msg);

      const output = getOutput();
      // VXSE61 は地震情報パスでルーティング
      expect(output.length).toBeGreaterThan(0);
    });
  });

  describe("表示パイプライン stats 配線", () => {
    it("record → ingest → publishStats の順で呼ばれ、publishStats の todayQuakeCount が当該イベントを反映する", () => {
      const callOrder: string[] = [];
      const ingest = vi.fn(() => callOrder.push("ingest"));
      const publishStats = vi.fn((_stats: DisplayStatsV1) => {
        callOrder.push("publishStats");
      });
      const { handler } = createHandler({ displaySink: { ingest, publishStats } });

      const msg = createMockWsDataMessage(FIXTURE_VXSE51_SHINDO);
      handler(msg);

      expect(callOrder).toEqual(["ingest", "publishStats"]);
      expect(publishStats).toHaveBeenCalledTimes(1);
      const stats = publishStats.mock.calls[0]![0];
      expect(stats.todayQuakeCount).toBeGreaterThanOrEqual(1);
      expect(stats.todayMaxIntRank).not.toBeNull();
    });

    it("JST 日またぎで totalReceived が todayQuakeCount と同じ暦日基準でリセットされる (Codex R: buildDisplayStats の now 一貫性)", () => {
      vi.useFakeTimers();
      try {
        // JST 2025-01-01 23:59 (UTC 14:59)
        vi.setSystemTime(new Date("2025-01-01T14:59:00Z"));
        const publishStats = vi.fn();
        const { handler } = createHandler({ displaySink: { ingest: vi.fn(), publishStats } });

        handler(createMockWsDataMessage(FIXTURE_VXSE51_SHINDO));
        const beforeSnap = publishStats.mock.calls[0][0];
        expect(beforeSnap.totalReceived).toBeGreaterThanOrEqual(1);
        expect(beforeSnap.todayQuakeCount).toBeGreaterThanOrEqual(1);

        // JST 2025-01-02 00:01 (UTC 15:01) へ進める (日またぎ)
        vi.setSystemTime(new Date("2025-01-01T15:01:00Z"));
        handler(createMockWsDataMessage(FIXTURE_VXSE51_SHINDO));
        const afterSnap = publishStats.mock.calls[publishStats.mock.calls.length - 1][0];

        // 日をまたいだので、totalReceived (TelegramStats) と todayQuakeCount (DailyQuakeCounter)
        // はどちらも当日分のみを反映し、揃って新規1件になる
        expect(afterSnap.totalReceived).toBe(1);
        expect(afterSnap.todayQuakeCount).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("DisplayStats に persistence salvage の blocked/recovered/pending 3 指標を載せる", () => {
      const result = createHandler({
        getPersistenceSalvageDiagnostics: () => ({
          persistenceSalvageBackupBlocked: 2,
          persistenceSalvageBackupRecovered: 3,
          pendingSources: 4,
        }),
      });

      expect(result.buildDisplayStats()).toMatchObject({
        persistenceSalvageBackupBlocked: 2,
        persistenceSalvageBackupRecovered: 3,
        persistenceSalvageBackupPendingSources: 4,
      });
    });
  });

  describe("テキスト系ルーティング", () => {
    it("VXSE56 地震活動情報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE56_ACTIVITY_1);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("伊豆東部");
    });

    it("VXSE60 地震回数情報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE60_1);
      handler(msg);

      const output = getOutput();
      expect(output.length).toBeGreaterThan(0);
    });
  });

  describe("津波情報ルーティング", () => {
    it("VTSE41 津波警報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VTSE41_WARN);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("津波");
    });

    it("VTSE41 受信で tsunamiState が更新される", () => {
      const { handler, tsunamiState } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VTSE41_WARN);
      handler(msg);

      // VTSE41 の警報レベルが設定される
      expect(tsunamiState.getLevel()).not.toBeNull();
    });

    it("VTSE41 取消報で tsunamiState がクリアされる", () => {
      const { handler, tsunamiState } = createHandler();
      // まず警報
      handler(createMockWsDataMessage(FIXTURE_VTSE41_WARN));
      expect(tsunamiState.getLevel()).not.toBeNull();

      // 取消
      handler(cancellationForWarning());
      expect(tsunamiState.getLevel()).toBeNull();
    });

    it("VTSE51 では tsunamiState が更新されない", () => {
      const { handler, tsunamiState } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VTSE51_INFO));
      expect(tsunamiState.getLevel()).toBeNull();
    });

    it("createMessageHandler() が tsunamiState を返す", () => {
      const result = createHandler();
      expect(result.tsunamiState).toBeDefined();
    });

    it("VTSE41 取消報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VTSE41_CANCEL);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("取消");
    });

    it("別 Event が残る VTSE41 取消は取消通知・音・ticker を保ち、display payload は残存 aggregate にする", () => {
      const tsunamiState = new TsunamiStateHolder();
      const parsed = parseTsunamiTelegram(createMockWsDataMessage(FIXTURE_VTSE41_WARN));
      expect(parsed).not.toBeNull();
      if (parsed == null) return;
      tsunamiState.applyAccepted({
        ...parsed,
        meta: createTelegramMeta({
          messageId: "preloaded-event-b",
          eventId: "event-b",
          type: "VTSE41",
          reportDateTime: "2025-02-06T11:00:00+09:00",
          serial: null,
          infoType: "発表",
          receivedAtMs: Date.parse("2025-02-06T11:00:01+09:00"),
          status: "通常",
          isTest: false,
        }),
      });
      const ingest = vi.fn();
      vi.mocked(playSound).mockClear();
      const { handler } = createHandler({
        tsunamiState,
        displaySink: { ingest, publishStats: vi.fn() },
      });

      handler(cancellationForWarning());

      expect(notifyMock).toHaveBeenCalledTimes(1);
      expect(notifyMock.mock.calls[0][0]).toMatchObject({ title: expect.stringContaining("取消") });
      expect(playSound).toHaveBeenCalledWith("cancel");
      expect(ingest).toHaveBeenCalledTimes(1);
      const event = ingest.mock.calls[0][0];
      expect(event).toMatchObject({ domain: "tsunami", isCancellation: true });
      const dto = projectDisplayEvent(event, "津波取消");
      expect(dto.tickerSentence).toBe("津波情報は取り消されました。");
      expect(dto.emergency).toMatchObject({ kind: "tsunami", level: "majorWarning" });
    });

    it("VTSE51 津波情報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VTSE51_INFO);
      handler(msg);

      const output = getOutput();
      expect(output).toContain("津波");
    });

    it("VTSE52 沖合津波情報を処理する", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VTSE52_OFFSHORE);
      handler(msg);

      const output = getOutput();
      expect(output.length).toBeGreaterThan(0);
    });

    it("同一 revision の津波訂正を一度だけ通知し foundation stats に記録する", () => {
      const { handler, stats } = createHandler();
      const source = readFixture(FIXTURE_VTSE41_WARN);
      const correctionXml = source
        .replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>")
        .replace("津波警報を発表しました", "津波警報を訂正しました");
      expect(correctionXml).not.toBe(source);

      handler(createMockWsDataMessage(FIXTURE_VTSE41_WARN));
      handler(createMockWsDataMessageFromXml(correctionXml, "VTSE41"));
      handler(createMockWsDataMessageFromXml(correctionXml, "VTSE41"));

      expect(notifyMock).toHaveBeenCalledTimes(2);
      const correction = notifyMock.mock.calls[1][0] as { title: string; message: string };
      expect(correction.title).toContain("訂正");
      expect(correction.message).toContain("訂正:");
      expect(stats.getSnapshot().foundation).toMatchObject({
        correctionReplaced: 1,
        correctionNotified: 1,
        notified: 2,
        presented: 2,
        transportDuplicate: 1,
      });
    });
  });

  describe("火山 foundation 前処理", () => {
    it("実 VFVO51 の数値レベルを火山コード subject で gate し、別 transport ID の再送を抑止する", () => {
      const revisionGate = new TelegramRevisionGate();
      const { handler, notifier, volcanoState } = createHandler({ revisionGate });
      const notify = vi.spyOn(notifier, "notifyVolcano");
      const first = createMockWsDataMessage(FIXTURE_VFVO51_NORMAL);
      handler(first);
      handler({ ...first, id: `${first.id}-replay`, meta: undefined });

      expect(revisionGate.exportDurableEntries()).toEqual([
        expect.objectContaining({
          domain: "volcano",
          revisionFamily: "volcanoAlert",
          stateSubjectKey: "volcano:alert:350",
        }),
      ]);
      expect(volcanoState.getEntry("350")).toMatchObject({ alertLevel: 2, alertLevelCode: "12" });
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it("同一 messageId の VFVO50 を transport 層で一回だけ処理する", () => {
      const { handler, notifier, stats } = createHandler();
      const notify = vi.spyOn(notifier, "notifyVolcano");
      const msg = createMockWsDataMessage(FIXTURE_VFVO50_ALERT_LV3);
      handler(msg);
      handler(msg);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(stats.getSnapshot().foundation).toMatchObject({
        received: 2,
        transportDuplicate: 1,
      });
    });

    it("invalid ReportDateTime は診断だけを表示して火山 state・通知を変更しない", () => {
      const diagnostic = vi.spyOn(display, "displayTelegramDiagnostic");
      const { handler, notifier, volcanoState, stats } = createHandler();
      const notify = vi.spyOn(notifier, "notifyVolcano");
      const xml = readFixture(FIXTURE_VFVO50_ALERT_LV3)
        .replace(/<ReportDateTime>[^<]+<\/ReportDateTime>/, "<ReportDateTime>invalid</ReportDateTime>");
      handler(createMockWsDataMessageFromXml(xml, "VFVO50"));
      expect(diagnostic).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();
      expect(volcanoState.size()).toBe(0);
      expect(stats.getSnapshot().foundation.invalidDateDiagnosed).toBe(1);
    });

    it("15 分超未来の火山報も診断だけに分離する", () => {
      const diagnostic = vi.spyOn(display, "displayTelegramDiagnostic");
      const { handler, notifier, volcanoState, stats } = createHandler();
      const notify = vi.spyOn(notifier, "notifyVolcano");
      const future = new Date(Date.now() + 16 * 60_000).toISOString();
      const xml = readFixture(FIXTURE_VFVO50_ALERT_LV3)
        .replace(/<ReportDateTime>[^<]+<\/ReportDateTime>/, `<ReportDateTime>${future}</ReportDateTime>`);
      handler(createMockWsDataMessageFromXml(xml, "VFVO50"));
      expect(diagnostic).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();
      expect(volcanoState.size()).toBe(0);
      expect(stats.getSnapshot().foundation.futureDateDiagnosed).toBe(1);
    });

    it("同一 revision の火山訂正を一回だけ通知し「訂正」を明示する", () => {
      const { handler, stats } = createHandler();
      const source = readFixture(FIXTURE_VFVO50_ALERT_LV3);
      const correction = source.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>");
      handler(createMockWsDataMessage(FIXTURE_VFVO50_ALERT_LV3));
      handler(createMockWsDataMessageFromXml(correction, "VFVO50"));
      handler(createMockWsDataMessageFromXml(correction, "VFVO50"));
      expect(notifyMock).toHaveBeenCalledTimes(2);
      const correctionNotice = notifyMock.mock.calls[1][0] as { title: string; message: string };
      expect(correctionNotice.title).toContain("訂正");
      expect(correctionNotice.message).toContain("訂正:");
      expect(stats.getSnapshot().foundation).toMatchObject({
        correctionReplaced: 1,
        correctionNotified: 1,
        transportDuplicate: 1,
      });
    });
  });

  describe("VFVO53 アグリゲータ統合", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("VFVO53 はバッファリングされ、即時表示されない", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VFVO53_ASH_REGULAR);
      handler(msg);

      // aggregator がバッファリングするため、quiet window 前は表示されない
      const output = getOutput();
      expect(output).not.toContain("降灰予報");
    });

    it("VFVO53 は quiet window 後に表示される", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VFVO53_ASH_REGULAR);
      handler(msg);

      vi.advanceTimersByTime(8_000);

      const output = getOutput();
      expect(output).toContain("降灰予報");
      expect(output).toContain("桜島");
    });

    it("flushAndDisposeVolcanoBuffer でバッファ内の VFVO53 が表示される", () => {
      const { handler, flushAndDisposeVolcanoBuffer } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VFVO53_ASH_REGULAR);
      handler(msg);

      // タイマー待ちなしでも flushAndDispose で強制 flush
      flushAndDisposeVolcanoBuffer();

      const output = getOutput();
      expect(output).toContain("降灰予報");
      expect(output).toContain("桜島");
    });

    it("VFVO54 割り込みで VFVO53 バッファが flush され、VFVO54 も表示される", () => {
      const { handler } = createHandler();

      // VFVO53 をバッファリング
      handler(createMockWsDataMessage(FIXTURE_VFVO53_ASH_REGULAR));
      expect(getOutput()).not.toContain("降灰予報");

      // VFVO54 割り込み → バッファ flush + VFVO54 即時表示
      handler(createMockWsDataMessage(FIXTURE_VFVO54_ASH_RAPID));

      const output = getOutput();
      // VFVO53 の flush 分 (通知なし flush だが表示はされる)
      expect(output).toContain("降灰予報（定時）");
      // VFVO54 の即時表示分
      expect(output).toContain("降灰予報（速報）");
    });

    it("VFVO54 割り込み時、flush された VFVO53 の通知は抑制される", () => {
      const { handler, notifier } = createHandler();
      const volcanoSpy = vi.spyOn(notifier, "notifyVolcano");
      const batchSpy = vi.spyOn(notifier, "notifyVolcanoBatch");

      // VFVO53 をバッファリング
      handler(createMockWsDataMessage(FIXTURE_VFVO53_ASH_REGULAR));

      // VFVO54 割り込み
      handler(createMockWsDataMessage(FIXTURE_VFVO54_ASH_RAPID));

      // flush された VFVO53 は notify: false なので notifyVolcano が呼ばれない
      // VFVO54 は直接委譲なので notifyVolcano が1回呼ばれる
      const volcanoInfoArgs = volcanoSpy.mock.calls.map((c) => c[0]);
      expect(volcanoInfoArgs).toHaveLength(1);
      expect(volcanoInfoArgs[0].type).toBe("VFVO54");

      // バッチ通知は呼ばれない (1件なので emitSingle 経由)
      expect(batchSpy).not.toHaveBeenCalled();
    });
  });

  describe("フォールバック", () => {
    it("非 XML メッセージはヘッダ表示する", () => {
      const { handler } = createHandler();
      const msg: WsDataMessage = {
        type: "data",
        version: "2.0",
        classification: "telegram.earthquake",
        id: "test-id-001",
        passing: [],
        head: {
          type: "UNKNOWN",
          author: "テスト",
          time: new Date().toISOString(),
          test: false,
          xml: false,
        },
        format: null,
        compression: null,
        encoding: null,
        body: "raw text data",
      };

      handler(msg);

      const output = getOutput();
      // displayRawHeader が呼ばれる
      expect(output.length).toBeGreaterThan(0);
    });

    it("未知の classification の XML メッセージはフォールバック表示", () => {
      const { handler } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE53_ENCHI, {
        classification: "unknown.type",
        head: {
          type: "ZZZZ99",
          author: "テスト",
          time: new Date().toISOString(),
          test: false,
          xml: true,
        },
      });

      handler(msg);

      const output = getOutput();
      expect(output.length).toBeGreaterThan(0);
    });

    it("既知 volcano type の parse failure だけを raw fallback へ渡す", () => {
      const tap = vi.fn();
      const { handler } = createHandler({ outcomeTaps: [tap] });
      const msg: WsDataMessage = {
        type: "data",
        version: "2.0",
        classification: "telegram.volcano",
        id: "volcano-parse-failure",
        passing: [],
        head: {
          type: "VFVO54",
          author: "気象庁",
          time: new Date().toISOString(),
          test: false,
          xml: true,
        },
        format: "xml",
        compression: null,
        encoding: "utf-8",
        body: "not-valid-volcano-xml",
      };

      handler(msg);

      expect(tap).toHaveBeenCalledTimes(1);
      expect(tap.mock.calls[0][0]).toMatchObject({ domain: "raw", headType: "VFVO54" });
      expect(getOutput().length).toBeGreaterThan(0);
    });

    it("broad volcano route の未登録 head.type は警告後 raw fallback へ渡す", () => {
      const tap = vi.fn();
      const { handler, stats } = createHandler({ outcomeTaps: [tap] });
      const msg = createMockWsDataMessage(FIXTURE_VFVO54_ASH_RAPID, {
        head: {
          type: "VFVO99",
          author: "気象庁",
          time: new Date().toISOString(),
          test: false,
          xml: true,
        },
      });

      handler(msg);

      expect(tap).toHaveBeenCalledTimes(1);
      expect(tap.mock.calls[0][0]).toMatchObject({ domain: "raw", headType: "VFVO99" });
      expect(stats.getSnapshot().categoryByType.get("VFVO99")).toBe("other");
      expect(getOutput().length).toBeGreaterThan(0);
    });

    it("volcano semantic duplicate は raw fallback として再表示しない", () => {
      const tap = vi.fn();
      const { handler, stats } = createHandler({ outcomeTaps: [tap] });
      const xml = readFixture(FIXTURE_VFVO54_ASH_RAPID);

      handler(createMockWsDataMessageFromXml(xml, "VFVO54"));
      handler(createMockWsDataMessageFromXml(`${xml}\n`, "VFVO54"));

      expect(tap).toHaveBeenCalledTimes(1);
      expect(tap.mock.calls[0][0]).toMatchObject({ domain: "volcano", headType: "VFVO54" });
      expect(stats.getSnapshot().foundation.semanticDuplicate).toBeGreaterThanOrEqual(1);
    });
  });

  describe("統計記録 (TelegramStats)", () => {
    it("地震電文を統計に記録する", () => {
      const { handler, stats } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE53_ENCHI);
      handler(msg);

      const snap = stats.getSnapshot();
      expect(snap.countByType.get("VXSE53")).toBe(1);
      expect(snap.categoryByType.get("VXSE53")).toBe("earthquake");
    });

    it("EEW 重複報は統計に含まれない", () => {
      const { handler, stats } = createHandler();
      const msg1 = createMockWsDataMessage(FIXTURE_VXSE45_S1);
      const msg2 = createMockWsDataMessage(FIXTURE_VXSE45_S1);
      handler(msg1);
      handler(msg2);

      const snap = stats.getSnapshot();
      expect(snap.countByType.get("VXSE45")).toBe(1);
    });

    it("非 XML メッセージは統計に含まれない", () => {
      const { handler, stats } = createHandler();
      const msg: WsDataMessage = {
        type: "data",
        version: "2.0",
        classification: "telegram.earthquake",
        id: "test-non-xml",
        passing: [],
        head: { type: "VXSE53", author: "気象庁", time: new Date().toISOString(), test: false, xml: false },
        format: null,
        compression: null,
        encoding: null,
        body: "not-xml",
      };
      handler(msg);

      const snap = stats.getSnapshot();
      expect(snap.totalCount).toBe(0);
    });

    it("EEW パース失敗は統計に含まれない", () => {
      const { handler, stats } = createHandler();
      // xml: true だが body が壊れた EEW 電文 → parseEewTelegram が null を返す
      const msg: WsDataMessage = {
        type: "data",
        version: "2.0",
        classification: "eew.forecast",
        id: "test-eew-parse-fail",
        passing: [],
        head: { type: "VXSE45", author: "気象庁", time: new Date().toISOString(), test: false, xml: true },
        format: "xml",
        compression: null,
        encoding: "utf-8",
        body: "not-valid-eew-xml",
      };
      handler(msg);

      const snap = stats.getSnapshot();
      expect(snap.totalCount).toBe(0);
    });

    it("非 EEW パース失敗 (フォールバック表示) は統計に含まれる", () => {
      const { handler, stats } = createHandler();
      // xml: true だが body が壊れた地震電文 → parseEarthquakeTelegram が null → displayRawHeader
      // ただし stats.record() はルーティング時点で呼ばれるのでカウントされる
      const msg: WsDataMessage = {
        type: "data",
        version: "2.0",
        classification: "telegram.earthquake",
        id: "test-eq-parse-fail",
        passing: [],
        head: { type: "VXSE53", author: "気象庁", time: new Date().toISOString(), test: false, xml: true },
        format: "xml",
        compression: null,
        encoding: "utf-8",
        body: "not-valid-earthquake-xml",
      };
      handler(msg);

      const snap = stats.getSnapshot();
      expect(snap.countByType.get("VXSE53")).toBe(1);
      expect(snap.categoryByType.get("VXSE53")).toBe("earthquake");
    });

    it("テスト電文は通常電文と同様にカウントされる", () => {
      const { handler, stats } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE53_ENCHI, {
        head: { type: "VXSE53", author: "気象庁", time: new Date().toISOString(), test: true, xml: true },
      });
      handler(msg);

      const snap = stats.getSnapshot();
      expect(snap.countByType.get("VXSE53")).toBe(1);
    });
  });

  describe("気象解説情報 ルーティング", () => {
    it("VPZJ51 を全般気象解説情報として処理する", () => {
      const { handler } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VPZJ51_SENJOU));
      expect(getOutput()).toContain("全般気象解説情報");
    });

    it("VPFJ51 を府県気象解説情報として処理する", () => {
      const { handler } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VPFJ51_KANTO));
      expect(getOutput()).toContain("府県気象解説情報");
    });

    it("VMCJ53 (telegram.weather) は weatherExplanation ルートに分類される", () => {
      const { handler, stats } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VMCJ53_OSHIO));

      // weatherExplanation ルートで処理され、raw フォールバックに落ちない
      const snap = stats.getSnapshot();
      expect(snap.categoryByType.get("VMCJ53")).toBe("weatherExplanation");
      expect(getOutput()).toContain("大潮");
    });

    it("VMCJ54 (telegram.weather) は weatherExplanation ルートに分類される", () => {
      const { handler, stats } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VMCJ54_OSHIO));

      const snap = stats.getSnapshot();
      expect(snap.categoryByType.get("VMCJ54")).toBe("weatherExplanation");
      expect(getOutput()).toContain("大潮");
    });

    it("VMCJ55 (telegram.weather) は weatherExplanation ルートに分類される", () => {
      const { handler, stats } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VMCJ55_FUKUSHINDO));

      const snap = stats.getSnapshot();
      expect(snap.categoryByType.get("VMCJ55")).toBe("weatherExplanation");
      expect(getOutput()).toContain("副振動");
    });
  });

  describe("天候情報 ルーティング", () => {
    it("VPCI50 (telegram.weather) は climateInfo ルートに分類される", () => {
      const { handler, stats } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VPCI50_KANTO_TSUYU));

      // climateInfo ルートで処理され、統計カテゴリも climateInfo になる
      const snap = stats.getSnapshot();
      expect(snap.categoryByType.get("VPCI50")).toBe("climateInfo");
      // raw フォールバックではなくパース済み表示が出る (タイトル由来の地域名)
      expect(getOutput()).toContain("関東甲信");
    });
  });

  describe("熱中症警戒アラート ルーティング", () => {
    it("VPFT50 (telegram.weather) は heatAlert ルートに分類され raw に落ちない", () => {
      const { handler, stats } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VPFT50_SAITAMA));

      // heatAlert ルートで処理され、統計カテゴリも heatAlert になる
      const snap = stats.getSnapshot();
      expect(snap.categoryByType.get("VPFT50")).toBe("heatAlert");
      // raw フォールバックではなくパース済み表示が出る (タイトル由来の対象府県名)
      expect(getOutput()).toContain("埼玉県");
    });
  });

  describe("台風解析・予報情報 ルーティング", () => {
    it("VPTW60/61/62 (telegram.weather、台風 3 つの同時発生) は typhoonAnalysis ルートに分類される", () => {
      const { handler, stats } = createHandler();
      handler(createMockWsDataMessage(FIXTURE_VPTW60_2020));

      const snap = stats.getSnapshot();
      expect(snap.categoryByType.get("VPTW60")).toBe("typhoonAnalysis");
      expect(getOutput()).toContain("台風解析・予報情報");
    });

    it("台風ごとに逐次割当される VPTA50-55 / VPTW60-65 はすべて台風ルートに分類される", () => {
      const cases = [
        { headType: "VPTA51", fixture: FIXTURE_VPTA50_DAMREY, category: "typhoonProbability" },
        { headType: "VPTA55", fixture: FIXTURE_VPTA50_DAMREY, category: "typhoonProbability" },
        { headType: "VPTW63", fixture: FIXTURE_VPTW60_2020, category: "typhoonAnalysis" },
        { headType: "VPTW65", fixture: FIXTURE_VPTW60_2020, category: "typhoonAnalysis" },
      ];
      // 同じ fixture 本文は router の重複判定で統計前に落ちるので、報ごとに handler を分ける
      for (const { headType, fixture, category } of cases) {
        consoleSpy.mockClear();
        const { handler, stats } = createHandler({
          // VPTA の durable 保存は monitor が担う。ここでは分類だけを見るので保存は予約扱いにする
          onVptaAdmissionCompletion: (completion) => completion.durableChanged
            ? { kind: "scheduled", receipt: { kind: "scheduled", seq: 1 } }
            : { kind: "notRequired" },
          withStandbyDurableNotificationsSuppressed: (callback) => callback(),
        });
        handler(createMockWsDataMessageFromXml(readFixture(fixture), headType));
        expect(stats.getSnapshot().categoryByType.get(headType), headType).toBe(category);
        // raw fallback の見出し (displayRawHeader) ではなく台風の formatter で表示されたこと
        expect(getOutput(), headType).not.toContain("電文受信: ");
      }
    });

    it("通常報→同一 revision 訂正→同一訂正 replay は router 境界で二回だけ通知する", () => {
      const { handler, notifier } = createHandler();
      notifier.toggleCategory("typhoonAnalysis");
      const source = readFixture(FIXTURE_VPTW60_2020);
      const correction = source.replace("<InfoType>発表</InfoType>", "<InfoType>訂正</InfoType>");
      expect(correction).not.toBe(source);

      handler(createMockWsDataMessage(FIXTURE_VPTW60_2020));
      handler(createMockWsDataMessageFromXml(correction, "VPTW60"));
      handler(createMockWsDataMessageFromXml(correction, "VPTW60"));

      expect(notifyMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("配信終了予定電文の無視", () => {
    // 配信終了予定 + 既存表示と内容が重複するため、受信しても
    // Ignore these telegrams across display, notification, and statistics.
    // ルート定義の真実源 (route-catalog) から取り込み、2 箇所同期を解消する。
    const IGNORED_HEAD_TYPES = ROUTE_CATALOG_IGNORED_HEAD_TYPES;

    function makeWeatherMsg(headType: string): WsDataMessage {
      return {
        type: "data",
        version: "2.0",
        classification: "telegram.weather",
        id: `test-ignored-${headType}`,
        passing: [],
        head: { type: headType, author: "気象庁", time: new Date().toISOString(), test: false, xml: true },
        format: "xml",
        compression: null,
        encoding: "utf-8",
        body: "<Report>ignored telegram body</Report>",
      };
    }

    it.each(IGNORED_HEAD_TYPES)("%s は受信しても表示されない（フォールバックも出ない）", (headType) => {
      const { handler } = createHandler();
      handler(makeWeatherMsg(headType));
      expect(getOutput()).toBe("");
    });

    it.each(IGNORED_HEAD_TYPES)("%s は統計に記録されない", (headType) => {
      const { handler, stats } = createHandler();
      handler(makeWeatherMsg(headType));
      expect(stats.getSnapshot().totalCount).toBe(0);
    });

    // 津波の経路は VTSE の前方一致なので、実際に届く区分でも先に無視されることを見る
    it.each(["VTSE42", "VTSE53"])("%s は telegram.earthquake で届いても表示・統計に出ない", (headType) => {
      const { handler, stats } = createHandler();
      handler({ ...makeWeatherMsg(headType), classification: "telegram.earthquake" });
      expect(getOutput()).toBe("");
      expect(stats.getSnapshot().totalCount).toBe(0);
    });

  });

  describe("routeTaps (汎用購読点)", () => {
    /** telegram.weather の任意 head.type で最小 XML メッセージを作る */
    function makeWeatherMsg(headType: string): WsDataMessage {
      return {
        type: "data",
        version: "2.0",
        classification: "telegram.weather",
        id: `test-tap-${headType}`,
        passing: [],
        head: { type: headType, author: "気象庁", time: new Date().toISOString(), test: false, xml: true },
        format: "xml",
        compression: null,
        encoding: "utf-8",
        body: "<Report>tap telegram body</Report>",
      };
    }

    it("分類済み電文で route と message 付きで呼ばれる", () => {
      const tap = vi.fn();
      const { handler } = createHandler({ routeTaps: [tap] });
      const msg = createMockWsDataMessage(FIXTURE_VXSE51_SHINDO);
      handler(msg);

      expect(tap).toHaveBeenCalledTimes(1);
      const event = tap.mock.calls[0][0];
      expect(event.route).toBe("earthquake");
      expect(event.message).not.toBe(msg);
      expect(event.message).toStrictEqual(msg);
      expect(Object.isFrozen(event.message)).toBe(true);
      expect(Object.isFrozen(event.message.meta)).toBe(true);
    });

    it("ignore 対象の電文でも tap は呼ばれる (route === 'ignore')", () => {
      const tap = vi.fn();
      const { handler } = createHandler({ routeTaps: [tap] });
      // VPWW53 は IGNORED_HEAD_TYPES → ignore 早期 return するが、tap はその前に呼ばれる
      handler(makeWeatherMsg("VPWW53"));

      expect(tap).toHaveBeenCalledTimes(1);
      expect(tap.mock.calls[0][0].route).toBe("ignore");
    });

    it("tap 内で throw しても本体処理が正常継続する", () => {
      const throwing = vi.fn(() => {
        throw new Error("tap boom");
      });
      const following = vi.fn();
      const { handler, stats } = createHandler({ routeTaps: [throwing, following] });
      const msg = createMockWsDataMessage(FIXTURE_VXSE53_ENCHI);
      handler(msg);

      // 例外を投げた tap の後続 tap も呼ばれる
      expect(throwing).toHaveBeenCalledTimes(1);
      expect(following).toHaveBeenCalledTimes(1);
      // 本体処理 (表示・統計) が正常継続する
      expect(getOutput()).toContain("南太平洋");
      expect(stats.getSnapshot().countByType.get("VXSE53")).toBe(1);
    });

    it("tap が Error 以外 (null) を throw しても本体処理が正常継続する", () => {
      const throwingNull = vi.fn(() => {
        // eslint 的には行儀が悪いが、listener 実装の事故を模す
        throw null;
      });
      const following = vi.fn();
      const { handler, stats } = createHandler({ routeTaps: [throwingNull, following] });
      const msg = createMockWsDataMessage(FIXTURE_VXSE53_ENCHI);
      handler(msg);

      expect(throwingNull).toHaveBeenCalledTimes(1);
      expect(following).toHaveBeenCalledTimes(1);
      expect(stats.getSnapshot().countByType.get("VXSE53")).toBe(1);
    });

    it("routeTaps 未指定なら従来と完全同一挙動 (表示・統計に影響なし)", () => {
      const { handler, stats } = createHandler();
      const msg = createMockWsDataMessage(FIXTURE_VXSE51_SHINDO);
      handler(msg);

      expect(getOutput()).toContain("震度速報");
      expect(stats.getSnapshot().countByType.get("VXSE51")).toBe(1);
    });
  });

  describe("outcomeTaps (処理済み outcome の汎用購読点)", () => {
    it("線形ルートの outcome が渡る (domain と headType を観測できる)", () => {
      const tap = vi.fn();
      const { handler } = createHandler({ outcomeTaps: [tap] });
      handler(createMockWsDataMessage(FIXTURE_VXSE53_ENCHI));

      expect(tap).toHaveBeenCalledTimes(1);
      const outcome = tap.mock.calls[0][0];
      expect(outcome.domain).toBe("earthquake");
      expect(outcome.headType).toBe("VXSE53");
    });

    it("火山ルート (VolcanoRouteHandler 経由) の outcome も渡る", () => {
      const tap = vi.fn();
      const { handler } = createHandler({ outcomeTaps: [tap] });
      handler(createMockWsDataMessage(FIXTURE_VFVO54_ASH_RAPID));

      expect(tap).toHaveBeenCalledTimes(1);
      expect(tap.mock.calls[0][0].domain).toBe("volcano");
    });

    it("suppressed で outcome が生成されない電文では呼ばれない (EEW 重複報)", () => {
      const tap = vi.fn();
      const { handler } = createHandler({ outcomeTaps: [tap] });
      handler(createMockWsDataMessage(FIXTURE_VXSE43_WARNING_S1));
      expect(tap).toHaveBeenCalledTimes(1);

      // 同一 EventID・同一 Serial の重複報 → processMessage が null → tap は増えない
      handler(createMockWsDataMessage(FIXTURE_VXSE43_WARNING_S1));
      expect(tap).toHaveBeenCalledTimes(1);
    });

    it("tap 内で throw しても本体処理 (表示・統計) が正常継続する", () => {
      const throwing = vi.fn(() => {
        throw new Error("outcome tap boom");
      });
      const { handler, stats } = createHandler({ outcomeTaps: [throwing] });
      handler(createMockWsDataMessage(FIXTURE_VXSE53_ENCHI));

      expect(throwing).toHaveBeenCalledTimes(1);
      expect(getOutput()).toContain("南太平洋");
      expect(stats.getSnapshot().countByType.get("VXSE53")).toBe(1);
    });
  });

  describe("Phase 6B unit 4 router integration", () => {
    it("production空ruleはadmission statsだけ即時記録し60,001ms後にunknown通知なしで一回releaseする", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const outcomes: unknown[] = [];
      const { handler, stats } = createHandler({ outcomeTaps: [(outcome) => outcomes.push(outcome)] });

      handler(makeLegacyRouterMessage({ id: "production-source", eventId: "PRODUCTION" }));
      let snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.countByType.get("VPOA50")).toBe(1);
      expect(snapshot.foundation.legacySourceArrivedFirst).toBe(1);
      expect(snapshot.foundation.presented).toBe(0);
      expect(snapshot.foundation.notified).toBe(0);
      expect(outcomes).toHaveLength(0);
      expect(notifyMock).not.toHaveBeenCalled();

      vi.advanceTimersByTime(60_000);
      expect(outcomes).toHaveLength(0);
      vi.advanceTimersByTime(1);
      snapshot = stats.getSnapshot(Date.now());
      expect(outcomes).toHaveLength(1);
      expect(snapshot.countByType.get("VPOA50")).toBe(1);
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(1);
      expect(snapshot.foundation.legacySeverityUnknownNotificationSuppressed).toBe(1);
      expect(snapshot.foundation.legacyAmbiguousDisplayed).toBe(0);
      expect(snapshot.foundation.presented).toBe(1);
      expect(snapshot.foundation.notified).toBe(0);
      expect(snapshot.foundationByHeadType.get("VPOA50")?.legacyUnmatchedDisplayed).toBe(1);
      expect(notifyMock).not.toHaveBeenCalled();
    });

    it("60,000ms同時刻のcounterpart inputがtimeoutより先勝ちしmatchedを一回記録する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const { handler, stats } = createHandler({
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });
      handler(makeLegacyRouterMessage({ id: "boundary-source", eventId: "BOUNDARY" }));
      vi.advanceTimersByTime(60_000);
      handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "boundary-counterpart", eventId: "BOUNDARY" }));
      vi.advanceTimersByTime(1);

      const snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.foundation.legacyMatchedSuppressed).toBe(1);
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(0);
      expect(snapshot.foundation.legacySourceArrivedFirst).toBe(1);
      expect(snapshot.countByType.get("VPOA50")).toBe(1);
      expect(snapshot.countByType.get("SYNTH-CP")).toBe(1);
    });

    it("released sourceのnewer受理は安定idを維持したrevision固有eventKeyで即時表示する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const outcomes: unknown[] = [];
      const displayed: PresentationEvent[] = [];
      const { handler, stats } = createHandler({
        outcomeTaps: [(outcome) => outcomes.push(outcome)],
        displaySink: { ingest: (event) => displayed.push(event) },
      });
      handler(makeLegacyRouterMessage({ id: "released-1", eventId: "RELEASED", serial: "1" }));
      vi.advanceTimersByTime(60_001);
      handler(makeLegacyRouterMessage({
        id: "released-2",
        eventId: "RELEASED",
        serial: "2",
        reportDateTimeMs: LEGACY_ROUTER_BASE_MS + 1,
        receivedAtMs: LEGACY_ROUTER_BASE_MS + 60_001,
      }));

      const snapshot = stats.getSnapshot(Date.now());
      expect(outcomes).toHaveLength(2);
      expect(displayed).toHaveLength(2);
      const projected = displayed.map((event) => projectDisplayEvent(event, "legacy summary"));
      expect(projected.map((event) => event.id)).toEqual([
        "legacy:VPOA50:RELEASED",
        "legacy:VPOA50:RELEASED",
      ]);
      expect(projected.map((event) => event.groupKey)).toEqual([null, null]);
      expect(projected[0].eventKey).not.toBe(projected[1].eventKey);
      expect(projected[0].eventKey).toContain("released-1");
      expect(projected[1].eventKey).toContain("released-2");
      expect(snapshot.countByType.get("VPOA50")).toBe(2);
      expect(snapshot.foundation.legacySourceArrivedFirst).toBe(1);
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(2);
      expect(snapshot.foundation.legacySeverityUnknownNotificationSuppressed).toBe(2);
    });

    it("source capacity fail-openは即時表示しcandidate 0のarrival metricとunknown抑止を一回記録する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const outcomes: unknown[] = [];
      const { handler, stats } = createHandler({
        outcomeTaps: [(outcome) => outcomes.push(outcome)],
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory({ sourceCapacity: 1 }),
      });
      handler(makeLegacyRouterMessage({ id: "capacity-occupant", eventId: "CAP-1" }));
      handler(makeLegacyRouterMessage({ id: "capacity-bypass", eventId: "CAP-2" }));

      const snapshot = stats.getSnapshot(Date.now());
      expect(outcomes).toHaveLength(1);
      expect(snapshot.countByType.get("VPOA50")).toBe(2);
      expect(snapshot.foundation.legacySourceArrivedFirst).toBe(2);
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(1);
      expect(snapshot.foundation.legacySeverityUnknownNotificationSuppressed).toBe(1);
    });

    it("candidateありのsource capacity bypassはsource-first metricを加算しない", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const { handler, stats } = createHandler({
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory({ sourceCapacity: 1 }),
      });
      handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "capacity-candidate", eventId: "CAP-2" }));
      handler(makeLegacyRouterMessage({ id: "capacity-occupant", eventId: "CAP-1" }));
      handler(makeLegacyRouterMessage({ id: "capacity-bypass-with-candidate", eventId: "CAP-2" }));

      const snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.foundation.legacySourceArrivedFirst).toBe(1);
      expect(snapshot.foundation.legacyMatchedSuppressed).toBe(0);
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(1);
      expect(snapshot.foundationByHeadType.get("VPOA50")?.legacySourceArrivedFirst).toBe(1);
      expect(snapshot.foundationByHeadType.get("VPOA50")?.legacyUnmatchedDisplayed).toBe(1);
    });

    it("counterpart-first metricはsynthetic registryの唯一の所有sourceTypeへ帰属する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const { handler, stats } = createHandler({
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });
      handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "first-counterpart", eventId: "PAIR" }));
      let snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.foundation.legacyCounterpartArrivedFirst).toBe(1);
      expect(snapshot.foundationByHeadType.get("VPOA50")?.legacyCounterpartArrivedFirst).toBe(1);
      expect(snapshot.foundationByHeadType.has("SYNTH-CP")).toBe(false);

      handler(makeLegacyRouterMessage({ id: "second-source", eventId: "PAIR" }));
      snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.foundation.legacyMatchedSuppressed).toBe(1);
      expect(snapshot.foundation.legacyCounterpartArrivedFirst).toBe(1);
    });

    it("ambiguous表示はnotification metric三種とunmatched metricを重ねない", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const { handler, stats } = createHandler({
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });
      handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "ambiguous-cp-1", eventId: null }));
      handler(makeLegacyRouterMessage({ type: "SYNTH-CP-2", id: "ambiguous-cp-2", eventId: null }));
      handler(makeLegacyRouterMessage({ id: "ambiguous-source", eventId: "AMBIGUOUS" }));

      const snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.foundation.legacyAmbiguousDisplayed).toBe(1);
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(0);
      expect(snapshot.foundation.legacyUnmatchedHighSeverityNotified).toBe(0);
      expect(snapshot.foundation.legacyUnmatchedNonHighNotificationSuppressed).toBe(0);
      expect(snapshot.foundation.legacySeverityUnknownNotificationSuppressed).toBe(0);
      expect(notifyMock).not.toHaveBeenCalled();
    });

    it("counterpart取消によるsource復帰は表示metricだけを加算しnotification metricを評価しない", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const { handler, stats } = createHandler({
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });
      handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "cancel-cp", eventId: "CANCEL" }));
      handler(makeLegacyRouterMessage({ id: "cancel-source", eventId: "CANCEL" }));
      handler(makeLegacyRouterMessage({
        type: "SYNTH-CP",
        id: "cancel-trigger",
        eventId: "CANCEL",
        infoType: "取消",
        serial: "2",
        key: legacyRouterKey({ targetRevision: { reportDateTimeMs: LEGACY_ROUTER_BASE_MS, serial: 1 } }),
      }));

      const snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.foundation.legacyMatchedSuppressed).toBe(1);
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(1);
      expect(snapshot.foundation.legacySeverityUnknownNotificationSuppressed).toBe(0);
      expect(snapshot.foundation.legacyUnmatchedNonHighNotificationSuppressed).toBe(0);
      expect(snapshot.foundation.legacyUnmatchedHighSeverityNotified).toBe(0);
    });

    it("mixed batchはtriggerを一回だけemitしreleaseとlate reconcileを個別処理する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const emittedIds: string[] = [];
      const { handler, stats } = createHandler({
        outcomeTaps: [(outcome) => emittedIds.push(outcome.msg.id)],
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });
      handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "mixed-original", eventId: null }));
      handler(makeLegacyRouterMessage({ id: "mixed-source-a", eventId: "A" }));
      handler(makeLegacyRouterMessage({
        id: "mixed-source-b",
        eventId: "B",
        reportDateTimeMs: LEGACY_ROUTER_BASE_MS + 300_001,
      }));
      vi.advanceTimersByTime(60_001);
      handler(makeLegacyRouterMessage({
        type: "SYNTH-CP",
        id: "mixed-correction",
        eventId: null,
        serial: "2",
        infoType: "訂正",
        reportDateTimeMs: LEGACY_ROUTER_BASE_MS + 300_001,
        receivedAtMs: LEGACY_ROUTER_BASE_MS + 60_001,
        key: legacyRouterKey({ targetRevision: { reportDateTimeMs: LEGACY_ROUTER_BASE_MS, serial: 1 } }),
      }));

      expect(emittedIds.filter((id) => id === "mixed-correction")).toHaveLength(1);
      expect(emittedIds.filter((id) => id === "mixed-source-a")).toHaveLength(1);
      expect(emittedIds.filter((id) => id === "mixed-source-b")).toHaveLength(1);
      const snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.foundation.legacyMatchedSuppressed).toBe(1);
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(2);
      expect(snapshot.foundation.legacySeverityUnknownNotificationSuppressed).toBe(2);
      expect(snapshot.foundationByHeadType.get("VPOA50")?.legacyMatchedSuppressed).toBe(1);
      expect(snapshot.foundationByHeadType.get("VPOA50")?.legacyUnmatchedDisplayed).toBe(2);
    });

    it.each([
      ["high", "legacyUnmatchedHighSeverityNotified", 1],
      ["nonHigh", "legacyUnmatchedNonHighNotificationSuppressed", 0],
    ] as const)("unmatched %s releaseは排他的notification metricをglobal/type-localへ一回記録する", (severity, metric, notifyCount) => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const result = createHandler({
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory({ releasedSeverity: severity }),
      });
      const notifyLegacySpy = vi.spyOn(result.notifier, "notifyLegacyCounterpart")
        .mockReturnValue(severity === "high");
      result.handler(makeLegacyRouterMessage({ id: `severity-${severity}`, eventId: `SEVERITY-${severity}` }));
      vi.advanceTimersByTime(60_001);

      const snapshot = result.stats.getSnapshot(Date.now());
      expect(snapshot.foundation[metric]).toBe(1);
      expect(snapshot.foundationByHeadType.get("VPOA50")?.[metric]).toBe(1);
      expect(snapshot.foundation.legacySeverityUnknownNotificationSuppressed).toBe(0);
      expect(notifyLegacySpy).toHaveBeenCalledOnce();
      expect(notifyLegacySpy).toHaveBeenCalledWith(expect.anything(), severity === "high");
      expect(Number(notifyLegacySpy.mock.results[0].value)).toBe(notifyCount);
    });

    it("expiry・tombstone late・revision mismatch lifecycleをsource type-localへ一回ずつ記録する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const { handler, stats } = createHandler({
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });
      handler(makeLegacyRouterMessage({ id: "expiry-source", eventId: "EXPIRY" }));
      vi.advanceTimersByTime(660_001);
      handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "expiry-late", eventId: "EXPIRY" }));

      handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "mismatch-original", eventId: "MISMATCH" }));
      handler(makeLegacyRouterMessage({
        type: "SYNTH-CP",
        id: "mismatch-correction",
        eventId: "MISMATCH",
        infoType: "訂正",
        serial: "2",
        key: legacyRouterKey({ targetRevision: { reportDateTimeMs: LEGACY_ROUTER_BASE_MS, serial: 99 } }),
      }));
      handler(makeLegacyRouterMessage({
        type: "SYNTH-CP",
        id: "mismatch-cancellation",
        eventId: "MISMATCH",
        infoType: "取消",
        serial: "3",
        key: legacyRouterKey({ targetRevision: { reportDateTimeMs: LEGACY_ROUTER_BASE_MS, serial: 99 } }),
      }));

      const snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.foundation.legacyCorrelationExpired).toBe(1);
      expect(snapshot.foundation.legacyLateCounterpartExpired).toBe(1);
      expect(snapshot.foundation.legacyCorrectionMismatch).toBe(1);
      expect(snapshot.foundation.legacyCancellationMismatch).toBe(1);
      expect(snapshot.foundation.legacyLateCounterpartReconciled).toBe(0);
      expect(snapshot.foundationByHeadType.get("VPOA50")?.legacyLateCounterpartExpired).toBe(1);
    });

    it("JST日跨ぎrelease後の古いadmission時刻を非減少化し当日metricを過去へ戻さない", () => {
      vi.useFakeTimers();
      const beforeMidnight = Date.parse("2025-01-01T14:59:30.000Z");
      vi.setSystemTime(beforeMidnight);
      const { handler, stats } = createHandler();
      handler(makeLegacyRouterMessage({
        id: "day-before-source",
        eventId: "DAY-BEFORE",
        reportDateTimeMs: beforeMidnight,
        receivedAtMs: beforeMidnight,
      }));
      expect(stats.getSnapshot(Date.now()).countByType.get("VPOA50")).toBe(1);

      vi.advanceTimersByTime(60_001);
      let snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.countByType.get("VPOA50")).toBeUndefined();
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(1);
      expect(snapshot.foundation.legacySeverityUnknownNotificationSuppressed).toBe(1);

      handler(makeLegacyRouterMessage({
        id: "old-clock-admission",
        eventId: "OLD-CLOCK",
        reportDateTimeMs: beforeMidnight,
        receivedAtMs: beforeMidnight,
      }));
      snapshot = stats.getSnapshot(Date.now());
      expect(snapshot.countByType.get("VPOA50")).toBe(1);
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(1);
      expect(snapshot.foundation.legacySeverityUnknownNotificationSuppressed).toBe(1);
    });

    it("correlator注入clockの決定時刻でJST帰属しsystem clockと古いdisplay stats読取に影響されない", () => {
      vi.useFakeTimers();
      vi.setSystemTime(Date.parse("2030-01-05T00:00:00.000Z"));
      const beforeMidnight = Date.parse("2025-01-01T14:59:30.000Z");
      let correlationNowMs = beforeMidnight;
      const timerActions: LegacyCounterpartAction[] = [];
      const result = createHandler({
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory({
          clock: { nowMs: () => correlationNowMs },
          timerScheduler: {
            set: (delayMs, callback) => setTimeout(callback, delayMs),
            clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
          },
          actionTap: (action) => timerActions.push(action),
        }),
      });
      const foundationTypeSpy = vi.spyOn(result.stats, "recordFoundationForHeadType");
      const source = makeLegacyRouterMessage({
        id: "separate-clock-source",
        eventId: "SEPARATE-CLOCK",
        reportDateTimeMs: beforeMidnight,
        receivedAtMs: beforeMidnight,
      });
      expect(source.meta?.receivedAtMs).toBe(beforeMidnight);
      result.handler(source);

      correlationNowMs = beforeMidnight + 60_001;
      vi.advanceTimersByTime(60_001);
      expect(timerActions).toMatchObject([{ kind: "releaseSource", decidedAtMs: correlationNowMs }]);
      expect(foundationTypeSpy).toHaveBeenCalledWith(
        "VPOA50",
        "legacyUnmatchedDisplayed",
        correlationNowMs,
      );
      const beforeOldRead = result.stats.getSnapshot(correlationNowMs);
      expect(beforeOldRead.foundation.legacyUnmatchedDisplayed).toBe(1);
      result.buildDisplayStats(beforeMidnight);
      const snapshot = result.stats.getSnapshot(correlationNowMs);
      expect(snapshot.countByType.get("VPOA50")).toBeUndefined();
      expect(snapshot.foundation.legacySourceArrivedFirst).toBe(0);
      expect(snapshot.foundation.legacyUnmatchedDisplayed).toBe(1);
      expect(snapshot.foundation.legacySeverityUnknownNotificationSuppressed).toBe(1);
      expect(snapshot.foundationByHeadType.get("VPOA50")?.legacyUnmatchedDisplayed).toBe(1);
    });

    it("handler所有disposeは冪等でdispose後のtimer callbackをemitしない", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const outcomes: unknown[] = [];
      const factory = vi.fn(syntheticLegacyCorrelatorFactory());
      const result = createHandler({
        outcomeTaps: [(outcome) => outcomes.push(outcome)],
        legacyCounterpartCorrelatorFactory: factory,
      });
      result.handler(makeLegacyRouterMessage({ id: "dispose-source", eventId: "DISPOSE" }));
      result.disposeLegacyCounterpartCorrelator();
      result.disposeLegacyCounterpartCorrelator();
      vi.advanceTimersByTime(700_000);

      expect(factory).toHaveBeenCalledTimes(1);
      expect(outcomes).toHaveLength(0);
      expect(result.stats.getSnapshot(Date.now()).foundation.legacyUnmatchedDisplayed).toBe(0);
    });

    it("timeout の applied result から receipt を作り、660,000ms の late action を atomic capability へ渡す", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const ingested: PresentationEvent[] = [];
      const reconciled = vi.fn(
        (_event: PresentationEvent, _sourceEventKeys: readonly string[]) => ({
          kind: "applied" as const,
          delivery: "noClients" as const,
        }),
      );
      const sink: DisplayIngestSink = {
        ingest: (event) => {
          ingested.push(event);
          return {
            kind: "applied" as const,
            eventKeys: [`source:${event.eventId ?? event.id}`],
            delivery: "delivered" as const,
          };
        },
        reconcileLateCounterpart: reconciled,
      };
      const result = createHandler({
        displaySink: sink,
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });

      result.handler(makeLegacyRouterMessage({ id: "receipt-source", eventId: "RECEIPT" }));
      vi.advanceTimersByTime(60_001);
      expect(ingested).toHaveLength(1);

      vi.advanceTimersByTime(599_999);
      result.handler(makeLegacyRouterMessage({
        type: "SYNTH-CP",
        id: "receipt-counterpart",
        eventId: "RECEIPT",
        receivedAtMs: LEGACY_ROUTER_BASE_MS + 660_000,
      }));

      expect(reconciled).toHaveBeenCalledOnce();
      expect(reconciled.mock.calls[0]?.[1]).toEqual(["source:RECEIPT"]);
      expect(ingested).toHaveLength(1);
    });

    it("無関係な handler 入力で stats 時刻が進んでも、期限内 receipt は late reconcile する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      let receiptNowMs = LEGACY_ROUTER_BASE_MS;
      const reconciled = vi.fn((_event: PresentationEvent, _sourceEventKeys: readonly string[]) => ({ kind: "applied" as const }));
      const ingested: PresentationEvent[] = [];
      const result = createHandler({
        displayReceiptClock: { nowMs: () => receiptNowMs },
        displaySink: {
          ingest: (event) => {
            ingested.push(event);
            return { kind: "applied" as const, eventKeys: [event.id] };
          },
          reconcileLateCounterpart: reconciled,
        },
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });

      result.handler(makeLegacyRouterMessage({ id: "clock-source", eventId: "CLOCK" }));
      vi.advanceTimersByTime(60_001);
      const unrelated = createMockWsDataMessage(FIXTURE_VXSE53_ENCHI);
      if (unrelated.meta == null) throw new Error("fixture metadata is missing");
      // 実際の handler 入力で router 内 lastStatsNowMs を receipt 期限より先へ進める。
      const futureStatsMs = LEGACY_ROUTER_BASE_MS + LEGACY_DISPLAY_RECEIPT_RETENTION_MS + 1;
      result.handler({
        ...unrelated,
        id: "clock-unrelated-future",
        meta: { ...unrelated.meta, messageId: "clock-unrelated-future", receivedAtMs: futureStatsMs },
      });
      receiptNowMs = LEGACY_ROUTER_BASE_MS + LEGACY_DISPLAY_RECEIPT_RETENTION_MS;
      const ingestedBeforeCounterpart = ingested.length;
      result.handler(makeLegacyRouterMessage({
        type: "SYNTH-CP", id: "clock-counterpart", eventId: "CLOCK",
        receivedAtMs: receiptNowMs,
      }));
      expect(reconciled).toHaveBeenCalledOnce();
      expect(ingested).toHaveLength(ingestedBeforeCounterpart);
    });

    it("t0+660,001ms の receipt timer callback が receipt を破棄し、以後は fail-open する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      let receiptNowMs = LEGACY_ROUTER_BASE_MS;
      let receiptTimerCallbacks = 0;
      const deferredCorrelatorTimers = new Set<object>();
      const reconciled = vi.fn((_event: PresentationEvent, _sourceEventKeys: readonly string[]) => ({ kind: "applied" as const }));
      const ingested: PresentationEvent[] = [];
      const result = createHandler({
        displayReceiptClock: { nowMs: () => receiptNowMs },
        displayReceiptTimerScheduler: {
          set: (delayMs, callback) => setTimeout(() => {
            receiptTimerCallbacks += 1;
            callback();
          }, delayMs),
          clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        },
        displaySink: {
          ingest: (event) => {
            ingested.push(event);
            return { kind: "applied" as const, eventKeys: [event.id] };
          },
          reconcileLateCounterpart: reconciled,
        },
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory({
          timerScheduler: {
            // holdback だけは fake timer で発火させ、correlator expiry は未発火の
            // handle に退避する。receipt timer 単独の破棄を観測するためだ。
            set: (delayMs, callback) => {
              if (delayMs < 100_000) return setTimeout(callback, delayMs);
              const handle = {};
              deferredCorrelatorTimers.add(handle);
              return handle;
            },
            clear: (handle) => {
              if (typeof handle === "object" && handle != null && deferredCorrelatorTimers.delete(handle)) return;
              clearTimeout(handle as ReturnType<typeof setTimeout>);
            },
          },
        }),
      });
      result.handler(makeLegacyRouterMessage({ id: "expiry-source", eventId: "EXPIRY" }));
      receiptNowMs = LEGACY_ROUTER_BASE_MS + 60_001;
      vi.advanceTimersByTime(60_001);
      expect(deferredCorrelatorTimers.size).toBeGreaterThan(0);
      receiptNowMs = LEGACY_ROUTER_BASE_MS + LEGACY_DISPLAY_RECEIPT_RETENTION_MS + 1;
      vi.advanceTimersByTime(600_000);
      expect(receiptTimerCallbacks).toBe(1);
      result.handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "expiry-counterpart", eventId: "EXPIRY" }));
      expect(reconciled).not.toHaveBeenCalled();
      expect(ingested).toHaveLength(2);
    });

    it("512 lifecycle 上限では最古 receipt を eviction し、513 件目は保持する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const reconciled = vi.fn((_event: PresentationEvent, _sourceEventKeys: readonly string[]) => ({ kind: "applied" as const }));
      const ingested: PresentationEvent[] = [];
      const result = createHandler({
        displaySink: {
          ingest: (event) => { ingested.push(event); return { kind: "applied" as const, eventKeys: [event.id] }; },
          reconcileLateCounterpart: reconciled,
        },
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory({ sourceCapacity: 1024 }),
      });
      for (let index = 0; index <= LEGACY_DISPLAY_RECEIPT_CAPACITY; index += 1) {
        result.handler(makeLegacyRouterMessage({
          id: `receipt-cap-source-${index}`,
          eventId: `RECEIPT-CAP-${index}`,
          key: legacyRouterKey({ officeCode: `OFFICE-${index}` }),
        }));
      }
      vi.advanceTimersByTime(60_001);
      result.handler(makeLegacyRouterMessage({
        type: "SYNTH-CP", id: "receipt-cap-old", eventId: "RECEIPT-CAP-0",
        key: legacyRouterKey({ officeCode: "OFFICE-0" }),
      }));
      result.handler(makeLegacyRouterMessage({
        type: "SYNTH-CP", id: "receipt-cap-new", eventId: `RECEIPT-CAP-${LEGACY_DISPLAY_RECEIPT_CAPACITY}`,
        key: legacyRouterKey({ officeCode: `OFFICE-${LEGACY_DISPLAY_RECEIPT_CAPACITY}` }),
      }));

      expect(reconciled).toHaveBeenCalledOnce();
      expect(reconciled.mock.calls[0]?.[1]).toEqual([
        `legacy:VPOA50:RECEIPT-CAP-${LEGACY_DISPLAY_RECEIPT_CAPACITY}`,
      ]);
      expect(ingested.filter((event) => event.eventId === "RECEIPT-CAP-0")).toHaveLength(2);
    });

    it("lifecycle 内の 32 key を蓄積し、33 key では capability を使わず fail-open する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const reconciled = vi.fn((_event: PresentationEvent, _sourceEventKeys: readonly string[]) => ({ kind: "applied" as const }));
      const ingested: PresentationEvent[] = [];
      let sourceKey = 0;
      const result = createHandler({
        displaySink: {
          ingest: (event) => {
            ingested.push(event);
            sourceKey += 1;
            return { kind: "applied" as const, eventKeys: [`key-${sourceKey}`] };
          },
          reconcileLateCounterpart: reconciled,
        },
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });
      const addLifecycle = (eventId: string, count: number) => {
        result.handler(makeLegacyRouterMessage({ id: `${eventId}-1`, eventId, serial: "1" }));
        vi.advanceTimersByTime(60_001);
        for (let index = 2; index <= count; index += 1) {
          vi.advanceTimersByTime(1);
          const nowMs = LEGACY_ROUTER_BASE_MS + 60_000 + index;
          result.handler(makeLegacyRouterMessage({
            id: `${eventId}-${index}`, eventId, serial: String(index),
            reportDateTimeMs: nowMs, receivedAtMs: nowMs,
          }));
        }
      };
      addLifecycle("KEYS-32", LEGACY_DISPLAY_RECEIPT_EVENT_KEY_CAPACITY);
      result.handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "keys-32-counterpart", eventId: "KEYS-32" }));
      expect(reconciled).toHaveBeenCalledOnce();
      expect(reconciled.mock.calls[0]?.[1]).toEqual(
        Array.from({ length: LEGACY_DISPLAY_RECEIPT_EVENT_KEY_CAPACITY }, (_, index) => `key-${index + 1}`),
      );

      addLifecycle("KEYS-33", LEGACY_DISPLAY_RECEIPT_EVENT_KEY_CAPACITY + 1);
      result.handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "keys-33-counterpart", eventId: "KEYS-33" }));
      expect(reconciled).toHaveBeenCalledOnce();
      expect(ingested.filter((event) => event.eventId === "KEYS-33")).toHaveLength(34);
    });

    it("receipt 不在・unsupported capability は canonical ingest へ fail-open し metric は 0 のまま", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const missingIngested: PresentationEvent[] = [];
      const missing = createHandler({
        displaySink: { ingest: (event) => { missingIngested.push(event); } },
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });
      missing.handler(makeLegacyRouterMessage({ id: "missing-source", eventId: "MISSING" }));
      vi.advanceTimersByTime(60_001);
      missing.handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "missing-counterpart", eventId: "MISSING" }));
      expect(missingIngested).toHaveLength(2);

      const unsupportedIngested: PresentationEvent[] = [];
      const unsupported = createHandler({
        displaySink: {
          ingest: (event) => { unsupportedIngested.push(event); return { kind: "applied" as const, eventKeys: [event.id] }; },
          reconcileLateCounterpart: () => ({ kind: "unsupported" as const, reason: "capabilityUnavailable" }),
        },
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });
      unsupported.handler(makeLegacyRouterMessage({ id: "unsupported-source", eventId: "UNSUPPORTED" }));
      vi.advanceTimersByTime(60_001);
      unsupported.handler(makeLegacyRouterMessage({ type: "SYNTH-CP", id: "unsupported-counterpart", eventId: "UNSUPPORTED" }));
      expect(unsupportedIngested).toHaveLength(2);
      expect(unsupported.stats.getSnapshot(Date.now()).foundation.legacyLateCounterpartReconciled).toBe(0);
    });

    it("同一 EventID の新 lifecycle は旧 receipt と古い timer を generation 照合で捨てる", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      let receiptNowMs = LEGACY_ROUTER_BASE_MS;
      let nextHandle = 1;
      const callbacks = new Map<number, () => void>();
      const clear = vi.fn((_handle: unknown) => {});
      const reconciled = vi.fn((_event: PresentationEvent, _sourceEventKeys: readonly string[]) => ({ kind: "applied" as const }));
      const result = createHandler({
        displayReceiptClock: { nowMs: () => receiptNowMs },
        displayReceiptTimerScheduler: {
          set: (_delayMs, callback) => {
            const handle = nextHandle++;
            callbacks.set(handle, callback);
            return handle;
          },
          clear,
        },
        displaySink: {
          ingest: (event) => ({ kind: "applied" as const, eventKeys: [event.id] }),
          reconcileLateCounterpart: reconciled,
        },
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });
      result.handler(makeLegacyRouterMessage({ id: "generation-old", eventId: "GENERATION", serial: "1" }));
      vi.advanceTimersByTime(60_001);
      const oldTimer = 1;

      // correlator の旧 lifecycle を期限切れにして、同じ EventID の新 lifecycle を admission する。
      vi.advanceTimersByTime(600_000);
      receiptNowMs = Date.now();
      result.handler(makeLegacyRouterMessage({
        id: "generation-new", eventId: "GENERATION", serial: "2",
        reportDateTimeMs: receiptNowMs, receivedAtMs: receiptNowMs,
      }));
      vi.advanceTimersByTime(60_001);
      // clear 済みの古い callback が遅れて実行されても、新 generation を消してはならない。
      callbacks.get(oldTimer)?.();
      result.handler(makeLegacyRouterMessage({
        type: "SYNTH-CP", id: "generation-counterpart", eventId: "GENERATION",
        reportDateTimeMs: Date.now(), receivedAtMs: Date.now(),
      }));

      expect(clear).toHaveBeenCalledWith(oldTimer);
      expect(reconciled).toHaveBeenCalledOnce();
      expect(reconciled.mock.calls[0]?.[1]).toEqual(["legacy:VPOA50:GENERATION"]);
      result.disposeLegacyCounterpartCorrelator();
      expect(clear).toHaveBeenCalled();
    });

    it("reconcile failure は receipt を消費せず、canonical の通常 ingest へ一回だけ fail-open する", () => {
      vi.useFakeTimers();
      vi.setSystemTime(LEGACY_ROUTER_BASE_MS);
      const clearReceiptTimer = vi.fn((handle: unknown) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      });
      const reconciled = vi.fn(
        () => ({ kind: "failure" as const, reason: "hubMutationFailed" }),
      );
      const ingested: PresentationEvent[] = [];
      const sink: DisplayIngestSink = {
        ingest: (event) => {
          ingested.push(event);
          return {
            kind: "applied" as const,
            eventKeys: [`key:${event.eventId ?? event.id}`],
          };
        },
        reconcileLateCounterpart: reconciled,
      };
      const result = createHandler({
        displaySink: sink,
        displayReceiptTimerScheduler: {
          set: (delayMs, callback) => setTimeout(callback, delayMs),
          clear: clearReceiptTimer,
        },
        legacyCounterpartCorrelatorFactory: syntheticLegacyCorrelatorFactory(),
      });

      result.handler(makeLegacyRouterMessage({ id: "failure-source", eventId: "FAILURE" }));
      vi.advanceTimersByTime(60_001);
      result.handler(makeLegacyRouterMessage({
        type: "SYNTH-CP",
        id: "failure-counterpart",
        eventId: "FAILURE",
      }));

      expect(reconciled).toHaveBeenCalledOnce();
      expect(ingested).toHaveLength(2);
      expect(clearReceiptTimer).not.toHaveBeenCalled();
      result.disposeLegacyCounterpartCorrelator();
      expect(clearReceiptTimer).toHaveBeenCalledOnce();
    });
  });
});
