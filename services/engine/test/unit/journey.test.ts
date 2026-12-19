import {
  type AlertState,
  type ConnectionRiskChanged,
  type ConnectionVerdict,
  connectionsOf,
  DETAIL_TYPE,
  type Stop,
  type TrainRunUpdated,
  type Trip,
} from "@fogmode/contracts";
import { assertMatchesContract } from "@fogmode/contracts/testing";
import { describe, expect, it, vi } from "vitest";
import { renderMessage } from "../../src/alerts/messages";
import { connectionRiskChanged } from "../../src/events/details";
import { type EngineDeps, processIngestEvent } from "../../src/handlers/risk-engine";
import {
  buildReason,
  evaluateJourney,
  journeyState,
  resolveConnection,
  withOnwardCheck,
} from "../../src/journey/evaluate";
import { parseIso } from "../../src/lib/clock";
import { simulateJourney } from "../../src/model/simulate";
import { connectionRef } from "../support/journey";

// Three trains: ORG -> CHG on A, CHG -> MID on B, MID -> HOME on C. Two changes.
const RUN_A = "11111#2026-12-18";
const RUN_B = "22222#2026-12-18";
const RUN_C = "33333#2026-12-19";
const NOW = "2026-12-18T21:00:00+05:30";

const at = (hhmm: string, day = 18) => `2026-12-${day}T${hhmm}:00+05:30`;

function stop(code: string, sequence: number, arrives: string, departs: string): Stop {
  return {
    code,
    sequence,
    scheduledArrival: arrives,
    scheduledDeparture: departs,
    actualArrival: null,
    actualDeparture: null,
    platform: null,
  };
}

function update(
  runId: string,
  stops: Stop[],
  overrides: Partial<TrainRunUpdated> = {},
): TrainRunUpdated {
  const [trainNumber = "", startDate = ""] = runId.split("#");
  return {
    schemaVersion: 2,
    runId,
    trainNumber,
    startDate,
    now: NOW,
    source: "live",
    observedAt: "2026-12-18T20:58:00+05:30",
    delayMinutes: 0,
    lastStation: { code: "UP1", sequence: 5 },
    stops,
    exceptions: [],
    error: null,
    ...overrides,
  };
}

const trainA = (overrides: Partial<TrainRunUpdated> = {}, chg: Partial<Stop> = {}) =>
  update(RUN_A, [{ ...stop("CHG", 38, at("22:00"), at("22:10")), ...chg }], {
    delayMinutes: 5,
    ...overrides,
  });

const trainB = (overrides: Partial<TrainRunUpdated> = {}, chg: Partial<Stop> = {}) =>
  update(
    RUN_B,
    [
      { ...stop("CHG", 18, at("22:30"), at("22:40")), ...chg },
      stop("MID", 30, at("01:00", 19), at("01:10", 19)),
    ],
    overrides,
  );

const trainC = (overrides: Partial<TrainRunUpdated> = {}) =>
  update(RUN_C, [stop("MID", 12, at("01:40", 19), at("01:50", 19))], overrides);

function makeTrip(overrides: Partial<Trip> = {}): Trip {
  return {
    schemaVersion: 2,
    tripId: "trip_journey_1",
    createdAt: "2026-12-18T17:30:00+05:30",
    expiresAt: 1797760800,
    contact: { email: null, telegramChatId: "424242" },
    personFactor: "light",
    legs: [
      {
        trainNumber: "11111",
        startDate: "2026-12-18",
        runId: RUN_A,
        fromStation: "ORG",
        toStation: "CHG",
        coach: null,
      },
      {
        trainNumber: "22222",
        startDate: "2026-12-18",
        runId: RUN_B,
        fromStation: "CHG",
        toStation: "MID",
        coach: null,
      },
      {
        trainNumber: "33333",
        startDate: "2026-12-19",
        runId: RUN_C,
        fromStation: "MID",
        toStation: "HOME",
        coach: null,
      },
    ],
    reference: {
      fetchedAt: "2026-12-18T17:30:02+05:30",
      delayProfiles: {},
      connections: [
        connectionRef("CHG", {
          platformCount: 6,
          alternatives: [
            // Reaches MID in time for train C (01:50)...
            {
              trainNumber: "44401",
              scheduledDeparture: at("23:30"),
              scheduledArrival: at("01:20", 19),
            },
            // ...and one that gets there too late for it.
            {
              trainNumber: "44402",
              scheduledDeparture: at("23:50"),
              scheduledArrival: at("01:48", 19),
            },
          ],
        }),
        connectionRef("MID", { platformCount: 4 }),
      ],
    },
    verdict: null,
    alertState: null,
    pushCount: 0,
    ...overrides,
  };
}

