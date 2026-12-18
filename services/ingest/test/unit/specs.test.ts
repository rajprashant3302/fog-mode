/**
 * Behaviour still to build, written down as tests. it.fails() passes while the code throws
 * NotImplementedError. Once the code works the test passes, it.fails() reports a failure, and
 * you change it.fails to it.
 */
import { describe, expect, it } from "vitest";
import { classifySource } from "../../src/events/freshness";
import { snapToRoute } from "../../src/location/snap";
import { CircuitBreaker, FAILURE_THRESHOLD, OPEN_MS } from "../../src/resilience/circuit-breaker";

const NOW = new Date("2026-12-18T15:30:00Z");
const after = (ms: number) => new Date(NOW.getTime() + ms);
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

describe("circuit breaker", () => {
  it.fails("opens after repeated failures and half-opens later", () => {
    const breaker = new CircuitBreaker();
    for (let i = 0; i < FAILURE_THRESHOLD; i += 1) {
      expect(breaker.allowsCall(NOW)).toBe(true);
      breaker.recordFailure(NOW);
    }
    expect(breaker.allowsCall(after(OPEN_MS - 1000))).toBe(false);
    expect(breaker.allowsCall(after(OPEN_MS))).toBe(true);
    breaker.recordSuccess();
    expect(breaker.toJSON().state).toBe("CLOSED");
  });
});

describe("source label", () => {
  it.fails.each([
    [null, false, "schedule"],
    [3, false, "live"],
    [3, true, "stale"],
    [30, false, "stale"],
  ] as const)("observed %s min ago, poll failed %s -> %s", (minutes, pollFailed, expected) => {
    const observedAt = minutes === null ? null : minutesAgo(minutes);
    expect(classifySource({ observedAt, now: NOW, pollFailed })).toBe(expected);
  });
});

describe("snapToRoute", () => {
  it.fails("snaps to the middle of a straight route", () => {
    const route = [
      { latitude: 0, longitude: 0, stationCode: "AAA" },
      { latitude: 0, longitude: 1, stationCode: "BBB" },
    ];
    const snapped = snapToRoute(0.001, 0.5, route);
    expect(snapped.distanceAlongKm).toBeCloseTo(55.6, 0);
    expect(snapped.offsetKm).toBeCloseTo(0.111, 2);
    expect(snapped.lastStationIndex).toBe(0);
  });
});
