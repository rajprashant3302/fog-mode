import type { TrainRunUpdated, Trip } from "@fogmode/contracts";
import { describe, expect, it } from "vitest";
import { parseIso } from "../../src/lib/clock";
import { seededRandom } from "../../src/model/random";
import { missProbability, simulateConnection } from "../../src/model/simulate";
import { connectionRef, firstInput } from "../support/journey";

/** A two-train trip changing at `changeStation` (CHG unless given). */
function makeTrip({
  changeStation = "CHG",
  ...overrides
}: Partial<Trip> & { changeStation?: string } = {}): Trip {
  return {
    schemaVersion: 2,
    tripId: "trip_sim_1",
    createdAt: "2026-12-18T17:30:00+05:30",
    expiresAt: 1797716700,
    contact: { email: null, telegramChatId: null },
    personFactor: "luggage",
    legs: [
      {
        trainNumber: "12345",
        startDate: "2026-12-18",
        runId: "12345#2026-12-18",
        fromStation: "ORG",
        toStation: changeStation,
        coach: "B3",
      },
      {
        trainNumber: "67890",
        startDate: "2026-12-18",
        runId: "67890#2026-12-18",
        fromStation: changeStation,
        toStation: "HOME",
        coach: "S4",
      },
    ],
    reference: {
      fetchedAt: "2026-12-18T17:30:02+05:30",
      delayProfiles: {},
      connections: [connectionRef(changeStation)],
    },
    verdict: null,
    alertState: null,
    pushCount: 0,
    ...overrides,
  };
}

