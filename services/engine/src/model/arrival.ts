/**
 * A1: when leg 1 arrives at the change station, as samples in minutes after its schedule.
 *
 * Inputs: the latest TrainRunUpdated for leg 1, the run's delay profile from trip.reference, and
 * the shared fog factor.
 *   - Start from the last observed delay and the remaining distance to the change station.
 *   - The delay profile says how much this train usually gains or loses over that stretch.
 *   - Staleness widens the late tail: the older observedAt is, the wider the spread.
 *   - Silence is evidence: if the train was due at a station and has not reported it, shift late.
 *   - source "schedule" means nothing observed: use the profile alone, widest spread.
 */
import type { TrainRunUpdated } from "@fogmode/contracts";
import { notImplemented } from "../lib/not-implemented";
import type { Random } from "./random";

export interface ArrivalInput {
  update: TrainRunUpdated;
  changeStation: string;
  now: Date;
  fogFactors: readonly number[];
  random: Random;
}

/** One arrival delay in minutes per fog factor. */
export function sampleArrivalDelays(_input: ArrivalInput): number[] {
  return notImplemented("sampleArrivalDelays"); // TODO(prashant)
}
