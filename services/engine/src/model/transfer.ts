/**
 * T: how long this passenger needs to get from leg 1's coach to leg 2's coach.
 *
 *   T = f_person * ((d_platform1 + d_bridge + d_platform2) / v + n_flights * t_flight) + t_fixed
 *
 *   d_platform1  walk along the arrival platform from the coach to the stairs (coach index * 24 m)
 *   d_bridge     walk across the footbridge to the departure platform
 *   d_platform2  walk along the departure platform to the coach
 *   n_flights    stair flights, up and down
 *   t_fixed      getting off, finding the board, getting on
 *
 * When a platform is unknown, use the station-size fallback (stations/profiles/defaults.json)
 * with a wider spread. Learn per station and platform pair as real changes come in.
 */
import type { PersonFactor } from "@fogmode/contracts";
import { STATION_DEFAULTS } from "../stations/catalog";
import type { Random } from "./random";

export const SPEED_FACTORS: Readonly<Record<PersonFactor, number>> = {
  light: 1.0,
  luggage: 1.3,
  elderly: 1.6,
  // Wheelchair users take lifts and ramps, not stairs: a different route, not just slower.
  wheelchair: 1.6,
};

export const COACH_LENGTH_M = 24;
export const WALK_SPEED_M_PER_S = 1.2;
export const STAIR_FLIGHT_S = 30;
export const FIXED_MINUTES = 2;
/** About +/-25% around the estimate when both platforms are known. */
export const SPREAD = 0.25;

/** The formula in the header comment, without spread. */
export function baseTransferMinutes(
  walkMeters: number,
  stairFlights: number,
  person: PersonFactor,
): number {
  const movingMinutes = (walkMeters / WALK_SPEED_M_PER_S + stairFlights * STAIR_FLIGHT_S) / 60;
  return SPEED_FACTORS[person] * movingMinutes + FIXED_MINUTES;
}

/**
 * Typical T by station size, for when platforms or coach positions are unknown.
 * Assumption: scales the moving part (above FIXED_MINUTES) by SPEED_FACTORS[person];
 * solo ("light", 1.0x) is unchanged.
 */
export function fallbackTransferMinutes(
  platformCount: number | null,
  person: PersonFactor = "light",
): number {
  const baseMinutes = (() => {
    if (platformCount === null) return STATION_DEFAULTS.unknownPlatformCountMinutes;
    const band = STATION_DEFAULTS.fallbackTransferMinutes.find(
      (entry) => entry.maxPlatforms === null || platformCount <= entry.maxPlatforms,
    );
    return band ? band.minutes : STATION_DEFAULTS.unknownPlatformCountMinutes;
  })();
  const movingMinutes = Math.max(0, baseMinutes - FIXED_MINUTES);
  return movingMinutes * SPEED_FACTORS[person] + FIXED_MINUTES;
}

/**
 * n samples around centralMinutes, skewed late: nobody changes trains faster than planned.
 * Assumption: floor at 80% of centralMinutes (never below FIXED_MINUTES) and right-skewed
 * log-normal-like spread via squared uniform multiplier for the late tail.
 */
export function sampleTransferMinutes(
  centralMinutes: number,
  spread: number,
  n: number,
  random: Random,
): number[] {
  const floor = Math.max(FIXED_MINUTES, centralMinutes * 0.8);
  return Array.from({ length: n }, () => {
    const u = random();
    // Asymmetric around centralMinutes: small early wiggle down to floor, quadratic late tail up to +(2 * spread).
    const factor = u < 0.35 ? 1 - (0.35 - u) * spread : 1 + ((u - 0.35) / 0.65) ** 2 * spread * 2;
    return Math.max(floor, centralMinutes * factor);
  });
}