function makeLeg1(overrides: Partial<TrainRunUpdated> = {}): TrainRunUpdated {
  return {
    schemaVersion: 2,
    runId: "12345#2026-12-18",
    trainNumber: "12345",
    startDate: "2026-12-18",
    now: "2026-12-18T21:00:00+05:30",
    source: "live",
    observedAt: "2026-12-18T20:58:00+05:30",
    delayMinutes: 10,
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

function makeLeg2(overrides: Partial<TrainRunUpdated> = {}): TrainRunUpdated {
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

describe("simulation wiring (A1 + D2 + T + fog)", () => {
  it("computes missProbability from the real models and repeats deterministically", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");

    const p1 = missProbability(
      firstInput({ trip, leg1Update: makeLeg1(), leg2Update: makeLeg2(), now }),
    );
    const p2 = missProbability(
      firstInput({ trip, leg1Update: makeLeg1(), leg2Update: makeLeg2(), now }),
    );

    expect(p1).toBeGreaterThanOrEqual(0);
    expect(p1).toBeLessThanOrEqual(1);
    expect(p1).toBe(p2);
  });

  it("raises missProbability when train 1 delay grows", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");

    const lowDelay = missProbability(
      firstInput({
        trip,
        leg1Update: makeLeg1({ delayMinutes: 0 }),
        leg2Update: makeLeg2(),
        now,
      }),
    );
    const highDelay = missProbability(
      firstInput({
        trip,
        leg1Update: makeLeg1({ delayMinutes: 40 }),
        leg2Update: makeLeg2(),
        now,
      }),
    );

    expect(highDelay).toBeGreaterThan(lowDelay);
  });

  it("widens arrivalRange and lowers confidence when train 1 updates go stale", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:40:00+05:30");

    const fresh = simulateConnection(
      firstInput({
        trip,
        leg1Update: makeLeg1({
          source: "live",
          observedAt: "2026-12-18T21:38:00+05:30",
          delayMinutes: 20,
        }),
        leg2Update: makeLeg2(),
        now,
      }),
    );
    const stale = simulateConnection(
      firstInput({
        trip,
        leg1Update: makeLeg1({
          source: "stale",
          observedAt: "2026-12-18T20:20:00+05:30",
          delayMinutes: 20,
        }),
        leg2Update: makeLeg2(),
        now,
      }),
    );

    expect(fresh.kind).toBe("ok");
    expect(stale.kind).toBe("ok");
    if (fresh.kind === "ok" && stale.kind === "ok") {
      const freshWidth = Date.parse(fresh.arrivalRange.p90) - Date.parse(fresh.arrivalRange.p10);
      const staleWidth = Date.parse(stale.arrivalRange.p90) - Date.parse(stale.arrivalRange.p10);
      expect(staleWidth).toBeGreaterThan(freshWidth);
    }
  });

  it("credits train 2 delay only up to the safety cap", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");

    // Train 1 is 55 min late -> arrival ~22:55, transfer ~12 min -> ready ~23:07.
    // Train 2 scheduled at 22:40: even if Train 2 reports 120 min late, cap (30 min) keeps
    // credited departure <= 23:10, so missProbability stays substantial rather than 0.
    const leg1 = makeLeg1({ delayMinutes: 55 });
    const pOnTimeLeg2 = missProbability(
      firstInput({
        trip,
        leg1Update: leg1,
        leg2Update: makeLeg2({ delayMinutes: 0 }),
        now,
      }),
    );
    const pModerateLeg2 = missProbability(
      firstInput({
        trip,
        leg1Update: leg1,
        leg2Update: makeLeg2({ delayMinutes: 25 }),
        now,
      }),
    );
    const pHugeLeg2 = missProbability(
      firstInput({
        trip,
        leg1Update: leg1,
        leg2Update: makeLeg2({ delayMinutes: 120 }),
        now,
      }),
    );

    expect(pModerateLeg2).toBeLessThan(pOnTimeLeg2);
    expect(pHugeLeg2).toBeGreaterThan(0.2);
  });

  it("returns insufficient_data when scheduled times at changeStation are missing", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");

    const result = simulateConnection(
      firstInput({
        trip,
        leg1Update: makeLeg1({ stops: [] }),
        leg2Update: makeLeg2(),
        now,
      }),
    );

    expect(result.kind).toBe("insufficient_data");
  });

  it("calls the connection lost when the onward train is cancelled and no longer stops there", () => {
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const result = simulateConnection(
      firstInput({
        trip: makeTrip(),
        leg1Update: makeLeg1(),
        leg2Update: makeLeg2({
          stops: [],
          exceptions: [{ type: "cancelled" }],
        }),
        now,
      }),
    );

    expect(result).toMatchObject({ kind: "ok", missProbability: 1, immediateAlert: true });
    // Backups are ranked from when train 1 gets in: 22:00 plus its 10 minutes' delay.
    expect(result.kind === "ok" && result.arrivalRange.p50).toBe("2026-12-18T22:10:00+05:30");
  });

  it("notes missing station profile when falling back to 12-minute transfer time", () => {
    const trip = makeTrip({ changeStation: "ZZZZ" });
    const now = parseIso("2026-12-18T21:00:00+05:30");

    const result = simulateConnection(
      firstInput({
        trip,
        leg1Update: makeLeg1({
          stops: [
            {
              code: "ZZZZ",
              sequence: 38,
              scheduledArrival: "2026-12-18T22:00:00+05:30",
              scheduledDeparture: "2026-12-18T22:10:00+05:30",
              actualArrival: null,
              actualDeparture: null,
              platform: "5",
            },
          ],
        }),
        leg2Update: makeLeg2({
          stops: [
            {
              code: "ZZZZ",
              sequence: 18,
              scheduledArrival: "2026-12-18T22:30:00+05:30",
              scheduledDeparture: "2026-12-18T22:40:00+05:30",
              actualArrival: null,
              actualDeparture: null,
              platform: "2",
            },
          ],
        }),
        now,
      }),
    );

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.usedFallbackTransfer).toBe(true);
      expect(result.transferMinutes.p50).toBeGreaterThanOrEqual(10);
      expect(result.notes.some((n) => n.toLowerCase().includes("station profile"))).toBe(true);
    }
  });

  it("is bit-for-bit repeatable from (tripId, now) and supports an injected seeded random", () => {
    const trip = makeTrip();
    const leg1 = makeLeg1({ delayMinutes: 25 });
    const leg2 = makeLeg2({ delayMinutes: 5 });
    const now = parseIso("2026-12-18T21:00:00+05:30");

    const runA = simulateConnection(firstInput({ trip, leg1Update: leg1, leg2Update: leg2, now }));
    const runB = simulateConnection(firstInput({ trip, leg1Update: leg1, leg2Update: leg2, now }));
    expect(runA).toEqual(runB);

    const customA = simulateConnection(
      firstInput({
        trip,
        leg1Update: leg1,
        leg2Update: leg2,
        now,
        random: seededRandom("custom-seed", "2026-12-18T21:00:00+05:30"),
      }),
    );
    const customB = simulateConnection(
      firstInput({
        trip,
        leg1Update: leg1,
        leg2Update: leg2,
        now,
        random: seededRandom("custom-seed", "2026-12-18T21:00:00+05:30"),
      }),
    );
    expect(customA).toEqual(customB);

    const otherMoment = simulateConnection(
      firstInput({
        trip,
        leg1Update: leg1,
        leg2Update: leg2,
        now: parseIso("2026-12-18T21:01:00+05:30"),
      }),
    );
    if (runA.kind === "ok" && otherMoment.kind === "ok") {
      expect(runA.slackMinutes).not.toEqual(otherMoment.slackMinutes);
    }
  });

  it("uses measured/assumed station profile instead of 12-min fallback when platforms and coaches are known", () => {
    const trip = makeTrip({
      changeStation: "CNB",
      personFactor: "light",
      reference: {
        fetchedAt: "2026-12-18T17:30:02+05:30",
        delayProfiles: {},
        connections: [
          connectionRef("CNB", {
            arriving: { platform: "1", coachIndex: 10, totalCoaches: 20 },
            departing: { platform: "1", coachIndex: 12, totalCoaches: 20 },
          }),
        ],
      },
    });
    const leg1 = makeLeg1({
      stops: [
        {
          code: "CNB",
          sequence: 38,
          scheduledArrival: "2026-12-18T22:00:00+05:30",
          scheduledDeparture: "2026-12-18T22:10:00+05:30",
          actualArrival: null,
          actualDeparture: null,
          platform: "1",
        },
      ],
    });
    const leg2 = makeLeg2({
      stops: [
        {
          code: "CNB",
          sequence: 18,
          scheduledArrival: "2026-12-18T22:30:00+05:30",
          scheduledDeparture: "2026-12-18T22:40:00+05:30",
          actualArrival: null,
          actualDeparture: null,
          platform: "1",
        },
      ],
    });

    const result = simulateConnection(
      firstInput({
        trip,
        leg1Update: leg1,
        leg2Update: leg2,
        now: parseIso("2026-12-18T21:00:00+05:30"),
      }),
    );

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.usedFallbackTransfer).toBe(false);
      // Same platform, 2 coaches apart (48 m) + 2 min fixed => ~2.7 min, far below 12-min fallback.
      expect(result.transferMinutes.p50).toBeLessThan(6);
    }
  });

  it("scales generic fallback walk time by personFactor while keeping solo passengers unchanged", () => {
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const baseRef = {
      fetchedAt: "2026-12-18T17:30:02+05:30",
      delayProfiles: {},
      connections: [connectionRef("ZZZZ")] as Trip["reference"]["connections"],
    };

    const solo = simulateConnection(
      firstInput({
        trip: makeTrip({ changeStation: "ZZZZ", personFactor: "light", reference: baseRef }),
        leg1Update: makeLeg1({
          stops: [
            {
              code: "ZZZZ",
              sequence: 38,
              scheduledArrival: "2026-12-18T22:00:00+05:30",
              scheduledDeparture: "2026-12-18T22:10:00+05:30",
              actualArrival: null,
              actualDeparture: null,
              platform: null,
            },
          ],
        }),
        leg2Update: makeLeg2({
          stops: [
            {
              code: "ZZZZ",
              sequence: 18,
              scheduledArrival: "2026-12-18T22:30:00+05:30",
              scheduledDeparture: "2026-12-18T22:40:00+05:30",
              actualArrival: null,
              actualDeparture: null,
              platform: null,
            },
          ],
        }),
        now,
      }),
    );

    const luggage = simulateConnection(
      firstInput({
        trip: makeTrip({ changeStation: "ZZZZ", personFactor: "luggage", reference: baseRef }),
        leg1Update: makeLeg1({
          stops: [
            {
              code: "ZZZZ",
              sequence: 38,
              scheduledArrival: "2026-12-18T22:00:00+05:30",
              scheduledDeparture: "2026-12-18T22:10:00+05:30",
              actualArrival: null,
              actualDeparture: null,
              platform: null,
            },
          ],
        }),
        leg2Update: makeLeg2({
          stops: [
            {
              code: "ZZZZ",
              sequence: 18,
              scheduledArrival: "2026-12-18T22:30:00+05:30",
              scheduledDeparture: "2026-12-18T22:40:00+05:30",
              actualArrival: null,
              actualDeparture: null,
              platform: null,
            },
          ],
        }),
        now,
      }),
    );

    const wheelchair = simulateConnection(
      firstInput({
        trip: makeTrip({ changeStation: "ZZZZ", personFactor: "wheelchair", reference: baseRef }),
        leg1Update: makeLeg1({
          stops: [
            {
              code: "ZZZZ",
              sequence: 38,
              scheduledArrival: "2026-12-18T22:00:00+05:30",
              scheduledDeparture: "2026-12-18T22:10:00+05:30",
              actualArrival: null,
              actualDeparture: null,
              platform: null,
            },
          ],
        }),
        leg2Update: makeLeg2({
          stops: [
            {
              code: "ZZZZ",
              sequence: 18,
              scheduledArrival: "2026-12-18T22:30:00+05:30",
              scheduledDeparture: "2026-12-18T22:40:00+05:30",
              actualArrival: null,
              actualDeparture: null,
              platform: null,
            },
          ],
        }),
        now,
      }),
    );

    expect(solo.kind).toBe("ok");
    expect(luggage.kind).toBe("ok");
    expect(wheelchair.kind).toBe("ok");
    if (solo.kind === "ok" && luggage.kind === "ok" && wheelchair.kind === "ok") {
      // Solo passenger keeps the 12-min baseline transfer.
      expect(solo.transferMinutes.p50).toBeGreaterThanOrEqual(11);
      expect(solo.transferMinutes.p50).toBeLessThanOrEqual(14);
      // Heavy luggage and wheelchair get longer generic transfers.
      expect(luggage.transferMinutes.p50).toBeGreaterThan(solo.transferMinutes.p50);
      expect(wheelchair.transferMinutes.p50).toBeGreaterThan(solo.transferMinutes.p50);
      expect(
        wheelchair.notes.some(
          (n) =>
            n.toLowerCase().includes("generic walk") &&
            n.toLowerCase().includes("scaled") &&
            n.toLowerCase().includes("wheelchair"),
        ),
      ).toBe(true);
    }
  });
});
