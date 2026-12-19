import { assertMatchesContract } from "@fogmode/contracts/testing";
import { describe, expect, it } from "vitest";
import { estimateDelayMinutes } from "../../src/location/estimate";
import { snapToRoute } from "../../src/location/snap";
import { toLiveSnapshot } from "../../src/railradar/mappers";
import { planNextPoll, pollIntervalMinutes } from "../../src/runs/schedule";
import { applyPoll, newRunState, toTrainRunUpdated } from "../../src/runs/state";
import { liveData } from "../fixtures/railradar";

const NOW = new Date("2026-12-18T14:30:00Z"); // 20:00 IST
const snapshot = toLiveSnapshot({
  success: true,
  data: liveData({
    trainNumber: "12001",
    startDate: "2026-12-18",
    lastUpdatedAt: "2026-12-18T19:57:00+05:30",
    delayMinutes: 12,
    current: { code: "MID", seq: 2 },
    stops: [
      {
        code: "AAA",
        seq: 1,
        dep: "2026-12-18T18:00:00+05:30",
        actualDep: "2026-12-18T18:05:00+05:30",
      },
      {
        code: "MID",
        seq: 2,
        arr: "2026-12-18T19:40:00+05:30",
        dep: "2026-12-18T19:45:00+05:30",
        actualArr: "2026-12-18T19:52:00+05:30",
      },
      { code: "CHG", seq: 3, arr: "2026-12-18T23:00:00+05:30", dep: "2026-12-18T23:10:00+05:30" },
    ],
  }),
});

describe("run state", () => {
  const state = applyPoll(
    newRunState("12001", "2026-12-18", 1_800_000_000),
    { kind: "ok", snapshot },
    NOW,
  );

  it("turns a good poll into a live event that matches the contract", () => {
    const event = toTrainRunUpdated(state, NOW);
    assertMatchesContract(event, "train-run-updated");
    expect(event).toMatchObject({
      source: "live",
      delayMinutes: 12,
      error: null,
      lastStation: { code: "MID" },
    });
    // Passed stops stay in, so the change station is never lost.
    expect(event.stops.map((s) => s.code)).toEqual(["AAA", "MID", "CHG"]);
  });

  it("keeps the last good data when a poll fails, and says so", () => {
    const failed = applyPoll(
      state,
      { kind: "failed", error: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 } },
      NOW,
    );
    const event = toTrainRunUpdated(failed, NOW);
    assertMatchesContract(event, "train-run-updated");
    expect(event).toMatchObject({
      source: "stale",
      delayMinutes: 12,
      error: { code: "SERVICE_UNAVAILABLE", httpStatus: 503, consecutiveFailures: 1 },
    });
  });

  it("prefers a newer phone fix over older RailRadar data", () => {
    const withFix = {
      ...state,
      phoneFix: {
        observedAt: "2026-12-18T19:59:30+05:30",
        lastStation: { code: "MID", sequence: 2 },
        delayMinutes: 15,
        distanceAlongKm: 80,
      },
    };
    expect(toTrainRunUpdated(withFix, NOW)).toMatchObject({ source: "phone", delayMinutes: 15 });
  });

  it("says schedule when nothing was ever observed", () => {
    expect(toTrainRunUpdated(newRunState("1", "2026-12-18", 1), NOW).source).toBe("schedule");
  });
});

describe("poll schedule", () => {
  it.each([
    [null, 30],
    [600, 60],
    [180, 20],
    [60, 10],
    [20, 3],
    [-30, 3],
  ])("%s minutes from the change station -> every %s minutes", (minutes, interval) => {
    expect(pollIntervalMinutes(minutes)).toBe(interval);
  });

  it("counts the delay and stops once the connection is long decided", () => {
    const focusAt = "2026-12-18T21:00:00+05:30";
    expect(planNextPoll({ now: NOW, focusAt, delayMinutes: 0, runStatus: "running" })).toEqual({
      stop: false,
      nextPollAt: "2026-12-18T20:10:00+05:30",
    });
    expect(
      planNextPoll({
        now: new Date("2026-12-18T17:00:00Z"),
        focusAt,
        delayMinutes: 30,
        runStatus: null,
      }).stop,
    ).toBe(false);
    expect(
      planNextPoll({
        now: new Date("2026-12-18T18:00:00Z"),
        focusAt,
        delayMinutes: 0,
        runStatus: null,
      }).stop,
    ).toBe(true);
    expect(planNextPoll({ now: NOW, focusAt, delayMinutes: 0, runStatus: "completed" }).stop).toBe(
      true,
    );
  });

  it("waits out a rate limit", () => {
    const plan = planNextPoll({
      now: NOW,
      focusAt: null,
      delayMinutes: null,
      runStatus: null,
      rateLimited: true,
      retryAfterSeconds: 3600,
    });
    expect(plan).toEqual({ stop: false, nextPollAt: "2026-12-18T21:00:00+05:30" });
  });
});

describe("delay from a phone position", () => {
  it("compares the position with the timetable between two stops", () => {
    const route = [
      { latitude: 0, longitude: 0, stationCode: "MID", sequence: 2 },
      { latitude: 0, longitude: 1, stationCode: "CHG", sequence: 3 },
    ];
    const stops = [
      { code: "MID", sequence: 2, scheduledDeparture: "2026-12-18T20:00:00+05:30" },
      { code: "CHG", sequence: 3, scheduledArrival: "2026-12-18T21:00:00+05:30" },
    ];
    // Halfway at 20:40: the timetable says 20:30, so 10 minutes late.
    const snapped = snapToRoute(0, 0.5, route);
    expect(estimateDelayMinutes(route, snapped, stops, new Date("2026-12-18T15:10:00Z"))).toBe(10);
  });
});
