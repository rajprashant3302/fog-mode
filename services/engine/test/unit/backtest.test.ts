import { describe, expect, it } from "vitest";
import { formatBacktestReport, generateBacktestTrips, runBacktest } from "../../src/backtest/run";

describe("held-out backtest", () => {
  it("compares naive >30 min rule vs Fog Mode engine on held-out simulated trips", () => {
    const trips = generateBacktestTrips(60);
    expect(trips).toHaveLength(60);

    const summary = runBacktest(trips);
    expect(summary.metrics).toHaveLength(2);
    expect(summary.metrics[0].rule).toContain("Naive");
    expect(summary.metrics[1].rule).toContain("Fog Mode");
    expect(summary.metrics[1].missedWithoutWarning).toBeLessThanOrEqual(
      summary.metrics[0].missedWithoutWarning,
    );
    expect(summary.metrics[1].falseAlarms).toBeLessThanOrEqual(summary.metrics[0].falseAlarms);

    const report = formatBacktestReport(summary);
    expect(report).toContain("simulated data, not real-world accuracy");
    expect(report).toContain("| Rule |");
    // Simulates thousands of trips: seconds of CPU, more when other test files run alongside.
  }, 30_000);
});
