/**
 * Rank the next trains from the change station to the destination.
 *
 * For each scheduled alternative in trip.reference.alternatives, makeProbability is the share of
 * Monte Carlo samples where the passenger is on the platform before it leaves (reusing the same
 * samples, so the numbers agree with P_miss). Keep the ones they are likely to make, order by
 * expected arrival home, and show the top MAX_ALTERNATIVES.
 */
import type { Alternative, Reference } from "@fogmode/contracts";
import { notImplemented } from "../lib/not-implemented";

export const MAX_ALTERNATIVES = 3;

export function rankAlternatives(
  _scheduled: Reference["alternatives"],
  /** Per sample, the moment the passenger is ready on the departure platform. */
  _readyAtSamples: readonly Date[],
): Alternative[] {
  return notImplemented("rankAlternatives"); // TODO(prashant)
}
