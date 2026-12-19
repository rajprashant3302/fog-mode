import type { TrainRunUpdated } from "@fogmode/contracts";
import { describe, expect, it } from "vitest";
import { parseIso } from "../../src/lib/clock";
import { percentile, sampleArrivalDelays } from "../../src/model/arrival";
import { sampleDepartureDelays } from "../../src/model/departure";
import { isFoggyNight, sampleFogFactors } from "../../src/model/fog";
import { seededRandom } from "../../src/model/random";

function makeBaseRun(runId: string, trainNumber: string, delayMinutes: number): TrainRunUpdated {
  return {
    schemaVersion: 2,
    runId,
    trainNumber,
    startDate: "2026-12-18",
    now: "2026-12-18T21:00:00+05:30",
    source: "live",
    observedAt: "2026-12-18T20:58:00+05:30",
    delayMinutes,
    lastStation: { code: "STN1", sequence: 10 },
    stops: [
      {
        code: "CHG",
        sequence: 18,
        scheduledArrival: "2026-12-18T22:10:00+05:30",
        scheduledDeparture: "2026-12-18T22:35:00+05:30",
        actualArrival: null,
        actualDeparture: null,
        platform: "4",
      },
    ],
    exceptions: [],
    error: null,
  };
}

describe("fog factor", () => {
  it("keeps clear-night multipliers tightly around 1.0", () => {
    const factors = sampleFogFactors(
      1000,
      seededRandom("trip_1", "2026-07-18T14:00:00+05:30"),
      false,
    );
    expect(factors).toHaveLength(1000);
    expect(Math.min(...factors)).toBeGreaterThanOrEqual(0.9);
    expect(Math.max(...factors)).toBeLessThanOrEqual(1.15);
  });

  it("gives foggy nights a heavier late tail than clear nights", () => {
    const clear = sampleFogFactors(
      1000,
      seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
      false,
    );
    const foggy = sampleFogFactors(1000, seededRandom("trip_1", "2026-12-18T21:00:00+05:30"), true);
    expect(percentile(foggy, 0.9)).toBeGreaterThan(percentile(clear, 0.9));
  });

  it("detects winter night hours in IST as foggy", () => {
    expect(isFoggyNight(parseIso("2026-12-18T22:30:00+05:30"))).toBe(true);
    expect(isFoggyNight(parseIso("2026-12-18T14:00:00+05:30"))).toBe(false);
  });

  it("scales both train 1 arrival and train 2 departure in the same direction", () => {
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const lowFog = Array.from({ length: 500 }, () => 1.0);
    const highFog = Array.from({ length: 500 }, () => 1.5);

    const a1Low = sampleArrivalDelays({
      update: makeBaseRun("12345#2026-12-18", "12345", 20),
      changeStation: "CHG",
      now,
      fogFactors: lowFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });
    const a1High = sampleArrivalDelays({
      update: makeBaseRun("12345#2026-12-18", "12345", 20),
      changeStation: "CHG",
      now,
      fogFactors: highFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });

    const d2Low = sampleDepartureDelays({
      update: makeBaseRun("67890#2026-12-18", "67890", 12),
      changeStation: "CHG",
      now,
      fogFactors: lowFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });
    const d2High = sampleDepartureDelays({
      update: makeBaseRun("67890#2026-12-18", "67890", 12),
      changeStation: "CHG",
      now,
      fogFactors: highFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });

    expect(percentile(a1High, 0.5)).toBeGreaterThan(percentile(a1Low, 0.5));
    expect(percentile(d2High, 0.5)).toBeGreaterThan(percentile(d2Low, 0.5));
  });
});
