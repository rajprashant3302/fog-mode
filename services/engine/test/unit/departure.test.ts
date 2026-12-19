import type { TrainRunUpdated } from "@fogmode/contracts";
import { describe, expect, it } from "vitest";
import { parseIso } from "../../src/lib/clock";
import { percentile } from "../../src/model/arrival";
import {
  MAX_CREDITED_DEPARTURE_DELAY_MINUTES,
  sampleDepartureDelays,
} from "../../src/model/departure";
import { seededRandom } from "../../src/model/random";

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
        code: "UP1",
        sequence: 10,
        scheduledArrival: "2026-12-18T19:00:00+05:30",
        scheduledDeparture: "2026-12-18T19:05:00+05:30",
        actualArrival: "2026-12-18T19:05:00+05:30",
        actualDeparture: "2026-12-18T19:10:00+05:30",
        platform: "1",
      },
      {
        code: "CHG",
        sequence: 18,
        scheduledArrival: "2026-12-18T22:25:00+05:30",
        scheduledDeparture: "2026-12-18T22:35:00+05:30",
        actualArrival: null,
        actualDeparture: null,
        platform: "4",
      },
    ],
    exceptions: [],
    error: null,
    ...overrides,
  };
}

const unitFog = Array.from({ length: 1000 }, () => 1);

describe("departure model D2", () => {
  it("exports a positive cap on credited train 2 delay", () => {
    expect(MAX_CREDITED_DEPARTURE_DELAY_MINUTES).toBeGreaterThan(0);
  });

  it("shifts departure later when train 2 has a moderate delay", () => {
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const onTime = sampleDepartureDelays({
      update: makeLeg2Update({ delayMinutes: 0 }),
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });
    const delayed = sampleDepartureDelays({
      update: makeLeg2Update({ delayMinutes: 15 }),
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });

    expect(percentile(delayed, 0.5)).toBeGreaterThan(percentile(onTime, 0.5));
  });

  it("caps how much train 2 delay we count on when delay is huge", () => {
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const hugelyDelayed = sampleDepartureDelays({
      update: makeLeg2Update({ delayMinutes: 150 }),
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });

    expect(percentile(hugelyDelayed, 0.5)).toBeLessThanOrEqual(
      MAX_CREDITED_DEPARTURE_DELAY_MINUTES,
    );
    expect(Math.max(...hugelyDelayed)).toBeLessThanOrEqual(MAX_CREDITED_DEPARTURE_DELAY_MINUTES);
  });

  it("uses exact departure delay when train 2 already left changeStation", () => {
    const now = parseIso("2026-12-18T23:30:00+05:30");
    const update = makeLeg2Update({
      stops: [
        {
          code: "CHG",
          sequence: 18,
          scheduledArrival: "2026-12-18T22:25:00+05:30",
          scheduledDeparture: "2026-12-18T22:35:00+05:30",
          actualArrival: "2026-12-18T23:10:00+05:30",
          actualDeparture: "2026-12-18T23:20:00+05:30",
          platform: "4",
        },
      ],
    });
    const samples = sampleDepartureDelays({
      update,
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T23:30:00+05:30"),
    });
    expect(samples.every((s) => s === 45)).toBe(true);
  });

  it("handles null update gracefully near scheduled departure", () => {
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const samples = sampleDepartureDelays({
      update: null,
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });
    expect(samples).toHaveLength(unitFog.length);
    expect(percentile(samples, 0.5)).toBeGreaterThanOrEqual(0);
    expect(percentile(samples, 0.5)).toBeLessThanOrEqual(5);
  });
});
