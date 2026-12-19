import type { ConnectionRiskChanged, Trip } from "@fogmode/contracts";
import { describe, expect, it, vi } from "vitest";
import { logger } from "../../src/lib/observability";
import { fanOutAlerts, MAX_CALLS_PER_TRIP, shouldPlaceVoiceCall } from "../../src/notify/fanout";
import type { UserAlerts } from "../../src/notify/sns";
import { type CallProvider, MockCallProvider, type PlaceCallResult } from "../../src/notify/voice";
import type { VoiceCallRecord } from "../../src/storage/voice-calls";
import { connectionRef } from "../support/journey";

function makeTrip(contactOverrides: Partial<Trip["contact"]> = {}): Trip {
  return {
    schemaVersion: 2,
    tripId: "trip_fanout_1",
    createdAt: "2026-12-18T17:30:00+05:30",
    expiresAt: 1797716700,
    contact: {
      email: "traveller@example.com",
      telegramChatId: "99999",
      language: "en",
      phone: "+919876543210",
      callConsent: true,
      ...contactOverrides,
    },
    personFactor: "luggage",
    legs: [
      {
        trainNumber: "12345",
        startDate: "2026-12-18",
        runId: "12345#2026-12-18",
        fromStation: "ORG",
        toStation: "CHG",
        coach: "B3",
      },
      {
        trainNumber: "67890",
        startDate: "2026-12-18",
        runId: "67890#2026-12-18",
        fromStation: "CHG",
        toStation: "HOME",
        coach: "S4",
      },
    ],
    reference: {
      fetchedAt: "2026-12-18T17:30:02+05:30",
      delayProfiles: {},
      connections: [connectionRef("CHG", { platformCount: 6 })],
    },
    verdict: null,
    alertState: "AT_RISK",
    pushCount: 1,
  };
}

function makeChange(overrides: Partial<ConnectionRiskChanged> = {}): ConnectionRiskChanged {
  return {
    schemaVersion: 2,
    tripId: "trip_fanout_1",
    now: "2026-12-18T21:04:00+05:30",
    station: "CHG",
    connectionIndex: 0,
    connectionCount: 1,
    previousState: "WATCH",
    state: "AT_RISK",
    previousRecommendedTrain: null,
    recommendedTrain: "54321",
    missProbability: 0.62,
    reason: "Train 12345 is 25 min late.",
    decideBy: "2026-12-18T21:45:00+05:30",
    alternatives: [
      {
        trainNumber: "54321",
        departure: "2026-12-18T23:40:00+05:30",
        makeProbability: 0.93,
        expectedArrival: "2026-12-19T03:15:00+05:30",
        keepsNextConnection: null,
      },
    ],
    push: true,
    ...overrides,
  };
}

function makeCallRecord(overrides: Partial<VoiceCallRecord> = {}): VoiceCallRecord {
  return {
    tripId: "trip_fanout_1",
    alertKey: "2026-12-18T21:04:00+05:30:AT_RISK:54321",
    providerCallId: "call-1",
    status: "initiated",
    toNumber: "+919876543210",
    language: "en",
    voiceId: "RAVEENA",
    lastEventType: null,
    statusEvents: [],
    createdAt: "2026-12-18T21:04:00+05:30",
    updatedAt: "2026-12-18T21:04:00+05:30",
    ...overrides,
  };
}

