/**
 * Monte Carlo: put A, D and T together for each change of trains.
 *
 *   slack S_i = D_i - A_i - T_i
 *   P_miss_i  = share of N_SAMPLES samples where S_i < 0
 *
 * For connection i, A_i is when the arriving train (legs[i]) reaches the station, D_i is when the
 * onward train (legs[i + 1]) leaves it, and T_i is the time this passenger needs to change there.
 *
 * One fog factor per sample is shared by every train of the journey, because fog that delays
 * one train usually delays the others. So the journey is simulated as a whole: sample s is one
 * possible night, and the chance of making every change is the share of nights where all slacks
 * are non-negative. That is lower than the product of the per-connection chances when fog links
 * them, which is the point of simulating them together.
 */
import {
  type AlertState,
  type Connection,
  type ConnectionReference,
  INSUFFICIENT_DATA_PREFIX,
  type Stop,
  type TrainRunUpdated,
  type Trip,
} from "@fogmode/contracts";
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

export interface SimulationInput {
  trip: Trip;
  connection: Connection;
  /** Latest update of the arriving train (connection.arriving), or null before it is seen. */
  arrivingUpdate: TrainRunUpdated | null;
  /** Latest update of the onward train (connection.departing), or null before it is seen. */
  departingUpdate: TrainRunUpdated | null;
  now: Date;
  samples?: number;
  foggyNight?: boolean;
  /** Optional seeded generator; defaults to sha256(tripId|now). */
  random?: Random;
  /** One fog factor per sample, shared with the journey's other connections. */
  fogFactors?: readonly number[];
}

