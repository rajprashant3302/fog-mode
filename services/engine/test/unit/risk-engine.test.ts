import { PublishCommand, SNSClient, SubscribeCommand } from "@aws-sdk/client-sns";
import {
  type AlertState,
  type ConnectionRiskChanged,
  type ConnectionVerdict,
  DETAIL_TYPE,
  type TrainRunUpdated,
  type Trip,
  type Verdict,
} from "@fogmode/contracts";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type EngineDeps,
  type IngestEvent,
  processIngestEvent,
} from "../../src/handlers/risk-engine";
import { recipientKey, UserAlerts } from "../../src/notify/sns";
import { MockCallProvider } from "../../src/notify/voice";
import type { VoiceCallRecord } from "../../src/storage/voice-calls";
import { connectionRef } from "../support/journey";

const snsMock = mockClient(SNSClient);

beforeEach(() => {
  snsMock.reset();
});

function makeTrip(overrides: Partial<Trip> = {}): Trip {
  return {
    schemaVersion: 2,
    tripId: "trip_re_1",
    createdAt: "2026-12-18T17:30:00+05:30",
    expiresAt: 1797716700,
    contact: { email: "traveller@example.com", telegramChatId: "99999" },
    personFactor: "light",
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
      connections: [
        connectionRef("CHG", {
          alternatives: [
            {
              trainNumber: "54321",
              scheduledDeparture: "2026-12-18T23:20:00+05:30",
              scheduledArrival: "2026-12-19T02:30:00+05:30",
            },
            {
              trainNumber: "54329",
              scheduledDeparture: "2026-12-19T00:30:00+05:30",
              scheduledArrival: "2026-12-19T03:45:00+05:30",
            },
          ],
          platformCount: 6,
        }),
      ],
    },
    verdict: null,
    alertState: null,
    pushCount: 0,
    ...overrides,
  };
}

/** A one-change verdict at CHG in the given state, as the engine last wrote it. */
function verdictAt(
  state: AlertState,
  overrides: Partial<ConnectionVerdict> = {},
  updatedAt = "2026-12-18T20:50:00+05:30",
): Verdict {
  return {
    updatedAt,
    missProbability: overrides.missProbability ?? 0.3,
    focus: 0,
    connections: [
      {
        station: "CHG",
        state,
        missProbability: 0.3,
        scheduledArrival: "2026-12-18T22:00:00+05:30",
        scheduledDeparture: "2026-12-18T22:40:00+05:30",
        arrivalRange: {
          p10: "2026-12-18T22:00:00+05:30",
          p50: "2026-12-18T22:10:00+05:30",
          p90: "2026-12-18T22:20:00+05:30",
        },
        transferMinutes: { p10: 10, p50: 12, p90: 15 },
        sourceLine: "Live, 2 min ago",
        reason: "r",
        decideBy: null,
        alternatives: [],
        ...overrides,
      },
    ],
  };
}

function makeLeg1Update(overrides: Partial<TrainRunUpdated> = {}): TrainRunUpdated {
  return {
    schemaVersion: 2,
    runId: "12345#2026-12-18",
    trainNumber: "12345",
    startDate: "2026-12-18",
    now: "2026-12-18T21:00:00+05:30",
    source: "live",
    observedAt: "2026-12-18T20:58:00+05:30",
    delayMinutes: 40,
    lastStation: { code: "STN1", sequence: 31 },
    stops: [
      {
        code: "CHG",
        sequence: 38,
        scheduledArrival: "2026-12-18T22:00:00+05:30",
        scheduledDeparture: "2026-12-18T22:10:00+05:30",
        actualArrival: null,
        actualDeparture: null,
        platform: "5",
      },
    ],
    exceptions: [],
    error: null,
    ...overrides,
  };
}

function makeLeg2Update(overrides: Partial<TrainRunUpdated> = {}): TrainRunUpdated {
  return {
    schemaVersion: 2,
    runId: "67890#2026-12-18",
    trainNumber: "67890",
    startDate: "2026-12-18",
    now: "2026-12-18T21:00:00+05:30",
    source: "live",
    observedAt: "2026-12-18T20:58:00+05:30",
    delayMinutes: 0,
    lastStation: { code: "UP1", sequence: 10 },
    stops: [
      {
        code: "CHG",
        sequence: 18,
        scheduledArrival: "2026-12-18T22:30:00+05:30",
        scheduledDeparture: "2026-12-18T22:40:00+05:30",
        actualArrival: null,
        actualDeparture: null,
        platform: "2",
      },
    ],
    exceptions: [],
    error: null,
    ...overrides,
  };
}