function updatesOf(...updates: TrainRunUpdated[]): Map<string, TrainRunUpdated | null> {
  const map = new Map<string, TrainRunUpdated | null>([
    [RUN_A, null],
    [RUN_B, null],
    [RUN_C, null],
  ]);
  for (const u of updates) map.set(u.runId, u);
  return map;
}

function evaluate(
  trip: Trip,
  updates: Map<string, TrainRunUpdated | null>,
  options: { now?: string; fresh?: string[] } = {},
) {
  return evaluateJourney({
    trip,
    updates,
    now: parseIso(options.now ?? NOW),
    freshRunIds: new Set(options.fresh ?? []),
    samples: 1500,
    foggyNight: true,
  });
}

/** A previous verdict for both changes, in the given states. */
function previousVerdict(states: [AlertState, AlertState], focus: number): Trip["verdict"] {
  const trip = makeTrip();
  const first = evaluate(trip, updatesOf(trainA(), trainB(), trainC()));
  const [c0, c1] = first.verdict.connections as [ConnectionVerdict, ConnectionVerdict];
  return {
    updatedAt: "2026-12-18T20:30:00+05:30",
    missProbability: 0.2,
    focus,
    connections: [
      { ...c0, state: states[0] },
      { ...c1, state: states[1] },
    ],
  };
}

describe("journeyState", () => {
  it("talks about the worst open change, the earliest on a tie", () => {
    expect(journeyState(["ON_TRACK", "AT_RISK", "WATCH"])).toEqual({ state: "AT_RISK", focus: 1 });
    expect(journeyState(["WATCH", "WATCH"])).toEqual({ state: "WATCH", focus: 0 });
    expect(journeyState(["MADE", "ON_TRACK", "ON_TRACK"])).toEqual({ state: "ON_TRACK", focus: 1 });
  });

  it("is missed once any change is missed, and made once all are", () => {
    expect(journeyState(["MADE", "MISSED", "LIKELY_MISSED"])).toEqual({
      state: "MISSED",
      focus: 1,
    });
    expect(journeyState(["MADE", "MADE"])).toEqual({ state: "MADE", focus: 1 });
  });
});

