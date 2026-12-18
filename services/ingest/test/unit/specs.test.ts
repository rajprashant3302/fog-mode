import { describe, expect, it } from "vitest";
import { classifySource } from "../../src/events/freshness";
import { snapToRoute } from "../../src/location/snap";
import { CircuitBreaker, FAILURE_THRESHOLD, OPEN_MS } from "../../src/resilience/circuit-breaker";

const NOW = new Date("2026-12-18T15:30:00Z");
const after = (ms: number) => new Date(NOW.getTime() + ms);
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

describe("circuit breaker", () => {
  it("opens after repeated failures and half-opens later", () => {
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

  it("opens again when the half-open trial fails", () => {
    const breaker = new CircuitBreaker({
      state: "OPEN",
      consecutiveFailures: 5,
      openedAt: NOW.toISOString(),
    });
    expect(breaker.allowsCall(after(OPEN_MS))).toBe(true);
    expect(breaker.toJSON().state).toBe("HALF_OPEN");
    breaker.recordFailure(after(OPEN_MS));
    expect(breaker.toJSON().state).toBe("OPEN");
    expect(breaker.allowsCall(after(OPEN_MS + 1000))).toBe(false);
  });
});

describe("source label", () => {
  it.each([
    [null, false, "schedule"],
    [3, false, "live"],
    [3, true, "stale"],
    [30, false, "stale"],
  ] as const)("observed %s min ago, poll failed %s -> %s", (minutes, pollFailed, expected) => {
    const observedAt = minutes === null ? null : minutesAgo(minutes);
    expect(classifySource({ observedAt, now: NOW, pollFailed })).toBe(expected);
  });

  it("labels a fresh phone fix phone, and an old one stale", () => {
    expect(
      classifySource({ observedAt: minutesAgo(1), now: NOW, pollFailed: true, fromPhone: true }),
    ).toBe("phone");
    expect(
      classifySource({ observedAt: minutesAgo(20), now: NOW, pollFailed: false, fromPhone: true }),
    ).toBe("stale");
  });
});

describe("snapToRoute", () => {
  const route = [
    { latitude: 0, longitude: 0, stationCode: "AAA" },
    { latitude: 0, longitude: 1, stationCode: "BBB" },
  ];

  it("snaps to the middle of a straight route", () => {
    const snapped = snapToRoute(0.001, 0.5, route);
    expect(snapped.distanceAlongKm).toBeCloseTo(55.6, 0);
    expect(snapped.offsetKm).toBeCloseTo(0.111, 2);
    expect(snapped.lastStationIndex).toBe(0);
    expect(snapped.nextStationIndex).toBe(1);
  });

  it("clamps a fix beyond the end to the last point", () => {
    const snapped = snapToRoute(0, 1.2, route);
    expect(snapped.distanceAlongKm).toBeCloseTo(111.2, 0);
    expect(snapped.lastStationIndex).toBe(1);
    expect(snapped.nextStationIndex).toBeNull();
  });
});