export type SimulationResult =
  | {
      kind: "insufficient_data";
      reason: string;
      scheduledArrivalIso: string | null;
      scheduledDepartureIso: string | null;
    }
  | {
      kind: "ok";
      missProbability: number;
      arrivalRange: ArrivalRange;
      transferMinutes: { p10: number; p50: number; p90: number };
      /** When the arriving train is due at the station. */
      scheduledArrivalIso: string | null;
      /** When the onward train is due to leave, after any official reschedule. */
      scheduledDepartureIso: string;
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

/** The connection's reference data, or empty data when ingest has none for it. */
export function connectionReference(trip: Trip, connection: Connection): ConnectionReference {
  const reference = trip.reference.connections[connection.index];
  if (reference && reference.station === connection.station) return reference;
  return {
    station: connection.station,
    arriving: null,
    departing: null,
    alternatives: [],
    platformCount: null,
  };
}

function estimateTransferConfig(
  trip: Trip,
  connection: Connection,
  arrivingStop: Stop,
  departingStop: Stop,
): { centralMinutes: number; spread: number; usedFallback: boolean; note: string | null } {
  const { station } = connection;
  const reference = connectionReference(trip, connection);
  const profile = stationProfile(station);
  const coach1 = reference.arriving;
  const coach2 = reference.departing;
  const platform1 = arrivingStop.platform ?? coach1?.platform ?? null;
  const platform2 = departingStop.platform ?? coach2?.platform ?? null;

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

  const platformCount = reference.platformCount ?? profile?.platformCount ?? null;
  const centralMinutes = fallbackTransferMinutes(platformCount, trip.personFactor);
  const scale = SPEED_FACTORS[trip.personFactor];
  const prefix = profile
    ? `Platform or coach positions missing at ${station}`
    : `No station profile or platform pair for ${station}`;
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

/** Simulate one connection: A, D, T, the shared fog factor, and exception overrides. */
export function simulateConnection(input: SimulationInput): SimulationResult {
  const { trip, connection, arrivingUpdate, departingUpdate, now } = input;
  const { station } = connection;
  const exceptions = evaluateExceptions({
    station,
    arriving: { leg: connection.arriving, update: arrivingUpdate },
    departing: { leg: connection.departing, update: departingUpdate },
  });

  const arrivingStop = arrivingUpdate ? findStop(arrivingUpdate.stops, station) : undefined;
  const departingStop = departingUpdate ? findStop(departingUpdate.stops, station) : undefined;
  const scheduledArrivalIso =
    arrivingStop?.scheduledArrival ?? arrivingStop?.scheduledDeparture ?? null;
  const baseDepartureIso =
    departingStop?.scheduledDeparture ?? departingStop?.scheduledArrival ?? null;
  // Once the onward train has left, its actual time is measured from the original timetable, so
  // a reschedule must not move the scheduled departure as well (it would count twice).
  const scheduledDepartureIso = departingStop?.actualDeparture
    ? baseDepartureIso
    : (exceptions.rescheduledDepartureIso ?? baseDepartureIso);

  if (!arrivingUpdate) {
    return {
      kind: "insufficient_data",
      reason: `${INSUFFICIENT_DATA_PREFIX} waiting for timetable and status of ${connection.arriving.trainNumber}.`,
      scheduledArrivalIso,
      scheduledDepartureIso,
    };
  }

  const sampleCount = input.fogFactors?.length ?? input.samples ?? N_SAMPLES;

  // A cancelled, partly cancelled or diverted train no longer calls at the station: the
  // connection is gone, whichever of the two trains it is.
  const stopGone =
    !arrivingStop || !scheduledArrivalIso || !departingStop || !scheduledDepartureIso;
  if (exceptions.overrideState === "LIKELY_MISSED" && stopGone) {
    const fallbackT = fallbackTransferMinutes(
      connectionReference(trip, connection).platformCount,
      trip.personFactor,
    );
    // Backups are ranked from when the passenger gets in, if the arriving train still comes.
    const arrivesAtMs = scheduledArrivalIso
      ? Math.max(
          now.getTime(),
          parseIso(scheduledArrivalIso).getTime() + (arrivingUpdate.delayMinutes ?? 0) * 60_000,
        )
      : now.getTime();
    const arrivesIso = toIstIso(new Date(arrivesAtMs));
    const readyAt = new Date(arrivesAtMs + fallbackT * 60_000);
    return {
      kind: "ok",
      missProbability: 1,
      arrivalRange: { p10: arrivesIso, p50: arrivesIso, p90: arrivesIso },
      transferMinutes: { p10: fallbackT, p50: fallbackT, p90: fallbackT },
      scheduledArrivalIso,
      scheduledDepartureIso: scheduledDepartureIso ?? arrivesIso,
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

  if (stopGone) {
    return {
      kind: "insufficient_data",
      reason: `${INSUFFICIENT_DATA_PREFIX} missing scheduled stop times at ${station}.`,
      scheduledArrivalIso,
      scheduledDepartureIso,
    };
  }

  const random = input.random ?? seededRandom(trip.tripId, toIstIso(now));
  const fogFactors =
    input.fogFactors ??
    sampleFogFactors(sampleCount, random, input.foggyNight ?? isFoggyNight(now));

  const a1Delays = sampleArrivalDelays({
    update: arrivingUpdate,
    changeStation: station,
    now,
    fogFactors,
    random,
    delayProfile: trip.reference.delayProfiles[connection.arriving.runId],
    spreadMultiplier: exceptions.uncertainDiversion ? DIVERSION_UNCERTAINTY_SPREAD_MULTIPLIER : 1,
  });
  const d2Delays = sampleDepartureDelays({
    update: departingUpdate,
    changeStation: station,
    now,
    fogFactors,
    random,
    delayProfile: trip.reference.delayProfiles[connection.departing.runId],
    rescheduledDelayMinutes: exceptions.rescheduledDelayMinutes,
    hasRescheduledTimestamp: exceptions.rescheduledDepartureIso !== null,
  });

  const transferConfig = estimateTransferConfig(trip, connection, arrivingStop, departingStop);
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
    scheduledArrivalIso,
    scheduledDepartureIso,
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

export interface JourneySimulationInput {
  trip: Trip;
  connections: readonly Connection[];
  /** Latest update of every run in the journey, by runId; null for a run not seen yet. */
  updates: ReadonlyMap<string, TrainRunUpdated | null>;
  now: Date;
  /** Connections already decided (made or missed): not simulated again. */
  skip?: ReadonlySet<number>;
  samples?: number;
  foggyNight?: boolean;
  random?: Random;
}

/**
 * Simulate every open connection of the journey on the same sampled nights: one fog draw per
 * sample, shared by all trains. Each connection then draws from its own seeded generator, so its
 * samples don't depend on whether an earlier change was already decided (and skipped): a replayed
 * evaluation repeats exactly. Result i is null for a skipped connection.
 */
export function simulateJourney(input: JourneySimulationInput): (SimulationResult | null)[] {
  const { trip, connections, updates, now } = input;
  const sampleCount = input.samples ?? N_SAMPLES;
  const nowIso = toIstIso(now);
  const random = input.random ?? seededRandom(trip.tripId, nowIso);
  const fogFactors = sampleFogFactors(sampleCount, random, input.foggyNight ?? isFoggyNight(now));
  return connections.map((connection) => {
    if (input.skip?.has(connection.index)) return null;
    return simulateConnection({
      trip,
      connection,
      arrivingUpdate: updates.get(connection.arriving.runId) ?? null,
      departingUpdate: updates.get(connection.departing.runId) ?? null,
      now,
      random: input.random ?? seededRandom(trip.tripId, `${nowIso}#${connection.index}`),
      fogFactors,
    });
  });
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
 * Share of sampled nights where at least one of the given connections is missed. Every slack
 * array comes from the same nights (same length, same fog), so sample s is read across all of
 * them together. No connections: 0.
 */
export function anyMissShare(slackSets: readonly (readonly number[])[]): number {
  const sampleCount = Math.min(...slackSets.map((slacks) => slacks.length));
  if (slackSets.length === 0 || !Number.isFinite(sampleCount) || sampleCount === 0) return 0;
  let misses = 0;
  for (let s = 0; s < sampleCount; s += 1) {
    if (slackSets.some((slacks) => (slacks[s] ?? 0) < 0)) misses += 1;
  }
  return misses / sampleCount;
}

/**
 * Share of samples where slack D - A - T < 0.
 * Accepts either precomputed slack samples or a full SimulationInput.
 */
export function missProbability(input: readonly number[] | SimulationInput): number {
  if (Array.isArray(input)) return countNegativeShare(input);
  const result = simulateConnection(input as SimulationInput);
  return result.kind === "ok" ? result.missProbability : 0;
}