describe("evaluateJourney", () => {
  it("judges every change, and the whole journey is no safer than its weakest change", () => {
    const result = evaluate(makeTrip(), updatesOf(trainA(), trainB(), trainC()));
    const [c0, c1] = result.verdict.connections;

    expect(result.verdict.connections.map((c) => c.station)).toEqual(["CHG", "MID"]);
    expect(result.alertState).toBe("ON_TRACK");
    expect(result.focus).toBe(0);
    expect(c0?.scheduledDeparture).toBe(at("22:40"));
    expect(c1?.scheduledDeparture).toBe(at("01:50", 19));

    const p0 = c0?.missProbability ?? 0;
    const p1 = c1?.missProbability ?? 0;
    const journey = result.verdict.missProbability;
    expect(journey).toBeGreaterThanOrEqual(Math.max(p0, p1));
    // Shared fog links the changes, so missing both is likelier than chance: the union is at
    // most what independent changes would give (plus Monte Carlo noise).
    expect(journey).toBeLessThanOrEqual(1 - (1 - p0) * (1 - p1) + 0.02);
  });

  it("follows the worst change, not the first one", () => {
    const cancelledC = trainC({ exceptions: [{ type: "cancelled" }] });
    const result = evaluate(makeTrip(), updatesOf(trainA(), trainB(), cancelledC));

    expect(result.verdict.connections[0]?.state).toBe("ON_TRACK");
    expect(result.verdict.connections[1]?.state).toBe("LIKELY_MISSED");
    expect(result.alertState).toBe("LIKELY_MISSED");
    expect(result.focus).toBe(1);
    expect(result.verdict.missProbability).toBe(1);
    expect(result.outcomes[1]?.immediateAlert).toBe(true);
  });

  it("escalates a change only on fresh news about its own trains", () => {
    // Train B is 80 min late: the change at MID is very likely missed.
    const lateB = trainB({ delayMinutes: 80 });
    const updates = updatesOf(trainA(), lateB, trainC());

    const tick = evaluate(makeTrip(), updates, { fresh: [RUN_A] });
    expect(tick.verdict.connections[1]?.missProbability).toBeGreaterThan(0.85);
    expect(tick.verdict.connections[1]?.state).toBe("WATCH");

    const news = evaluate(makeTrip(), updates, { fresh: [RUN_B] });
    expect(news.verdict.connections[1]?.state).toBe("LIKELY_MISSED");
    expect(news.focus).toBe(1);
  });

  it("marks a change made once the onward train leaves with time to spare", () => {
    const result = evaluate(
      makeTrip({ verdict: previousVerdict(["AT_RISK", "ON_TRACK"], 0), alertState: "AT_RISK" }),
      updatesOf(
        trainA({ now: "2026-12-18T22:45:00+05:30" }, { actualArrival: at("22:05") }),
        trainB({}, { actualDeparture: at("22:41") }),
        trainC(),
      ),
      { now: "2026-12-18T22:45:00+05:30" },
    );
    const [c0] = result.verdict.connections;
    expect(c0?.state).toBe("MADE");
    expect(c0?.missProbability).toBe(0);
    expect(c0?.decideBy).toBeNull();
    expect(result.focus).toBe(1);
    expect(result.alertState).toBe(result.verdict.connections[1]?.state);
  });

  it("marks a change missed when the onward train leaves first", () => {
    const result = evaluate(
      makeTrip(),
      updatesOf(
        trainA({}, { actualArrival: at("22:39") }),
        trainB({}, { actualDeparture: at("22:40") }),
        trainC(),
      ),
      { now: "2026-12-18T22:45:00+05:30" },
    );
    expect(result.verdict.connections[0]?.state).toBe("MISSED");
    expect(result.alertState).toBe("MISSED");
    expect(result.focus).toBe(0);
    expect(result.verdict.missProbability).toBe(1);
  });

  it("keeps a decided change exactly as it was, without simulating it again", () => {
    const previous = previousVerdict(["MADE", "ON_TRACK"], 1);
    const result = evaluate(
      makeTrip({ verdict: previous, alertState: "ON_TRACK" }),
      // Train A has no data any more: a re-simulation would say "insufficient data".
      updatesOf(trainB(), trainC()),
    );
    expect(result.verdict.connections[0]).toEqual(previous?.connections[0]);
    expect(result.focus).toBe(1);
  });

  it("checks each backup train against the next change", () => {
    const result = evaluate(makeTrip(), updatesOf(trainA(), trainB(), trainC()));
    const byTrain = Object.fromEntries(
      (result.verdict.connections[0]?.alternatives ?? []).map((a) => [
        a.trainNumber,
        a.keepsNextConnection,
      ]),
    );
    expect(byTrain).toEqual({ "44401": true, "44402": false });
    // The last change has no next one to keep.
    for (const alternative of result.verdict.connections[1]?.alternatives ?? []) {
      expect(alternative.keepsNextConnection).toBeNull();
    }
  });

  it("gives the same verdict for the same inputs", () => {
    const updates = updatesOf(trainA({ delayMinutes: 30 }), trainB(), trainC());
    expect(evaluate(makeTrip(), updates)).toEqual(evaluate(makeTrip(), updates));
  });

  it("waits for data on one change without losing the others", () => {
    const result = evaluate(makeTrip(), updatesOf(trainA(), trainB()));
    const [c0, c1] = result.verdict.connections;
    expect(c0?.reason).not.toMatch(/Insufficient data/);
    expect(c1?.reason).toMatch(/Insufficient data: missing scheduled stop times at MID/);
    expect(c1?.state).toBe("ON_TRACK");
  });
});

describe("simulateJourney", () => {
  it("gives a later change the same samples whether or not an earlier one is decided", () => {
    const trip = makeTrip();
    const input = {
      trip,
      connections: connectionsOf(trip.legs),
      updates: updatesOf(trainA({ delayMinutes: 20 }), trainB({ delayMinutes: 15 }), trainC()),
      now: parseIso(NOW),
      samples: 500,
      foggyNight: true,
    };
    const open = simulateJourney(input)[1];
    const afterFirstDecided = simulateJourney({ ...input, skip: new Set([0]) })[1];
    expect(afterFirstDecided).toEqual(open);
  });
});