function wrapTrainRunEvent(detail: TrainRunUpdated): IngestEvent {
  return {
    version: "0",
    id: "evt-1",
    "detail-type": DETAIL_TYPE.trainRunUpdated,
    source: "fogmode.ingest",
    account: "123456789012",
    time: detail.now,
    region: "ap-south-1",
    resources: [],
    detail,
  };
}

describe("UserAlerts email", () => {
  it("subscribes each address once, filtered on its recipient key, for all its trips", async () => {
    snsMock.on(SubscribeCommand).resolves({ SubscriptionArn: "pending confirmation" });
    const alerts = new UserAlerts("arn:aws:sns:ap-south-1:123:alerts", new SNSClient({}));
    await alerts.subscribeEmail("User@Example.com ");
    await alerts.subscribeEmail("user@example.com");

    const calls = snsMock.commandCalls(SubscribeCommand).map((c) => c.args[0].input);
    // Same address, same request: SNS treats the second as the existing subscription.
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[0]?.Protocol).toBe("email");
    expect(calls[0]?.Endpoint).toBe("user@example.com");
    expect(JSON.parse(calls[0]?.Attributes?.FilterPolicy ?? "{}")).toEqual({
      recipient: [recipientKey("user@example.com")],
      channel: ["email"],
    });
  });

  it("tags email alerts with the recipient key, not the address", async () => {
    snsMock.on(PublishCommand).resolves({ MessageId: "m-1" });
    const alerts = new UserAlerts("arn:aws:sns:ap-south-1:123:alerts", new SNSClient({}));
    await alerts.publish({
      tripId: "trip_1",
      channel: "email",
      subject: "s",
      text: "t",
      email: "user@example.com",
    });

    const attributes = snsMock.commandCalls(PublishCommand)[0]?.args[0].input.MessageAttributes;
    expect(attributes?.recipient?.StringValue).toBe(recipientKey("user@example.com"));
    expect(JSON.stringify(attributes)).not.toContain("user@example.com");
  });
});

