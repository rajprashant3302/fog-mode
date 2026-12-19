import { assertMatchesContract } from "@fogmode/contracts/testing";
import { describe, expect, it } from "vitest";
import {
  haltingStops,
  toCoachPosition,
  toDelayProfile,
  toLiveSnapshot,
  toRoutePoints,
  toScheduledTrains,
} from "../../src/railradar/mappers";
import { liveData } from "../fixtures/railradar";

const body = (data: unknown) => ({ success: true, data });

describe("toLiveSnapshot", () => {
  const data = liveData({
    trainNumber: "12001",
    startDate: "2026-12-18",
    lastUpdatedAt: "2026-12-18T19:58:10+05:30",
    delayMinutes: 7,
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
        arr: "2026-12-18T19:50:00+05:30",
        dep: "2026-12-18T19:52:00+05:30",
        actualArr: "2026-12-18T19:57:00+05:30",
      },
      {
        code: "PAS",
        seq: 3,
        halt: false,
        arr: "2026-12-18T21:00:00+05:30",
        dep: "2026-12-18T21:00:00+05:30",
      },
      { code: "CHG", seq: 4, arr: "2026-12-18T23:00:00+05:30", dep: "2026-12-18T23:10:00+05:30" },
    ],
    exceptions: [
      { type: "Partially-Cancelled", stationCode: "chg", message: "Short terminated" },
      { type: "weird" },
    ],
  });

  it("reads delay, freshness, last station and observed times", () => {
    const snapshot = toLiveSnapshot(body(data));
    expect(snapshot).toMatchObject({
      startDate: "2026-12-18",
      status: "running",
      observedAt: "2026-12-18T19:58:10+05:30",
      delayMinutes: 7,
      lastStation: { code: "MID", sequence: 2 },
    });
    expect(snapshot.route.find((s) => s.code === "AAA")?.actualDeparture).toBe(
      "2026-12-18T18:05:00+05:30",
    );
    expect(snapshot.exceptions).toEqual([
      { type: "partially_cancelled", stationCode: "CHG", details: "Short terminated" },
    ]);
  });

  it("keeps only halting stops, each a valid contract Stop", () => {
    const stops = haltingStops(toLiveSnapshot(body(data)).route);
    expect(stops.map((s) => s.code)).toEqual(["AAA", "MID", "CHG"]);
    for (const stop of stops) expect(stop).not.toHaveProperty("isHalt");
  });

  it("ignores predicted times on stops not yet reached", () => {
    const predicted = liveData({
      trainNumber: "1",
      startDate: "2026-12-18",
      stops: [{ code: "X", seq: 1 }],
    });
    (predicted.route[0] as Record<string, unknown>).actualArrival = "2026-12-18T23:30:00+05:30";
    (predicted.route[0] as Record<string, unknown>).provenance = "predicted";
    expect(toLiveSnapshot(body(predicted)).route[0]?.actualArrival).toBeNull();
  });

  it("rejects a body without data", () => {
    expect(() => toLiveSnapshot({ success: false })).toThrow(/INVALID_RESPONSE/);
  });
});

describe("reference data", () => {
  it("reads the delay profile", () => {
    const profile = toDelayProfile(
      body({
        route: [
          { stationCode: "chg", arrivalDelayMinutes: 24, departureDelayMinutes: 26 },
          { name: "?" },
        ],
      }),
    );
    expect(profile).toEqual([
      { code: "CHG", avgArrivalDelayMinutes: 24, avgDepartureDelayMinutes: 26 },
    ]);
  });

  it("finds the coach in the rake", () => {
    const coach = body({
      station: { code: "CHG", platform: "3" },
      totalCoaches: 3,
      rake: [
        { position: 1, code: "ENG" },
        { position: 2, code: "B3" },
        { position: 3, code: "B4" },
      ],
    });
    expect(toCoachPosition(coach, "b3")).toEqual({ platform: "3", coachIndex: 2, totalCoaches: 3 });
    expect(toCoachPosition(coach, null).coachIndex).toBeNull();
  });

  it("dates trains between stations, across midnight", () => {
    const trains = toScheduledTrains(
      body({
        trains: [
          {
            train: { number: "15004" },
            from: { departure: "23:30", day: 1 },
            to: { arrival: "05:15", day: 2 },
          },
          { train: { number: "15006" }, from: { departure: "bad" }, to: { arrival: "06:00" } },
        ],
      }),
      "2026-12-18",
    );
    expect(trains).toEqual([
      {
        trainNumber: "15004",
        scheduledDeparture: "2026-12-18T23:30:00+05:30",
        scheduledArrival: "2026-12-19T05:15:00+05:30",
      },
    ]);
    assertMatchesContract(
      {
        schemaVersion: 2,
        tripId: "t",
        createdAt: "2026-12-18T20:00:00+05:30",
        expiresAt: 1,
        contact: { email: null, telegramChatId: null },
        personFactor: "light",
        legs: [
          {
            trainNumber: "1",
            startDate: "2026-12-18",
            runId: "1#2026-12-18",
            fromStation: "A",
            toStation: "B",
            coach: null,
          },
          {
            trainNumber: "2",
            startDate: "2026-12-18",
            runId: "2#2026-12-18",
            fromStation: "B",
            toStation: "C",
            coach: null,
          },
        ],
        reference: {
          fetchedAt: null,
          delayProfiles: {},
          connections: [
            {
              station: "B",
              arriving: null,
              departing: null,
              alternatives: trains,
              platformCount: null,
            },
          ],
        },
        verdict: null,
        alertState: null,
        pushCount: 0,
      },
      "trip",
    );
  });
});

describe("toRoutePoints", () => {
  it("marks stations on the track and thins close points", () => {
    const points = toRoutePoints(
      body({
        geojson: {
          geometry: {
            type: "LineString",
            coordinates: [
              [77.0, 28.0],
              [77.0001, 28.0],
              [77.05, 28.0],
              [77.1, 28.0],
            ],
          },
        },
        stops: [
          { sequence: 1, code: "AAA", lat: 28.0, lng: 77.0 },
          { sequence: 5, code: "BBB", lat: 28.0, lng: 77.1 },
        ],
      }),
    );
    expect(points).toHaveLength(3);
    expect(points[0]).toMatchObject({ stationCode: "AAA", sequence: 1 });
    expect(points[2]).toMatchObject({ stationCode: "BBB", sequence: 5 });
  });
});