describe("resolveConnection", () => {
  it("waits while the onward train hasn't left", () => {
    expect(resolveConnection("CHG", trainA({}, { actualArrival: at("22:05") }), trainB(), 8)).toBe(
      null,
    );
  });

  it("is missed when the arriving train was seen short of the station after the onward one left", () => {
    const stuck = trainA({
      lastStation: { code: "BEFORE", sequence: 36 },
      observedAt: "2026-12-18T22:45:00+05:30",
    });
    expect(resolveConnection("CHG", stuck, trainB({}, { actualDeparture: at("22:40") }), 8)).toBe(
      "MISSED",
    );
    // Seen short of the station only before the onward train left: not decided yet.
    const earlier = trainA({ lastStation: { code: "BEFORE", sequence: 36 } });
    expect(
      resolveConnection("CHG", earlier, trainB({}, { actualDeparture: at("22:40") }), 8),
    ).toBeNull();
  });
});

describe("buildReason", () => {
  const connection = {
    station: "CHG",
    departing: { trainNumber: "22222" },
  } as unknown as Parameters<typeof buildReason>[0];
  const late = { trainNumber: "11111", delayMinutes: 25 } as unknown as Parameters<
    typeof buildReason
  >[1];

  it("leads with the delay and keeps notes after it", () => {
    const reason = buildReason(
      connection,
      late,
      ["No platform data for CHG; using 12 min generic walk time."],
      "Next train: 33333.",
      "AT_RISK",
    );
    expect(reason).toBe(
      "Train 11111 is 25 min late. No platform data for CHG; using 12 min generic walk time. Next train: 33333.",
    );
  });

  it("falls back to the timetable sentence only when there is nothing else to say", () => {
    expect(buildReason(connection, null, [], "", "WATCH")).toBe(
      "Tracking connection from scheduled timetable.",
    );
    expect(buildReason(connection, null, ["Train 11111 is cancelled."], "", "WATCH")).toBe(
      "Train 11111 is cancelled.",
    );
  });
});

describe("withOnwardCheck", () => {
  it("is unknown without a next change", () => {
    const [alt] = withOnwardCheck(
      [
        {
          trainNumber: "1",
          departure: at("23:00"),
          makeProbability: 0.9,
          expectedArrival: at("23:50"),
          keepsNextConnection: true,
        },
      ],
      undefined,
    );
    expect(alt?.keepsNextConnection).toBeNull();
  });
});

