/**
 * Monte Carlo: put A1, D2 and T together.
 *
 *   slack S = D2 - A1 - T
 *   P_miss  = share of N_SAMPLES samples where S < 0
 *
 * A1 is leg 1's arrival at the change station, D2 is leg 2's departure from it, and T is the time
 * this passenger needs to change trains. One fog factor per sample links both legs, because fog
 * that delays the first train usually delays the second.
 */
import { notImplemented } from "../lib/not-implemented";

export const N_SAMPLES = 2000;

export interface Estimate {
  missProbability: number;
  arrivalDelayMinutes: { p10: number; p50: number; p90: number };
  transferMinutes: { p10: number; p50: number; p90: number };
}

/** Share of samples where the slack D2 - A1 - T, in minutes, is negative. */
export function missProbability(_slackMinutes: readonly number[]): number {
  return notImplemented("missProbability"); // TODO(prashant)
}
