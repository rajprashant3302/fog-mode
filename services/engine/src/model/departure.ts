/**
 * D2: when leg 2 leaves the change station, as samples in minutes after its schedule.
 *
 * A connecting train that is itself late gives the passenger more time, so D2 matters as much as
 * A1. If leg 2 starts at the change station it rarely leaves late; if it comes from far away it
 * carries its own delay, linked to leg 1 through the shared fog factor.
 */
import type { TrainRunUpdated } from "@fogmode/contracts";
import { minutesBetween, parseIso } from "../lib/clock";
import { type DelayProfileStops, findStop, sampleSkewedMinutes } from "./arrival";
import type { Random } from "./random";

// Assumptions for the departure model (D2).
export const MAX_CREDITED_DEPARTURE_DELAY_MINUTES = 30;
export const ORIGIN_DEPARTURE_SPREAD_MINUTES = 3;
export const THROUGH_DEPARTURE_SPREAD_MINUTES = 5;

export interface DepartureInput {
  /** Null before leg 2 has been seen at all. */
  update: TrainRunUpdated | null;
  changeStation: string;
  now: Date;
  fogFactors: readonly number[];
  random: Random;
  delayProfile?: DelayProfileStops;
  /** Set when an official reschedule shifts departure without updating stops[].scheduledDeparture. */
  rescheduledDelayMinutes?: number | null;
  /** True when the caller already replaced scheduledDeparture with the rescheduled ISO timestamp. */
  hasRescheduledTimestamp?: boolean;
}

/** One departure delay in minutes per fog factor. */
export function sampleDepartureDelays(input: DepartureInput): number[] {
  const {
    update,
    changeStation,
    fogFactors,
    random,
    delayProfile,
    rescheduledDelayMinutes,
    hasRescheduledTimestamp,
  } = input;
  const changeStop = update ? findStop(update.stops, changeStation) : undefined;

  if (changeStop?.actualDeparture) {
    const scheduledIso = changeStop.scheduledDeparture ?? changeStop.scheduledArrival;
    if (scheduledIso) {
      const actualDelay = minutesBetween(
        parseIso(scheduledIso),
        parseIso(changeStop.actualDeparture),
      );
      return fogFactors.map(() => actualDelay);
    }
  }

  if (hasRescheduledTimestamp) {
    return fogFactors.map((fogFactor) =>
      Math.max(0, sampleSkewedMinutes(ORIGIN_DEPARTURE_SPREAD_MINUTES * fogFactor, random) * 0.5),
    );
  }

  if (rescheduledDelayMinutes !== null && rescheduledDelayMinutes !== undefined) {
    return fogFactors.map((fogFactor) => {
      const jitter = sampleSkewedMinutes(ORIGIN_DEPARTURE_SPREAD_MINUTES * fogFactor, random) * 0.5;
      return Math.max(0, rescheduledDelayMinutes + jitter);
    });
  }

  const startsAtChange = !update || changeStop?.sequence === 1;
  const profileDelay =
    delayProfile?.find((entry) => entry.code === changeStation)?.avgDepartureDelayMinutes ?? 0;

  const rawDelay = startsAtChange ? 0 : Math.max(0, update.delayMinutes ?? profileDelay);
  const spread = startsAtChange
    ? ORIGIN_DEPARTURE_SPREAD_MINUTES
    : THROUGH_DEPARTURE_SPREAD_MINUTES;

  return fogFactors.map((fogFactor) => {
    const jitter = sampleSkewedMinutes(spread * fogFactor, random) * 0.5;
    const simulated = Math.max(0, rawDelay * fogFactor + jitter);
    return Math.min(MAX_CREDITED_DEPARTURE_DELAY_MINUTES, simulated);
  });
}