describe("alerts for a journey with several changes", () => {
  function depsFor(trip: Trip, runs: TrainRunUpdated[]) {
    const state = { trip };
    const published: ConnectionRiskChanged[] = [];
    const sent: { text: string }[] = [];
    const deps: EngineDeps = {
      trips: {
        get: async () => state.trip,
        writeVerdict: async (_id, write) => {
          if (write.expectedPushCount !== state.trip.pushCount) return false;
          state.trip = {
            ...state.trip,
            verdict: write.verdict,
            alertState: write.alertState,
            pushCount: write.pushCount,
          };
          return true;
        },
      },
      trainRuns: {
        watcherTripIds: async () => [trip.tripId],
        getState: async (runId) => {
          const lastUpdate = runs.find((run) => run.runId === runId) ?? null;
          return lastUpdate
            ? { runId, trainNumber: lastUpdate.trainNumber, startDate: "", lastUpdate }
            : undefined;
        },
      },
      publisher: {
        publish: async (_type, details) => {
          published.push(...(details as ConnectionRiskChanged[]));
        },
      },
      alerts: {
        subscribeEmail: vi.fn(async () => {}),
        publish: async (alert) => {
          sent.push(alert);
          return "m";
        },
      },
    };
    return { deps, state, published, sent };
  }

  const wrap = (detail: TrainRunUpdated) => ({
    version: "0",
    id: "evt",
    "detail-type": DETAIL_TYPE.trainRunUpdated,
    source: "fogmode.ingest",
    account: "123456789012",
    time: detail.now,
    region: "ap-south-1",
    resources: [],
    detail,
  });

  it("pushes when the risk moves on to the next change", async () => {
    const now = "2026-12-18T22:45:00+05:30";
    const trip = makeTrip({
      alertState: "AT_RISK",
      pushCount: 1,
      verdict: previousVerdict(["AT_RISK", "AT_RISK"], 0),
    });
    // Train B left CHG with the passenger on it, but is now 50 min late into MID.
    const b = trainB(
      {
        now: "2026-12-18T22:44:00+05:30",
        observedAt: "2026-12-18T22:43:00+05:30",
        delayMinutes: 50,
      },
      { actualDeparture: at("22:41") },
    );
    const { deps, state, published, sent } = depsFor(trip, [b, trainC()]);

    await processIngestEvent(
      wrap(trainA({ now, observedAt: now }, { actualArrival: at("22:05") })),
      deps,
    );

    expect(state.trip.verdict?.connections[0]?.state).toBe("MADE");
    expect(state.trip.alertState).toBe("AT_RISK");
    expect(state.trip.verdict?.focus).toBe(1);
    expect(published).toHaveLength(1);
    const [event] = published;
    expect(event?.station).toBe("MID");
    expect(event?.connectionIndex).toBe(1);
    expect(event?.connectionCount).toBe(2);
    expect(event?.push).toBe(true);
    expect(event?.reason).toMatch(/^You made the change at CHG\./);
    assertMatchesContract(event, "connection-risk-changed");
    expect(sent[0]?.text).toContain("at MID, change 2 of 2");
    expect(state.trip.pushCount).toBe(2);
  });

  it("never evaluates a decided journey again", async () => {
    const trip = makeTrip({
      alertState: "MISSED",
      verdict: previousVerdict(["MISSED", "ON_TRACK"], 0),
    });
    const { deps, published } = depsFor(trip, [trainB(), trainC()]);
    const result = await processIngestEvent(wrap(trainA()), deps);
    expect(result.evaluated).toBe(0);
    expect(published).toEqual([]);
  });

  it("leaves a trip saved under the old contract alone", async () => {
    const old = { ...makeTrip(), schemaVersion: 1 } as unknown as Trip;
    const { deps, published } = depsFor(old, [trainB(), trainC()]);
    const result = await processIngestEvent(wrap(trainA()), deps);
    expect(result.evaluated).toBe(0);
    expect(published).toEqual([]);
  });

  it("writes a verdict that matches the trip contract", async () => {
    const { deps, state } = depsFor(makeTrip(), [trainB(), trainC()]);
    await processIngestEvent(wrap(trainA({ delayMinutes: 25 })), deps);
    assertMatchesContract(state.trip, "trip");
    expect(connectionsOf(state.trip.legs)).toHaveLength(
      state.trip.verdict?.connections.length ?? 0,
    );
  });
});

describe("renderMessage", () => {
  it("names the change, and says whether the backup keeps the next one", () => {
    const message = renderMessage(
      connectionRiskChanged({
        tripId: "t",
        now: parseIso(NOW),
        station: "CHG",
        connectionIndex: 0,
        connectionCount: 3,
        previousState: "WATCH",
        state: "AT_RISK",
        missProbability: 0.62,
        reason: "Train 11111 is 30 min late.",
        decideBy: parseIso("2026-12-18T21:45:00+05:30"),
        alternatives: [
          {
            trainNumber: "44401",
            departure: at("23:30"),
            makeProbability: 0.93,
            expectedArrival: at("01:20", 19),
            keepsNextConnection: true,
          },
        ],
        push: true,
      }),
    );
    expect(message.subject).toBe("Fog Mode: Connection at risk at CHG (62%)");
    expect(message.text).toContain("Connection at risk at CHG, change 1 of 3 (62%).");
    expect(message.text).toContain("keeps your next change");
  });

  it("quotes no odds once a change is decided", () => {
    const message = renderMessage(
      connectionRiskChanged({
        tripId: "t",
        now: parseIso(NOW),
        station: "MID",
        connectionIndex: 1,
        connectionCount: 2,
        previousState: "LIKELY_MISSED",
        state: "MISSED",
        missProbability: 1,
        reason: "Train 33333 left MID before you could make it.",
        decideBy: null,
        alternatives: [],
        push: true,
      }),
    );
    expect(message.subject).toBe("Fog Mode: Connection missed at MID");
    expect(message.text).not.toContain("%");
  });
});
