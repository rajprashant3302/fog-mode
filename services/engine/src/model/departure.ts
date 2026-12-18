/**
 * D2: when leg 2 leaves the change station, as samples in minutes after its schedule.
 *
 * A connecting train that is itself late gives the passenger more time, so D2 matters as much as
 * A1. If leg 2 starts at the change station it rarely leaves late; if it comes from far away it
 * carries its own delay, linked to leg 1 through the shared fog factor.
 */
import type { TrainRunUpdated } from "@fogmode/contracts";
import { notImplemented } from "../lib/not-implemented";
import type { Random } from "./random";

export interface DepartureInput {
  /** Null before leg 2 has been seen at all. */
  update: TrainRunUpdated | null;
  changeStation: string;
  now: Date;
  fogFactors: readonly number[];
  random: Random;
}

/** One departure delay in minutes per fog factor. */
export function sampleDepartureDelays(_input: DepartureInput): number[] {
  return notImplemented("sampleDepartureDelays"); // TODO(prashant)
}
