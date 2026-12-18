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
import { notImplemented } from "../lib/not-implemented";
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
  _walkMeters: number,
  _stairFlights: number,
  _person: PersonFactor,
): number {
  return notImplemented("baseTransferMinutes"); // TODO(prashant)
}

/** Typical T by station size, for when platforms are unknown. */
export function fallbackTransferMinutes(_platformCount: number | null): number {
  return notImplemented("fallbackTransferMinutes"); // TODO(prashant): read stations defaults
}

/** n samples around centralMinutes, skewed late: nobody changes trains faster than planned. */
export function sampleTransferMinutes(
  _centralMinutes: number,
  _spread: number,
  _n: number,
  _random: Random,
): number[] {
  return notImplemented("sampleTransferMinutes"); // TODO(prashant)
}
