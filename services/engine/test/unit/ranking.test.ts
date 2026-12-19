import type { ConnectionReference } from "@fogmode/contracts";
import { describe, expect, it } from "vitest";
import {
  ALTERNATIVE_SAFETY_MARGIN_MINUTES,
  computeDecideBy,
  rankAlternatives,
  rankAlternativesDetailed,
  SCHEDULED_UNKNOWN_DELAY_LABEL,
  toContractAlternatives,
} from "../../src/alternatives/ranking";
import { parseIso } from "../../src/lib/clock";

const readySamplesAt = (isoTimes: readonly string[]) => isoTimes.map(parseIso);

describe("rankAlternatives", () => {
  it("labels every option 'scheduled, live delay unknown' and marks Safe only with safety margin", () => {
    // Ready around 22:30.
    const ready = readySamplesAt([
      "2026-12-18T22:25:00+05:30",
      "2026-12-18T22:30:00+05:30",
      "2026-12-18T22:35:00+05:30",
      "2026-12-18T22:32:00+05:30",
      "2026-12-18T22:28:00+05:30",
    ]);

    const scheduled: ConnectionReference["alternatives"] = [
      // Too early: 22:32 -> < 25% make it even with 15 min margin -> hidden
      {
        trainNumber: "10001",
        scheduledDeparture: "2026-12-18T22:32:00+05:30",
        scheduledArrival: "2026-12-19T01:00:00+05:30",
      },
      // Tight: 22:45 -> 15 min spare at median (22:30 + 15 = 22:45), only ~60% clear 15-min margin -> RISKY
      {
        trainNumber: "10002",
        scheduledDeparture: "2026-12-18T22:45:00+05:30",
        scheduledArrival: "2026-12-19T01:30:00+05:30",
      },
      // Comfortable: 23:10 -> 40 min spare, 100% clear 15-min margin -> SAFE
      {
        trainNumber: "10003",
        scheduledDeparture: "2026-12-18T23:10:00+05:30",
        scheduledArrival: "2026-12-19T02:00:00+05:30",
      },
    ];

    const result = rankAlternativesDetailed(scheduled, ready);

    expect(ALTERNATIVE_SAFETY_MARGIN_MINUTES).toBe(15);
    expect(result.hasSafeService).toBe(true);
    expect(result.options.map((o) => o.trainNumber)).toEqual(["10003", "10002"]);
    expect(result.options[0]?.status).toBe("SAFE");
    expect(result.options[0]?.spareMinutes).toBe(40);
    expect(result.options[1]?.status).toBe("RISKY");
    expect(result.options[1]?.spareMinutes).toBe(15);
    for (const option of result.options) {
      expect(option.label).toBe(SCHEDULED_UNKNOWN_DELAY_LABEL);
    }

    // Contract mapper strips extra UI metadata while preserving ranked order.
    const contractAlts = toContractAlternatives(result.options);
    expect(Object.keys(contractAlts[0] ?? {}).sort()).toEqual([
      "departure",
      "expectedArrival",
      "keepsNextConnection",
      "makeProbability",
      "trainNumber",
    ]);
    expect(rankAlternatives(scheduled, ready)).toEqual(contractAlts);
  });

  it("never marks an option SAFE when spare time is below the safety margin", () => {
    // Ready consistently at 22:30.
    const ready = readySamplesAt(Array.from({ length: 20 }, () => "2026-12-18T22:30:00+05:30"));
    const scheduled: ConnectionReference["alternatives"] = [
      // 22:40 is 10 min after 22:30 (< 15 min margin) -> 0% make it with safety margin -> hidden
      {
        trainNumber: "20001",
        scheduledDeparture: "2026-12-18T22:40:00+05:30",
        scheduledArrival: "2026-12-19T01:00:00+05:30",
      },
    ];

    const result = rankAlternativesDetailed(scheduled, ready);
    expect(result.options).toEqual([]);
    expect(result.hasSafeService).toBe(false);
    expect(result.summaryNote.toLowerCase()).toContain("no");
  });

  it("handles the no-safe-service case when only risky or no services remain", () => {
    const ready = readySamplesAt([
      "2026-12-18T22:20:00+05:30",
      "2026-12-18T22:35:00+05:30",
      "2026-12-18T22:45:00+05:30",
      "2026-12-18T22:50:00+05:30",
    ]);
    const scheduled: ConnectionReference["alternatives"] = [
      // Only 50% make it with 15 min margin -> RISKY, no SAFE service exists.
      {
        trainNumber: "30001",
        scheduledDeparture: "2026-12-18T22:55:00+05:30",
        scheduledArrival: "2026-12-19T02:10:00+05:30",
      },
    ];

    const result = rankAlternativesDetailed(scheduled, ready);
    expect(result.hasSafeService).toBe(false);
    expect(result.options).toHaveLength(1);
    expect(result.options[0]?.status).toBe("RISKY");
    expect(result.summaryNote.toLowerCase()).toContain("safe");
  });

  it("computes decideBy ahead of leg 2 departure and returns null for final states", () => {
    const decide = computeDecideBy({
      onwardDepartureIso: "2026-12-18T22:20:00+05:30",
      bestAlternativeDepartureIso: "2026-12-18T23:40:00+05:30",
      isFinal: false,
    });
    expect(decide).toBe("2026-12-18T21:50:00+05:30");

    expect(
      computeDecideBy({
        onwardDepartureIso: "2026-12-18T22:20:00+05:30",
        bestAlternativeDepartureIso: null,
        isFinal: true,
      }),
    ).toBeNull();
  });
});
