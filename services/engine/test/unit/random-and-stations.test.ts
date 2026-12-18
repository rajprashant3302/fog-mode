import { describe, expect, it } from "vitest";
import { seededRandom } from "../../src/model/random";
import { STATION_DEFAULTS, stationProfile } from "../../src/stations/catalog";

describe("seededRandom", () => {
  it("repeats for the same trip and moment", () => {
    const a = seededRandom("trip_1", "2026-12-18T21:04:00+05:30");
    const b = seededRandom("trip_1", "2026-12-18T21:04:00+05:30");
    expect(Array.from({ length: 5 }, a)).toEqual(Array.from({ length: 5 }, b));
  });

  it("differs for another moment and stays in [0, 1)", () => {
    const a = Array.from({ length: 1000 }, seededRandom("trip_1", "2026-12-18T21:04:00+05:30"));
    const b = Array.from({ length: 1000 }, seededRandom("trip_1", "2026-12-18T21:05:00+05:30"));
    expect(a).not.toEqual(b);
    expect(a.every((x) => x >= 0 && x < 1)).toBe(true);
  });
});

describe("station catalog", () => {
  it("ships the station-size fallbacks", () => {
    expect(STATION_DEFAULTS.fallbackTransferMinutes.map((band) => band.minutes)).toEqual([
      8, 12, 20,
    ]);
  });

  it("returns nothing for a station without a profile", () => {
    expect(stationProfile("ZZZZ")).toBeUndefined();
  });

  it("loads demo station profiles with explicit assumption markers", () => {
    for (const code of ["CNB", "CHG"]) {
      const profile = stationProfile(code);
      expect(profile).toBeDefined();
      expect(profile?.assumption).toBe(true);
      expect(profile?.assumptionNote.toLowerCase()).toContain("assumption");
      expect(profile?.platformCount).toBeGreaterThan(0);
      expect(profile?.defaultBridgeMeters).toBeGreaterThan(0);
      expect(profile?.defaultStairFlights).toBeGreaterThanOrEqual(0);
    }
  });
});