describe("risk-engine handler", () => {
  it("subscribes email on first evaluation (alertState === null) and never twice for the same data", async () => {
    let storedTrip = makeTrip({ alertState: null, pushCount: 0 });
    const leg2State = makeLeg2Update();
    const publishedEvents: ConnectionRiskChanged[] = [];
    const sentAlerts: unknown[] = [];

    const subscribeEmail = vi.fn(async () => {});
    const deps: EngineDeps = {
      trips: {
        get: async () => storedTrip,
        writeVerdict: async (_id, write) => {
          if (write.expectedPushCount !== storedTrip.pushCount) return false;
          storedTrip = {
            ...storedTrip,
            verdict: write.verdict,
            alertState: write.alertState,
            pushCount: write.pushCount,
          };
          return true;
        },
      },
      trainRuns: {
        watcherTripIds: async () => [storedTrip.tripId],
        getState: async (runId) => ({
          runId,
          trainNumber: "67890",
          startDate: "2026-12-18",
          lastUpdate: leg2State,
        }),
      },
      publisher: {
        publish: async (_type, details) => {
          publishedEvents.push(...(details as ConnectionRiskChanged[]));
        },
      },
      alerts: {
        subscribeEmail,
        publish: async (alert) => {
          sentAlerts.push(alert);
          return "msg-1";
        },
      },
    };

    const event = wrapTrainRunEvent(makeLeg1Update({ delayMinutes: 45 }));

    // First evaluation: subscribes email, saves verdict, emits event, sends push once.
    const first = await processIngestEvent(event, deps);
    expect(first.evaluated).toBe(1);
    expect(subscribeEmail).toHaveBeenCalledTimes(1);
    expect(subscribeEmail).toHaveBeenCalledWith("traveller@example.com");
    expect(publishedEvents).toHaveLength(1);
    expect(sentAlerts).toHaveLength(2); // email + telegram
    expect(storedTrip.pushCount).toBe(1);

    // Re-run exact same EventBridge event: re-evaluated to the same verdict, and nothing new is
    // subscribed, emitted or pushed.
    const replay = await processIngestEvent(event, deps);
    expect(replay.evaluated).toBe(1);
    expect(storedTrip.pushCount).toBe(1);
    expect(subscribeEmail).toHaveBeenCalledTimes(1);
    expect(publishedEvents).toHaveLength(1);
    expect(sentAlerts).toHaveLength(2);
  });

  it("emits and pushes the new backup train when the delay grows past the old one", async () => {
    let storedTrip = makeTrip({
      alertState: "AT_RISK",
      pushCount: 1,
      verdict: verdictAt("AT_RISK", {
        missProbability: 0.65,
        reason: "First train delayed.",
        decideBy: "2026-12-18T22:10:00+05:30",
        alternatives: [
          {
            trainNumber: "54321",
            departure: "2026-12-18T23:20:00+05:30",
            makeProbability: 0.85,
            expectedArrival: "2026-12-19T02:30:00+05:30",
            keepsNextConnection: null,
          },
        ],
      }),
    });
    const publishedEvents: ConnectionRiskChanged[] = [];
    const sentAlerts: unknown[] = [];

    const deps: EngineDeps = {
      trips: {
        get: async () => storedTrip,
        writeVerdict: async (_id, write) => {
          if (write.expectedPushCount !== storedTrip.pushCount) return false;
          storedTrip = {
            ...storedTrip,
            verdict: write.verdict,
            alertState: write.alertState,
            pushCount: write.pushCount,
          };
          return true;
        },
      },
      trainRuns: {
        watcherTripIds: async () => [storedTrip.tripId],
        getState: async (runId) => ({
          runId,
          trainNumber: "67890",
          startDate: "2026-12-18",
          lastUpdate: makeLeg2Update(),
        }),
      },
      publisher: {
        publish: async (_type, details) => {
          publishedEvents.push(...(details as ConnectionRiskChanged[]));
        },
      },
      alerts: {
        subscribeEmail: vi.fn(async () => {}),
        publish: async (alert) => {
          sentAlerts.push(alert);
          return "msg-2";
        },
      },
    };

    // Train 1 is now 55 min late, so 54321 (23:20) is too tight and 54329 (00:30) becomes the
    // best backup; the connection also moves on to LIKELY_MISSED.
    const res = await processIngestEvent(
      wrapTrainRunEvent(
        makeLeg1Update({
          now: "2026-12-18T21:15:00+05:30",
          observedAt: "2026-12-18T21:14:00+05:30",
          delayMinutes: 55,
        }),
      ),
      deps,
    );

    expect(res.evaluated).toBe(1);
    expect(publishedEvents).toHaveLength(1);
    expect(publishedEvents[0]?.previousState).toBe("AT_RISK");
    expect(publishedEvents[0]?.state).toBe("LIKELY_MISSED");
    expect(publishedEvents[0]?.previousRecommendedTrain).toBe("54321");
    expect(publishedEvents[0]?.recommendedTrain).toBe("54329");
    expect(publishedEvents[0]?.push).toBe(true);
    expect(sentAlerts.length).toBeGreaterThan(0);
  });

  it("never publishes or pushes when writeVerdict fails conditional check on concurrent retry", async () => {
    const storedTrip = makeTrip({ alertState: "WATCH", pushCount: 1, verdict: verdictAt("WATCH") });
    const publishEvent = vi.fn(async () => {});
    const sendAlert = vi.fn(async () => "msg-x");

    const deps: EngineDeps = {
      trips: {
        get: async () => storedTrip,
        writeVerdict: async () => false, // Another invocation keeps winning the race.
      },
      trainRuns: {
        watcherTripIds: async () => [storedTrip.tripId],
        getState: async (runId) => ({
          runId,
          trainNumber: "67890",
          startDate: "2026-12-18",
          lastUpdate: makeLeg2Update(),
        }),
      },
      publisher: { publish: publishEvent },
      alerts: { subscribeEmail: vi.fn(async () => {}), publish: sendAlert },
    };

    const res = await processIngestEvent(
      wrapTrainRunEvent(makeLeg1Update({ delayMinutes: 50 })),
      deps,
    );
    expect(res.evaluated).toBe(0);
    expect(publishEvent).not.toHaveBeenCalled();
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it("fans out email, Telegram, and call via MockCallProvider and dedupes on EventBridge retry", async () => {
    let storedTrip = makeTrip({
      alertState: null,
      pushCount: 0,
      contact: {
        email: "traveller@example.com",
        telegramChatId: "99999",
        language: "hi",
        phone: "+919876543210",
        callConsent: true,
      },
    });
    const callProvider = new MockCallProvider();
    const callRecords: VoiceCallRecord[] = [];
    const sentAlerts: unknown[] = [];

    const deps: EngineDeps = {
      trips: {
        get: async () => storedTrip,
        writeVerdict: async (_id, write) => {
          if (write.expectedPushCount !== storedTrip.pushCount) return false;
          storedTrip = {
            ...storedTrip,
            verdict: write.verdict,
            alertState: write.alertState,
            pushCount: write.pushCount,
          };
          return true;
        },
      },
      trainRuns: {
        watcherTripIds: async () => [storedTrip.tripId],
        getState: async (runId) => ({
          runId,
          trainNumber: "67890",
          startDate: "2026-12-18",
          lastUpdate: makeLeg2Update(),
        }),
      },
      publisher: { publish: async () => {} },
      alerts: {
        subscribeEmail: async () => {},
        publish: async (alert) => {
          sentAlerts.push(alert);
          return "msg-1";
        },
      },
      callProvider: {
        placeCall: async (input) => {
          const res = await callProvider.placeCall(input);
          callRecords.push({
            tripId: input.tripId,
            alertKey: input.alertKey,
            providerCallId: res.providerCallId,
            status: res.status,
            toNumber: input.toNumber,
            language: input.context.language,
            voiceId: "ADITI",
            lastEventType: null,
            statusEvents: [],
            createdAt: "2026-12-18T21:00:00+05:30",
            updatedAt: "2026-12-18T21:00:00+05:30",
          });
          return res;
        },
      },
      voiceCalls: {
        listCallsForTrip: async (tripId) => callRecords.filter((r) => r.tripId === tripId),
      },
      stage: "dev",
      voiceAllowedNumbers: ["+919876543210"],
    };

    const event = wrapTrainRunEvent(makeLeg1Update({ delayMinutes: 45 }));

    const first = await processIngestEvent(event, deps);
    expect(first.evaluated).toBe(1);
    expect(sentAlerts).toHaveLength(2);
    expect(callProvider.calls).toHaveLength(1);
    expect(callProvider.calls[0]?.context.language).toBe("hi");

    // EventBridge retries the exact same event: no second alert or voice call is sent.
    await processIngestEvent(event, deps);
    expect(sentAlerts).toHaveLength(2);
    expect(callProvider.calls).toHaveLength(1);
  });

  it("caps calls at 2 per trip across AT_RISK, LIKELY_MISSED, and recommended-train changes", async () => {
    let storedTrip = makeTrip({
      alertState: null,
      pushCount: 0,
      contact: {
        email: "traveller@example.com",
        telegramChatId: null,
        language: "en",
        phone: "+919876543210",
        callConsent: true,
      },
    });
    const callProvider = new MockCallProvider();
    const callRecords: VoiceCallRecord[] = [];
    const sentAlerts: unknown[] = [];

    const deps: EngineDeps = {
      trips: {
        get: async () => storedTrip,
        writeVerdict: async (_id, write) => {
          if (write.expectedPushCount !== storedTrip.pushCount) return false;
          storedTrip = {
            ...storedTrip,
            verdict: write.verdict,
            alertState: write.alertState,
            pushCount: write.pushCount,
          };
          return true;
        },
      },
      trainRuns: {
        watcherTripIds: async () => [storedTrip.tripId],
        getState: async (runId) => ({
          runId,
          trainNumber: "67890",
          startDate: "2026-12-18",
          lastUpdate: makeLeg2Update(),
        }),
      },
      publisher: { publish: async () => {} },
      alerts: {
        subscribeEmail: async () => {},
        publish: async (alert) => {
          sentAlerts.push(alert);
          return "msg-1";
        },
      },
      callProvider: {
        placeCall: async (input) => {
          const res = await callProvider.placeCall(input);
          callRecords.push({
            tripId: input.tripId,
            alertKey: input.alertKey,
            providerCallId: res.providerCallId,
            status: res.status,
            toNumber: input.toNumber,
            language: input.context.language,
            voiceId: "RAVEENA",
            lastEventType: null,
            statusEvents: [],
            createdAt: "2026-12-18T21:00:00+05:30",
            updatedAt: "2026-12-18T21:00:00+05:30",
          });
          return res;
        },
      },
      voiceCalls: {
        listCallsForTrip: async (tripId) => callRecords.filter((r) => r.tripId === tripId),
      },
      stage: "dev",
      voiceAllowedNumbers: ["+919876543210"],
    };

    // 1. Enters AT_RISK -> call 1
    await processIngestEvent(wrapTrainRunEvent(makeLeg1Update({ delayMinutes: 25 })), deps);
    expect(callProvider.calls).toHaveLength(1);

    // 2. Escalates to LIKELY_MISSED -> call 2
    await processIngestEvent(
      wrapTrainRunEvent(
        makeLeg1Update({
          now: "2026-12-18T21:10:00+05:30",
          observedAt: "2026-12-18T21:08:00+05:30",
          delayMinutes: 40,
        }),
      ),
      deps,
    );
    expect(callProvider.calls).toHaveLength(2);

    // 3. Recommended train changes (54321 -> 54329) -> email sends, 3rd call blocked by 2-per-trip cap
    await processIngestEvent(
      wrapTrainRunEvent(
        makeLeg1Update({
          now: "2026-12-18T21:20:00+05:30",
          observedAt: "2026-12-18T21:18:00+05:30",
          delayMinutes: 55,
        }),
      ),
      deps,
    );
    expect(sentAlerts).toHaveLength(3);
    expect(callProvider.calls).toHaveLength(2);
  });
});

describe("risk-engine resilience", () => {
  function depsFor(trips: Record<string, Trip>, overrides: Partial<EngineDeps> = {}) {
    const written: string[] = [];
    const deps: EngineDeps = {
      trips: {
        get: async (id) => trips[id],
        writeVerdict: async (id, write) => {
          const trip = trips[id];
          if (!trip || write.expectedPushCount !== trip.pushCount) return false;
          trips[id] = {
            ...trip,
            verdict: write.verdict,
            alertState: write.alertState,
            pushCount: write.pushCount,
          };
          written.push(id);
          return true;
        },
      },
      trainRuns: {
        watcherTripIds: async () => Object.keys(trips),
        getState: async (runId) => ({
          runId,
          trainNumber: "67890",
          startDate: "2026-12-18",
          lastUpdate: makeLeg2Update(),
        }),
      },
      publisher: { publish: async () => {} },
      alerts: { subscribeEmail: async () => {}, publish: async () => "m" },
      ...overrides,
    };
    return { deps, written };
  }

  it("evaluates the other trips on a train when one fails, then fails the event for a retry", async () => {
    const trips = { a: makeTrip({ tripId: "a" }), b: makeTrip({ tripId: "b" }) };
    const { deps, written } = depsFor(trips);
    const get = deps.trips.get;
    deps.trips.get = async (id) => {
      if (id === "a") throw new Error("DynamoDB hiccup");
      return get(id);
    };

    await expect(
      processIngestEvent(wrapTrainRunEvent(makeLeg1Update({ delayMinutes: 45 })), deps),
    ).rejects.toThrow("1 of 2 trips failed: a");
    expect(written).toEqual(["b"]);
  });

  it("keeps the verdict and counts the failure when an alert cannot be sent", async () => {
    const trips = { a: makeTrip({ tripId: "a" }) };
    const { deps, written } = depsFor(trips, {
      alerts: {
        subscribeEmail: async () => {
          throw new Error("SNS: Subscription already exists with different attributes");
        },
        publish: async () => {
          throw new Error("SNS down");
        },
      },
      publisher: {
        publish: async () => {
          throw new Error("EventBridge down");
        },
      },
    });

    const result = await processIngestEvent(
      wrapTrainRunEvent(makeLeg1Update({ delayMinutes: 45 })),
      deps,
    );
    expect(result.evaluated).toBe(1);
    expect(written).toEqual(["a"]);
    expect(trips.a.pushCount).toBe(1);
  });

  it("never lets a late retry of an older event replace a newer verdict", async () => {
    const newer = makeTrip({ tripId: "a", alertState: "WATCH", pushCount: 0 });
    newer.verdict = verdictAt("WATCH", {}, "2026-12-18T21:05:00+05:30");
    const { deps, written } = depsFor({ a: newer });

    const result = await processIngestEvent(
      wrapTrainRunEvent(makeLeg1Update({ now: "2026-12-18T21:00:00+05:30", delayMinutes: 90 })),
      deps,
    );
    expect(result.evaluated).toBe(0);
    expect(written).toEqual([]);
  });

  it("escalates on leg 1's fresh report even when leg 2's event of the same round came first", async () => {
    const trips = {
      a: makeTrip({ tripId: "a", alertState: "WATCH", pushCount: 0, verdict: verdictAt("WATCH") }),
    };
    const leg1 = makeLeg1Update({ delayMinutes: 75 });
    const { deps } = depsFor(trips);
    deps.trainRuns.getState = async (runId) => ({
      runId,
      trainNumber: runId.split("#")[0] ?? "",
      startDate: "2026-12-18",
      lastUpdate:
        runId === leg1.runId ? leg1 : makeLeg2Update({ source: "schedule", observedAt: null }),
    });

    // Leg 2's event (not fresh) is handled first; leg 1's live report is in DynamoDB already.
    await processIngestEvent(
      wrapTrainRunEvent(makeLeg2Update({ source: "schedule", observedAt: null })),
      deps,
    );
    expect(trips.a.alertState).not.toBe("WATCH");
  });
});
