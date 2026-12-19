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
import type { Reference, Stop, TrainRunUpdated } from "@fogmode/contracts";
import { minutesBetween, parseIso, toIstIso } from "../lib/clock";
import type { Random } from "./random";

// Assumptions for the arrival uncertainty model (A1).
export const BASE_ARRIVAL_SPREAD_MINUTES = 6;
export const PHONE_EXTRA_SPREAD_MINUTES = 4;
export const SCHEDULE_BASE_SPREAD_MINUTES = 25;
export const STALENESS_GROWTH_PER_MIN = 0.35;
export const STALENESS_LATE_DRIFT_PER_MIN = 0.15;
export const MAX_STALENESS_MINUTES = 180;
export const OVERDUE_SILENCE_PENALTY_FACTOR = 0.5;
export const EARLY_RECOVERY_LIMIT_MINUTES = 5;

export type DelayProfileStops = Reference["delayProfiles"][string];

export interface ArrivalInput {
  update: TrainRunUpdated;
  changeStation: string;
  now: Date;
  fogFactors: readonly number[];
  random: Random;
  delayProfile?: DelayProfileStops;
  spreadMultiplier?: number;
}

export interface ArrivalRange {
  p10: string;
  p50: string;
  p90: string;
}

export function findStop(stops: readonly Stop[], stationCode: string): Stop | undefined {
  return stops.find((stop) => stop.code === stationCode);
}

/**
 * Sample asymmetric arrival spread around 0: small early recovery, wider late tail.
 * Assumption: trains rarely make up more than EARLY_RECOVERY_LIMIT_MINUTES in fog.
 */
export function sampleSkewedMinutes(spread: number, random: Random): number {
  const u = random();
  if (u < 0.3) {
    const earlyFraction = (0.3 - u) / 0.3;
    return -Math.min(EARLY_RECOVERY_LIMIT_MINUTES, earlyFraction * spread * 0.6);
  }
  const lateFraction = (u - 0.3) / 0.7;
  return lateFraction ** 1.35 * spread * 1.6;
}

function profileDriftMinutes(
  update: TrainRunUpdated,
  changeStation: string,
  delayProfile?: DelayProfileStops,
): { chgAvg: number; remainingDrift: number } {
  if (!delayProfile || delayProfile.length === 0) return { chgAvg: 0, remainingDrift: 0 };
  const chgEntry = delayProfile.find((entry) => entry.code === changeStation);
  const chgAvg = chgEntry?.avgArrivalDelayMinutes ?? 0;
  if (!update.lastStation) return { chgAvg, remainingDrift: 0 };
  const lastEntry = delayProfile.find((entry) => entry.code === update.lastStation?.code);
  const lastAvg = lastEntry?.avgDepartureDelayMinutes ?? lastEntry?.avgArrivalDelayMinutes ?? 0;
  return { chgAvg, remainingDrift: Math.max(0, chgAvg - lastAvg) };
}

/**
 * How long the train has been overdue at a station it hasn't reported, at most
 * MAX_STALENESS_MINUTES. Nothing observed at all (source "schedule") is not silence: there is no
 * last report to be overdue from, and every stop since the origin would count.
 */
function overdueSilenceMinutes(update: TrainRunUpdated, changeStation: string, now: Date): number {
  if (update.observedAt === null) return 0;
  const lastSeq = update.lastStation?.sequence ?? 0;
  const changeStop = findStop(update.stops, changeStation);
  const changeSeq = changeStop?.sequence ?? Number.POSITIVE_INFINITY;
  const observedDelayMs = Math.max(0, update.delayMinutes ?? 0) * 60_000;
  const observedAtMs = parseIso(update.observedAt).getTime();
  let maxOverdue = 0;
  for (const stop of update.stops) {
    if (stop.sequence <= lastSeq || stop.sequence > changeSeq) continue;
    if (stop.actualArrival || stop.actualDeparture) continue;
    const dueIso = stop.scheduledArrival ?? stop.scheduledDeparture;
    if (!dueIso) continue;
    const expectedAtMs = parseIso(dueIso).getTime() + observedDelayMs;
    if (observedAtMs >= expectedAtMs) continue;
    const overdue = (now.getTime() - expectedAtMs) / 60_000;
    if (overdue > maxOverdue) maxOverdue = overdue;
  }
  return Math.min(maxOverdue, MAX_STALENESS_MINUTES);
}

/** One arrival delay in minutes per fog factor. */
export function sampleArrivalDelays(input: ArrivalInput): number[] {
  const { update, changeStation, now, fogFactors, random, delayProfile } = input;
  const changeStop = findStop(update.stops, changeStation);

  if (changeStop?.actualArrival && changeStop.scheduledArrival) {
    const actualDelay = minutesBetween(
      parseIso(changeStop.scheduledArrival),
      parseIso(changeStop.actualArrival),
    );
    return fogFactors.map(() => actualDelay);
  }

  const { chgAvg, remainingDrift } = profileDriftMinutes(update, changeStation, delayProfile);
  const realizedDelay = update.delayMinutes ?? chgAvg;
  const futureUncertainBase = update.delayMinutes !== null ? remainingDrift : 0;

  const ageMinutes =
    update.observedAt !== null
      ? Math.max(
          0,
          Math.min(MAX_STALENESS_MINUTES, minutesBetween(parseIso(update.observedAt), now)),
        )
      : 0;

  const overdueMinutes = overdueSilenceMinutes(update, changeStation, now);
  const staleDrift =
    (update.source === "stale" ? ageMinutes * STALENESS_LATE_DRIFT_PER_MIN : 0) +
    overdueMinutes * OVERDUE_SILENCE_PENALTY_FACTOR;

  let spread = BASE_ARRIVAL_SPREAD_MINUTES + ageMinutes * STALENESS_GROWTH_PER_MIN;
  if (update.source === "phone") {
    spread += PHONE_EXTRA_SPREAD_MINUTES;
  } else if (update.source === "schedule") {
    spread = SCHEDULE_BASE_SPREAD_MINUTES;
  }
  spread *= input.spreadMultiplier ?? 1;

  return fogFactors.map((fogFactor) => {
    const fogScaledFuture = futureUncertainBase * fogFactor;
    const fogScaledDrift = staleDrift * fogFactor;
    const fogScaledSpread = spread * fogFactor;
    return (
      realizedDelay +
      fogScaledFuture +
      fogScaledDrift +
      sampleSkewedMinutes(fogScaledSpread, random)
    );
  });
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx] ?? 0;
}

export function buildArrivalRange(
  scheduledArrivalIso: string,
  delayMinutes: readonly number[],
): ArrivalRange {
  const scheduledMs = parseIso(scheduledArrivalIso).getTime();
  const toIsoAt = (mins: number) => toIstIso(new Date(scheduledMs + mins * 60_000));
  return {
    p10: toIsoAt(percentile(delayMinutes, 0.1)),
    p50: toIsoAt(percentile(delayMinutes, 0.5)),
    p90: toIsoAt(percentile(delayMinutes, 0.9)),
  };
}
