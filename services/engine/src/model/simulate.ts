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
import type { AlertState, Stop, TrainRunUpdated, Trip } from "@fogmode/contracts";
import { minutesBetween, parseIso, toIstIso } from "../lib/clock";
import { STATION_DEFAULTS, stationProfile } from "../stations/catalog";
import {
  type ArrivalRange,
  buildArrivalRange,
  findStop,
  percentile,
  sampleArrivalDelays,
} from "./arrival";
import { sampleDepartureDelays } from "./departure";
import { DIVERSION_UNCERTAINTY_SPREAD_MULTIPLIER, evaluateExceptions } from "./exceptions";
import { isFoggyNight, sampleFogFactors } from "./fog";
import { type Random, seededRandom } from "./random";
import {
  baseTransferMinutes,
  COACH_LENGTH_M,
  fallbackTransferMinutes,
  SPEED_FACTORS,
  SPREAD,
  sampleTransferMinutes,
} from "./transfer";

export const N_SAMPLES = 2000;

export interface Estimate {
  missProbability: number;
  arrivalDelayMinutes: { p10: number; p50: number; p90: number };
  transferMinutes: { p10: number; p50: number; p90: number };
}

export interface SimulationInput {
  trip: Trip;
  leg1Update: TrainRunUpdated | null;
  leg2Update: TrainRunUpdated | null;
  now: Date;
  samples?: number;
  foggyNight?: boolean;
  /** Optional seeded generator; defaults to sha256(tripId|now). */
  random?: Random;
}

export type SimulationResult =
  | {
      kind: "insufficient_data";
      reason: string;
    }
  | {
      kind: "ok";
      missProbability: number;
      arrivalRange: ArrivalRange;
      transferMinutes: { p10: number; p50: number; p90: number };
      readyAtSamples: Date[];
      slackMinutes: number[];
      usedFallbackTransfer: boolean;
      overrideState: AlertState | null;
      immediateAlert: boolean;
      shouldRankAlternatives: boolean;
      uncertainDiversion: boolean;
      notes: string[];
    };

function roundOne(value: number): number {
  return Math.round(value * 10) / 10;
}

function estimateTransferConfig(
  trip: Trip,
  leg1Stop: Stop,
  leg2Stop: Stop,
): { centralMinutes: number; spread: number; usedFallback: boolean; note: string | null } {
  const [leg1, leg2] = trip.legs;
  const profile = stationProfile(trip.changeStation);
  const coach1 = trip.reference.coachPositions[leg1.runId];
  const coach2 = trip.reference.coachPositions[leg2.runId];
  const platform1 = leg1Stop.platform ?? coach1?.platform ?? null;
  const platform2 = leg2Stop.platform ?? coach2?.platform ?? null;

  if (
    profile &&
    platform1 &&
    platform2 &&
    coach1?.coachIndex &&
    coach1.totalCoaches &&
    coach2?.coachIndex &&
    coach2.totalCoaches
  ) {
    const samePlatform = platform1 === platform2;
    const stairFlights = samePlatform ? 0 : profile.defaultStairFlights;
    const bridge = samePlatform ? 0 : profile.defaultBridgeMeters;
    const walk1 = Math.abs(coach1.coachIndex - Math.ceil(coach1.totalCoaches / 2)) * COACH_LENGTH_M;
    const walk2 = Math.abs(coach2.coachIndex - Math.ceil(coach2.totalCoaches / 2)) * COACH_LENGTH_M;
    const walkMeters = samePlatform
      ? Math.abs(coach1.coachIndex - coach2.coachIndex) * COACH_LENGTH_M
      : walk1 + bridge + walk2;
    return {
      centralMinutes: baseTransferMinutes(walkMeters, stairFlights, trip.personFactor),
      spread: SPREAD,
      usedFallback: false,
      note: null,
    };
  }

  const platformCount = trip.reference.stationPlatformCount ?? profile?.platformCount ?? null;
  const centralMinutes = fallbackTransferMinutes(platformCount, trip.personFactor);
  const scale = SPEED_FACTORS[trip.personFactor];
  const prefix = profile
    ? `Platform or coach positions missing at ${trip.changeStation}`
    : `No station profile or platform pair for ${trip.changeStation}`;
  const note =
    trip.personFactor === "light"
      ? `${prefix}; using ${centralMinutes} min generic walk time.`
      : `${prefix}; using generic walk time scaled to ${centralMinutes} min (${scale}x for ${trip.personFactor}).`;
  return {
    centralMinutes,
    spread: STATION_DEFAULTS.fallbackSpread,
    usedFallback: true,
    note,
  };
}