describe("fanOutAlerts", () => {
  it("dispatches email, Telegram, and voice call concurrently via Promise.allSettled", async () => {
    const started: string[] = [];
    let resolveEmail!: (id: string) => void;
    let resolveTelegram!: (id: string) => void;
    let resolveCall!: (res: PlaceCallResult) => void;

    const alerts: Pick<UserAlerts, "publish"> = {
      publish: vi.fn((alert) => {
        started.push(alert.channel);
        return new Promise<string>((resolve) => {
          if (alert.channel === "email") resolveEmail = resolve;
          else resolveTelegram = resolve;
        });
      }),
    };
    const callProvider: CallProvider = {
      placeCall: vi.fn(() => {
        started.push("call");
        return new Promise<PlaceCallResult>((resolve) => {
          resolveCall = resolve;
        });
      }),
    };

    const pending = fanOutAlerts({
      trip: makeTrip(),
      change: makeChange(),
      alerts,
      callProvider,
      stage: "dev",
      allowedNumbers: ["+919876543210"],
    });

    // Wait a microtask so all synchronous starts run before any promise settles.
    await Promise.resolve();
    expect(started).toEqual(["email", "telegram", "call"]);

    resolveEmail("email-1");
    resolveTelegram("tg-1");
    resolveCall({ status: "initiated", providerCallId: "call-1" });

    const result = await pending;
    expect(result).toMatchObject({
      email: { status: "sent", messageId: "email-1" },
      telegram: { status: "sent", messageId: "tg-1" },
      call: { status: "initiated", providerCallId: "call-1" },
    });
  });

  it("never blocks or crashes other channels when the call provider rejects", async () => {
    const alerts: Pick<UserAlerts, "publish"> = {
      publish: vi.fn(async (alert) => `${alert.channel}-ok`),
    };
    const callProvider: CallProvider = {
      placeCall: vi.fn(async () => {
        throw new Error("Voice gateway down");
      }),
    };

    const result = await fanOutAlerts({
      trip: makeTrip(),
      change: makeChange(),
      alerts,
      callProvider,
      stage: "dev",
      allowedNumbers: ["+919876543210"],
    });

    expect(result.email).toEqual({ status: "sent", messageId: "email-ok" });
    expect(result.telegram).toEqual({ status: "sent", messageId: "telegram-ok" });
    expect(result.call).toMatchObject({ status: "failed", providerCallId: null });
  });

  it("never blocks or crashes call or Telegram when email fails", async () => {
    const alerts: Pick<UserAlerts, "publish"> = {
      publish: vi.fn(async (alert) => {
        if (alert.channel === "email") throw new Error("SNS throttled");
        return "tg-ok";
      }),
    };
    const callProvider = new MockCallProvider();

    const result = await fanOutAlerts({
      trip: makeTrip(),
      change: makeChange(),
      alerts,
      callProvider,
      stage: "dev",
      allowedNumbers: ["+919876543210"],
    });

    expect(result.email).toMatchObject({ status: "failed" });
    expect(result.telegram).toEqual({ status: "sent", messageId: "tg-ok" });
    expect(result.call.status).toBe("initiated");
    expect(callProvider.calls).toHaveLength(1);
  });

  it("skips the call quietly and logs why when no phone number is stored", async () => {
    const infoSpy = vi.spyOn(logger, "info");
    const callProvider = new MockCallProvider();

    const result = await fanOutAlerts({
      trip: makeTrip({ phone: null, callConsent: true }),
      change: makeChange(),
      alerts: { publish: vi.fn(async () => "ok") },
      callProvider,
      stage: "dev",
      allowedNumbers: ["+919876543210"],
    });

    expect(callProvider.calls).toHaveLength(0);
    expect(result.call).toEqual({ status: "skipped", providerCallId: null, reason: "no_phone" });
    expect(infoSpy).toHaveBeenCalledWith(
      "Voice call skipped: no phone number stored",
      expect.objectContaining({ tripId: "trip_fanout_1" }),
    );
  });

  it("skips the call quietly and logs why when callConsent is not true", async () => {
    const infoSpy = vi.spyOn(logger, "info");
    const callProvider = new MockCallProvider();

    const result = await fanOutAlerts({
      trip: makeTrip({ phone: "+919876543210", callConsent: false }),
      change: makeChange(),
      alerts: { publish: vi.fn(async () => "ok") },
      callProvider,
      stage: "dev",
      allowedNumbers: ["+919876543210"],
    });

    expect(callProvider.calls).toHaveLength(0);
    expect(result.call).toEqual({ status: "skipped", providerCallId: null, reason: "no_consent" });
    expect(infoSpy).toHaveBeenCalledWith(
      "Voice call skipped: no call consent",
      expect.objectContaining({ tripId: "trip_fanout_1" }),
    );
  });

  it("enforces the dev allow-list of verified numbers", async () => {
    const callProvider = new MockCallProvider();
    const alerts: Pick<UserAlerts, "publish"> = { publish: vi.fn(async () => "ok") };

    const blocked = await fanOutAlerts({
      trip: makeTrip({ phone: "+919876543210", callConsent: true }),
      change: makeChange(),
      alerts,
      callProvider,
      stage: "dev",
      allowedNumbers: ["+919999999999"],
    });

    expect(callProvider.calls).toHaveLength(0);
    expect(blocked.call).toEqual({
      status: "skipped",
      providerCallId: null,
      reason: "not_in_allow_list",
    });

    // An empty list calls nobody, in prod too: a typed number proves nothing.
    const emptyProd = await fanOutAlerts({
      trip: makeTrip({ phone: "+919876543210", callConsent: true }),
      change: makeChange(),
      alerts,
      callProvider,
      stage: "prod",
      allowedNumbers: [],
    });
    expect(emptyProd.call).toMatchObject({ status: "skipped", reason: "not_in_allow_list" });

    const allowedProd = await fanOutAlerts({
      trip: makeTrip({ phone: "+919876543210", callConsent: true }),
      change: makeChange(),
      alerts,
      callProvider,
      stage: "prod",
      allowedNumbers: ["*"],
    });

    expect(allowedProd.call.status).toBe("initiated");
    expect(callProvider.calls).toHaveLength(1);
  });

  it.each([
    ["escalation into AT_RISK", "WATCH", "AT_RISK", "A", "A", true],
    ["escalation into LIKELY_MISSED", "AT_RISK", "LIKELY_MISSED", "A", "A", true],
    ["first verdict already at risk", null, "AT_RISK", null, "A", true],
    ["plan B changed while at risk", "AT_RISK", "AT_RISK", "A", "B", true],
    ["improvement to AT_RISK", "LIKELY_MISSED", "AT_RISK", "A", "A", false],
    ["good news to WATCH with a new plan B", "AT_RISK", "WATCH", "A", "B", false],
    ["WATCH inside the decision window", "ON_TRACK", "WATCH", null, "A", false],
  ] as const)("%s: call is %s", (_name, previousState, state, previousTrain, train, expected) => {
    const change = {
      ...makeChange(),
      previousState,
      state,
      previousRecommendedTrain: previousTrain,
      recommendedTrain: train,
    };
    expect(shouldPlaceVoiceCall(change)).toBe(expected);
  });

  it("never retries a call that already rang", async () => {
    const callProvider = new MockCallProvider();
    const alerts: Pick<UserAlerts, "publish"> = { publish: vi.fn(async () => "ok") };

    for (const prior of [
      makeCallRecord({ status: "initiated" }),
      makeCallRecord({ status: "answered", lastEventType: "VOICE_ANSWERED" }),
      makeCallRecord({ status: "not_answered", lastEventType: "VOICE_NO_ANSWER" }),
      makeCallRecord({ status: "initiated", lastEventType: "VOICE_RINGING" }),
      makeCallRecord({ status: "failed", providerCallId: null }),
    ]) {
      const result = await fanOutAlerts({
        trip: makeTrip(),
        change: makeChange(),
        alerts,
        callProvider,
        voiceCalls: { listCallsForTrip: async () => [prior] },
        stage: "dev",
        allowedNumbers: ["+919876543210"],
      });

      expect(callProvider.calls).toHaveLength(0);
      expect(result.call.status).toBe("skipped");
    }
  });

  it("enforces at most 2 calls per trip while ignoring previously skipped attempts", async () => {
    expect(MAX_CALLS_PER_TRIP).toBe(2);
    const callProvider = new MockCallProvider();
    const alerts: Pick<UserAlerts, "publish"> = { publish: vi.fn(async () => "ok") };

    // 1 initiated + 1 skipped -> only 1 real call placed so far, so 2nd real call is allowed.
    const secondAllowed = await fanOutAlerts({
      trip: makeTrip(),
      change: makeChange({ now: "2026-12-18T21:15:00+05:30", state: "LIKELY_MISSED" }),
      alerts,
      callProvider,
      voiceCalls: {
        listCallsForTrip: async () => [
          makeCallRecord({ alertKey: "k1", status: "initiated" }),
          makeCallRecord({ alertKey: "k2", status: "skipped", providerCallId: null }),
        ],
      },
      stage: "dev",
      allowedNumbers: ["+919876543210"],
    });
    expect(secondAllowed.call.status).toBe("initiated");
    expect(callProvider.calls).toHaveLength(1);

    // 2 calls already placed for this trip -> 3rd call must be skipped.
    const thirdBlocked = await fanOutAlerts({
      trip: makeTrip(),
      change: makeChange({ now: "2026-12-18T21:30:00+05:30", recommendedTrain: "54329" }),
      alerts,
      callProvider,
      voiceCalls: {
        listCallsForTrip: async () => [
          makeCallRecord({ alertKey: "k1", status: "answered" }),
          makeCallRecord({ alertKey: "k2", status: "not_answered" }),
        ],
      },
      stage: "dev",
      allowedNumbers: ["+919876543210"],
    });
    expect(thirdBlocked.call).toEqual({
      status: "skipped",
      providerCallId: null,
      reason: "max_calls_per_trip",
    });
    expect(callProvider.calls).toHaveLength(1);
  });
});
