import type { TrainRunUpdated, Trip } from "@fogmode/contracts";
import { describe, expect, it } from "vitest";
import { parseIso } from "../../src/lib/clock";
import { evaluateExceptions } from "../../src/model/exceptions";
import { simulateConnection } from "../../src/model/simulate";
import { connectionRef, firstExceptionInput, firstInput } from "../support/journey";

function makeTrip(): Trip {
  return {
    schemaVersion: 2,
    tripId: "trip_exc_1",
    createdAt: "2026-12-18T17:30:00+05:30",
    expiresAt: 1797716700,
    contact: { email: null, telegramChatId: null },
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
              scheduledDeparture: "2026-12-18T23:45:00+05:30",
              scheduledArrival: "2026-12-19T03:00:00+05:30",
            },
          ],
          platformCount: 6,
        }),
      ],
    },
    verdict: null,
    alertState: null,
    pushCount: 0,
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

describe("exception rules", () => {
  it("train 1 cancelled forces LIKELY_MISSED with P_miss = 1 and immediate alert", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const leg1 = makeLeg1({ exceptions: [{ type: "cancelled" }] });

    const sim = simulateConnection(
      firstInput({ trip, leg1Update: leg1, leg2Update: makeLeg2(), now }),
    );
    expect(sim.kind).toBe("ok");
    if (sim.kind === "ok") {
      expect(sim.missProbability).toBe(1);
      expect(sim.overrideState).toBe("LIKELY_MISSED");
      expect(sim.immediateAlert).toBe(true);
      expect(sim.notes.some((n) => n.toLowerCase().includes("cancelled"))).toBe(true);
    }
  });

  it("train 1 diverted past changeStation (missing from stops) forces LIKELY_MISSED", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const leg1 = makeLeg1({
      stops: [
        {
          code: "ALT1",
          sequence: 38,
          scheduledArrival: "2026-12-18T22:15:00+05:30",
          scheduledDeparture: "2026-12-18T22:20:00+05:30",
          actualArrival: null,
          actualDeparture: null,
          platform: null,
        },
      ],
      exceptions: [{ type: "diverted", details: "Diverted via ALT1" }],
    });

    const sim = simulateConnection(
      firstInput({ trip, leg1Update: leg1, leg2Update: makeLeg2(), now }),
    );
    expect(sim.kind).toBe("ok");
    if (sim.kind === "ok") {
      expect(sim.missProbability).toBe(1);
      expect(sim.overrideState).toBe("LIKELY_MISSED");
      expect(sim.immediateAlert).toBe(true);
    }
  });

  it("train 1 diverted with unclear impact widens uncertainty and explains in reasons instead of guessing", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const baseline = simulateConnection(
      firstInput({
        trip,
        leg1Update: makeLeg1({ delayMinutes: 5 }),
        leg2Update: makeLeg2(),
        now,
      }),
    );
    const ambiguous = simulateConnection(
      firstInput({
        trip,
        leg1Update: makeLeg1({
          delayMinutes: 5,
          exceptions: [{ type: "diverted", details: "Diverted route" }],
        }),
        leg2Update: makeLeg2(),
        now,
      }),
    );

    expect(baseline.kind).toBe("ok");
    expect(ambiguous.kind).toBe("ok");
    if (baseline.kind === "ok" && ambiguous.kind === "ok") {
      expect(ambiguous.overrideState).toBeNull();
      expect(ambiguous.uncertainDiversion).toBe(true);
      expect(ambiguous.notes.some((n) => n.toLowerCase().includes("diverted"))).toBe(true);
      const baseWidth =
        Date.parse(baseline.arrivalRange.p90) - Date.parse(baseline.arrivalRange.p10);
      const ambigWidth =
        Date.parse(ambiguous.arrivalRange.p90) - Date.parse(ambiguous.arrivalRange.p10);
      expect(ambigWidth).toBeGreaterThan(baseWidth);
    }
  });

  it("train 2 cancelled forces LIKELY_MISSED and immediate alert", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const leg2 = makeLeg2({ exceptions: [{ type: "cancelled" }] });

    const sim = simulateConnection(
      firstInput({ trip, leg1Update: makeLeg1(), leg2Update: leg2, now }),
    );
    expect(sim.kind).toBe("ok");
    if (sim.kind === "ok") {
      expect(sim.missProbability).toBe(1);
      expect(sim.overrideState).toBe("LIKELY_MISSED");
      expect(sim.immediateAlert).toBe(true);
    }
  });

  it("train 2 rescheduled recomputes using the new departure without the normal delay cap", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");
    // Train 1 is 60 min late (arrives ~23:00). Normally Train 2 (scheduled 22:40) delay is capped at 30 min.
    // When Train 2 is officially rescheduled to 00:15, passenger has much higher chance than under the cap.
    const leg1 = makeLeg1({ delayMinutes: 60 });
    const simWithoutReschedule = simulateConnection(
      firstInput({
        trip,
        leg1Update: leg1,
        leg2Update: makeLeg2({ delayMinutes: 95 }),
        now,
      }),
    );
    const leg2Rescheduled = makeLeg2({
      delayMinutes: 95,
      exceptions: [{ type: "rescheduled", details: "Rescheduled to 2026-12-19T00:15:00+05:30" }],
    });

    const sim = simulateConnection(
      firstInput({ trip, leg1Update: leg1, leg2Update: leg2Rescheduled, now }),
    );
    expect(simWithoutReschedule.kind).toBe("ok");
    expect(sim.kind).toBe("ok");
    if (simWithoutReschedule.kind === "ok" && sim.kind === "ok") {
      expect(sim.missProbability).toBeLessThan(simWithoutReschedule.missProbability);
      expect(sim.missProbability).toBeLessThan(0.15);
      expect(sim.notes.some((n) => n.toLowerCase().includes("rescheduled"))).toBe(true);
    }
  });

  it("reads a reschedule at the origin as a shift, not as the departure at the change", () => {
    // Train 2 starts at ORG2 at 20:00 and reaches CHG at 22:40; the origin moves to 21:00.
    const leg2 = makeLeg2({
      delayMinutes: 0,
      stops: [
        {
          code: "ORG2",
          sequence: 1,
          scheduledArrival: null,
          scheduledDeparture: "2026-12-18T20:00:00+05:30",
          actualArrival: null,
          actualDeparture: null,
          platform: null,
        },
        ...makeLeg2().stops,
      ],
      exceptions: [
        {
          type: "rescheduled",
          stationCode: "ORG2",
          details: "Rescheduled to 2026-12-18T21:00:00+05:30",
        },
      ],
    });
    const result = evaluateExceptions(
      firstExceptionInput({ trip: makeTrip(), leg1Update: makeLeg1(), leg2Update: leg2 }),
    );
    expect(result.rescheduledDepartureIso).toBeNull();
    expect(result.rescheduledDelayMinutes).toBe(60);
  });

  it("partially_cancelled affecting changeStation is treated as cancelled", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const leg1 = makeLeg1({
      exceptions: [{ type: "partially_cancelled", stationCode: "CHG" }],
    });

    const sim = simulateConnection(
      firstInput({ trip, leg1Update: leg1, leg2Update: makeLeg2(), now }),
    );
    expect(sim.kind).toBe("ok");
    if (sim.kind === "ok") {
      expect(sim.missProbability).toBe(1);
      expect(sim.overrideState).toBe("LIKELY_MISSED");
      expect(sim.immediateAlert).toBe(true);
    }
  });

  it("partially_cancelled at an unrelated station is ignored for P_miss and noted in reasons", () => {
    const trip = makeTrip();
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const leg1 = makeLeg1({
      delayMinutes: 0,
      exceptions: [{ type: "partially_cancelled", stationCode: "FAR_END" }],
    });

    const sim = simulateConnection(
      firstInput({ trip, leg1Update: leg1, leg2Update: makeLeg2(), now }),
    );
    const exc = evaluateExceptions(
      firstExceptionInput({ trip, leg1Update: leg1, leg2Update: makeLeg2() }),
    );

    expect(exc.overrideState).toBeNull();
    expect(sim.kind).toBe("ok");
    if (sim.kind === "ok") {
      expect(sim.missProbability).toBeLessThan(0.2);
      expect(sim.notes.some((n) => n.includes("FAR_END"))).toBe(true);
    }
  });
});