/** Run the full Monte Carlo simulation (A1, D2, T, shared fog factor, and exception overrides). */
export function simulateConnection(input: SimulationInput): SimulationResult {
  const { trip, leg1Update, leg2Update, now } = input;
  const exceptions = evaluateExceptions({ trip, leg1Update, leg2Update });

  if (!leg1Update) {
    return {
      kind: "insufficient_data",
      reason: `Insufficient data: waiting for timetable and status of ${trip.legs[0].trainNumber}.`,
    };
  }

  const leg1Stop = findStop(leg1Update.stops, trip.changeStation);
  const leg2Stop = leg2Update ? findStop(leg2Update.stops, trip.changeStation) : undefined;
  const scheduledArrivalIso = leg1Stop?.scheduledArrival ?? leg1Stop?.scheduledDeparture ?? null;
  const baseLeg2DepartureIso = leg2Stop?.scheduledDeparture ?? leg2Stop?.scheduledArrival ?? null;
  const scheduledDepartureIso = exceptions.rescheduledDepartureIso ?? baseLeg2DepartureIso;

  const sampleCount = input.samples ?? N_SAMPLES;

  if (exceptions.overrideState === "LIKELY_MISSED" && (!leg1Stop || !scheduledArrivalIso)) {
    const fallbackT = fallbackTransferMinutes(
      trip.reference.stationPlatformCount,
      trip.personFactor,
    );
    const nowIso = toIstIso(now);
    const readyAt = new Date(now.getTime() + fallbackT * 60_000);
    return {
      kind: "ok",
      missProbability: 1,
      arrivalRange: { p10: nowIso, p50: nowIso, p90: nowIso },
      transferMinutes: { p10: fallbackT, p50: fallbackT, p90: fallbackT },
      readyAtSamples: Array.from({ length: sampleCount }, () => readyAt),
      slackMinutes: Array.from({ length: sampleCount }, () => -60),
      usedFallbackTransfer: true,
      overrideState: exceptions.overrideState,
      immediateAlert: exceptions.immediateAlert,
      shouldRankAlternatives: exceptions.shouldRankAlternatives,
      uncertainDiversion: exceptions.uncertainDiversion,
      notes: exceptions.notes,
    };
  }

  if (!leg1Stop || !scheduledArrivalIso || !leg2Stop || !scheduledDepartureIso) {
    return {
      kind: "insufficient_data",
      reason: `Insufficient data: missing scheduled stop times at ${trip.changeStation}.`,
    };
  }

  const foggy = input.foggyNight ?? isFoggyNight(now);
  const random = input.random ?? seededRandom(trip.tripId, toIstIso(now));
  const fogFactors = sampleFogFactors(sampleCount, random, foggy);

  const a1Delays = sampleArrivalDelays({
    update: leg1Update,
    changeStation: trip.changeStation,
    now,
    fogFactors,
    random,
    delayProfile: trip.reference.delayProfiles[trip.legs[0].runId],
    spreadMultiplier: exceptions.uncertainDiversion ? DIVERSION_UNCERTAINTY_SPREAD_MULTIPLIER : 1,
  });
  const d2Delays = sampleDepartureDelays({
    update: leg2Update,
    changeStation: trip.changeStation,
    now,
    fogFactors,
    random,
    delayProfile: trip.reference.delayProfiles[trip.legs[1].runId],
    rescheduledDelayMinutes: exceptions.rescheduledDelayMinutes,
    hasRescheduledTimestamp: exceptions.rescheduledDepartureIso !== null,
  });

  const transferConfig = estimateTransferConfig(trip, leg1Stop, leg2Stop);
  const tSamples = sampleTransferMinutes(
    transferConfig.centralMinutes,
    transferConfig.spread,
    sampleCount,
    random,
  );

  const scheduledArrivalDate = parseIso(scheduledArrivalIso);
  const scheduledDepartureDate = parseIso(scheduledDepartureIso);
  const scheduledGapMinutes = minutesBetween(scheduledArrivalDate, scheduledDepartureDate);

  const slackMinutes: number[] = [];
  const readyAtSamples: Date[] = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const a1 = a1Delays[i] ?? 0;
    const d2 = d2Delays[i] ?? 0;
    const t = tSamples[i] ?? transferConfig.centralMinutes;
    slackMinutes.push(scheduledGapMinutes + d2 - a1 - t);
    readyAtSamples.push(new Date(scheduledArrivalDate.getTime() + (a1 + t) * 60_000));
  }

  const notes = [...exceptions.notes];
  if (transferConfig.note) notes.push(transferConfig.note);

  const missProb =
    exceptions.overrideState === "LIKELY_MISSED" ? 1 : countNegativeShare(slackMinutes);

  return {
    kind: "ok",
    missProbability: missProb,
    arrivalRange: buildArrivalRange(scheduledArrivalIso, a1Delays),
    transferMinutes: {
      p10: roundOne(percentile(tSamples, 0.1)),
      p50: roundOne(percentile(tSamples, 0.5)),
      p90: roundOne(percentile(tSamples, 0.9)),
    },
    readyAtSamples,
    slackMinutes,
    usedFallbackTransfer: transferConfig.usedFallback,
    overrideState: exceptions.overrideState,
    immediateAlert: exceptions.immediateAlert,
    shouldRankAlternatives: exceptions.shouldRankAlternatives,
    uncertainDiversion: exceptions.uncertainDiversion,
    notes,
  };
}

function countNegativeShare(slackMinutes: readonly number[]): number {
  if (slackMinutes.length === 0) return 0;
  let misses = 0;
  for (const slack of slackMinutes) {
    if (slack < 0) misses += 1;
  }
  return misses / slackMinutes.length;
}

/**
 * Share of samples where slack D2 - A1 - T < 0.
 * Accepts either precomputed slack samples or a full SimulationInput.
 */
export function missProbability(input: readonly number[] | SimulationInput): number {
  if (Array.isArray(input)) return countNegativeShare(input);
  const result = simulateConnection(input as SimulationInput);
  return result.kind === "ok" ? result.missProbability : 0;
}
