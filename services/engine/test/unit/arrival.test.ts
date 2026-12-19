import type { TrainRunUpdated } from "@fogmode/contracts";
import { describe, expect, it } from "vitest";
import { parseIso } from "../../src/lib/clock";
import {
  buildArrivalRange,
  percentile,
  STALENESS_GROWTH_PER_MIN,
  sampleArrivalDelays,
} from "../../src/model/arrival";
import { seededRandom } from "../../src/model/random";

function makeUpdate(overrides: Partial<TrainRunUpdated> = {}): TrainRunUpdated {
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
        code: "STN1",
        sequence: 31,
        scheduledArrival: "2026-12-18T20:05:00+05:30",
        scheduledDeparture: "2026-12-18T20:10:00+05:30",
        actualArrival: "2026-12-18T20:45:00+05:30",
        actualDeparture: "2026-12-18T20:50:00+05:30",
        platform: "2",
      },
      {
        code: "CHG",
        sequence: 38,
        scheduledArrival: "2026-12-18T22:10:00+05:30",
        scheduledDeparture: "2026-12-18T22:20:00+05:30",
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

const unitFog = Array.from({ length: 1000 }, () => 1);

describe("arrival model A1", () => {
  it("exports a positive named staleness growth rate assumption", () => {
    expect(STALENESS_GROWTH_PER_MIN).toBeGreaterThan(0);
  });

  it("produces ordered p10 <= p50 <= p90 arrival timestamps around observed delay", () => {
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const samples = sampleArrivalDelays({
      update: makeUpdate({ delayMinutes: 40 }),
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });
    const range = buildArrivalRange("2026-12-18T22:10:00+05:30", samples);

    expect(Date.parse(range.p10)).toBeLessThanOrEqual(Date.parse(range.p50));
    expect(Date.parse(range.p50)).toBeLessThanOrEqual(Date.parse(range.p90));
    // Scheduled 22:10 + 40 min delay = ~22:50
    expect(Date.parse(range.p50)).toBeGreaterThanOrEqual(Date.parse("2026-12-18T22:40:00+05:30"));
  });

  it("widens the p10..p90 arrival range when updates go stale / silent", () => {
    const now = parseIso("2026-12-18T21:45:00+05:30");
    const freshSamples = sampleArrivalDelays({
      update: makeUpdate({
        source: "live",
        observedAt: "2026-12-18T21:43:00+05:30",
        now: "2026-12-18T21:45:00+05:30",
      }),
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:45:00+05:30"),
    });
    const staleSamples = sampleArrivalDelays({
      update: makeUpdate({
        source: "stale",
        observedAt: "2026-12-18T20:45:00+05:30",
        now: "2026-12-18T21:45:00+05:30",
      }),
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:45:00+05:30"),
    });

    const freshWidth = percentile(freshSamples, 0.9) - percentile(freshSamples, 0.1);
    const staleWidth = percentile(staleSamples, 0.9) - percentile(staleSamples, 0.1);
    expect(staleWidth).toBeGreaterThan(freshWidth);
  });

  it("narrows the range when a fresh phone GPS fix replaces stale silence", () => {
    const now = parseIso("2026-12-18T21:50:00+05:30");
    const staleSamples = sampleArrivalDelays({
      update: makeUpdate({
        source: "stale",
        observedAt: "2026-12-18T20:30:00+05:30",
      }),
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:50:00+05:30"),
    });
    const phoneSamples = sampleArrivalDelays({
      update: makeUpdate({
        source: "phone",
        observedAt: "2026-12-18T21:49:30+05:30",
        delayMinutes: 55,
      }),
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:50:00+05:30"),
    });

    const staleWidth = percentile(staleSamples, 0.9) - percentile(staleSamples, 0.1);
    const phoneWidth = percentile(phoneSamples, 0.9) - percentile(phoneSamples, 0.1);
    expect(phoneWidth).toBeLessThan(staleWidth);
  });

  it("adds no silence penalty when nothing has been observed yet", () => {
    // Hours after the origin, every stop is "due" but there is no report to be overdue from.
    const schedule = makeUpdate({
      source: "schedule",
      observedAt: null,
      delayMinutes: null,
      lastStation: null,
      stops: [
        { ...makeUpdate().stops[0], actualArrival: null, actualDeparture: null } as never,
        makeUpdate().stops[1] as never,
      ],
    });
    const samples = sampleArrivalDelays({
      update: schedule,
      changeStation: "CHG",
      now: parseIso("2026-12-18T21:00:00+05:30"),
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });
    // Centred on the timetable (no profile), not 50 minutes late from STN1's 20:05.
    expect(Math.abs(percentile(samples, 0.5))).toBeLessThan(10);
  });

  it("widens further for schedule-only data with no observations yet", () => {
    const now = parseIso("2026-12-18T21:00:00+05:30");
    const freshSamples = sampleArrivalDelays({
      update: makeUpdate({
        source: "live",
        observedAt: "2026-12-18T20:59:00+05:30",
      }),
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });
    const scheduleSamples = sampleArrivalDelays({
      update: makeUpdate({
        source: "schedule",
        observedAt: null,
        delayMinutes: null,
        lastStation: null,
      }),
      changeStation: "CHG",
      now,
      fogFactors: unitFog,
      random: seededRandom("trip_1", "2026-12-18T21:00:00+05:30"),
    });

    const freshWidth = percentile(freshSamples, 0.9) - percentile(freshSamples, 0.1);
    const scheduleWidth = percentile(scheduleSamples, 0.9) - percentile(scheduleSamples, 0.1);
    expect(scheduleWidth).toBeGreaterThan(freshWidth);
  });
});
