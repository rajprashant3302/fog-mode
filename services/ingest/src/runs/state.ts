/**
 * A train run's state, as kept in the TrainRuns STATE item, and the event built from it.
 *
 * Every writer (poller, replayer, trips API) goes through applyPoll / toTrainRunUpdated, so a
 * live poll, a replayed recording and a phone fix all produce the same TrainRunUpdated.
 */
import {
  type RunException,
  SCHEMA_VERSION,
  type Stop,
  type TrainRunUpdated,
} from "@fogmode/contracts";
import { classifySource } from "../events/freshness";
import { parseIso, toIstIso, toIstIsoOrNull } from "../lib/clock";
import { haltingStops, type LastStation, type LiveSnapshot } from "../railradar/mappers";

export interface RunError {
  code: string;
  httpStatus: number | null;
}

/** The latest phone fix, snapped to the route. Raw coordinates are never stored. */
export interface PhoneFix {
  observedAt: string;
  lastStation: LastStation | null;
  delayMinutes: number | null;
  distanceAlongKm: number;
}

export interface RunState {
  runId: string;
  trainNumber: string;
  startDate: string;
  /** "ACTIVE" while the poller should poll the run. Absent otherwise (sparse due-polls index). */
  pollStatus?: "ACTIVE";
  nextPollAt?: string;
  /**
   * When the run matters most, sorted: each time it reaches or leaves a station where a watching
   * trip changes trains. A train in the middle of a journey matters at both ends, and one run can
   * serve several trips. Polling stops once all are decided (runs/schedule.ts).
   */
  focusTimes: string[];
  /**
   * Goes up by one with every new watch. Stopping the polls is conditional on it, so a writer that
   * read the run before a trip started watching it can't stop polling a run that trip needs.
   */
  watchVersion?: number;
  /** RailRadar's lastUpdatedAt for the last good data. */
  observedAt: string | null;
  delayMinutes: number | null;
  lastStation: LastStation | null;
  /** Every halting stop of the run. */
  stops: Stop[];
  exceptions: RunException[];
  runStatus: string | null;
  consecutiveFailures: number;
  lastError: RunError | null;
  lastPolledAt: string | null;
  phoneFix: PhoneFix | null;
  /** The last TrainRunUpdated sent for this run. The engine reads it when a TripTick arrives. */
  lastUpdate: TrainRunUpdated | null;
  /** Epoch seconds: DynamoDB TTL. */
  expiresAt: number;
}

/** Most focus times a run keeps. Each trip adds one or two, so only a busy train gets near. */
export const MAX_FOCUS_TIMES = 24;

/**
 * Focus times from several trips as one list: sorted, each moment once, at most MAX_FOCUS_TIMES.
 * Past the cap the earliest go: they are the likeliest to be decided already, and the latest must
 * stay so polling never stops before the last connection is decided.
 */
export function mergeFocusTimes(...lists: readonly (readonly string[])[]): string[] {
  const unique = new Set<string>();
  for (const focus of lists.flat()) {
    const normalised = toIstIsoOrNull(focus);
    if (normalised) unique.add(normalised);
  }
  // One fixed offset, so text order is time order.
  return [...unique].sort().slice(-MAX_FOCUS_TIMES);
}

export type PollOutcome =
  | { kind: "ok"; snapshot: LiveSnapshot }
  | { kind: "failed"; error: RunError; retryAfterSeconds?: number | null };

export function newRunState(trainNumber: string, startDate: string, expiresAt: number): RunState {
  return {
    runId: `${trainNumber}#${startDate}`,
    trainNumber,
    startDate,
    focusTimes: [],
    observedAt: null,
    delayMinutes: null,
    lastStation: null,
    stops: [],
    exceptions: [],
    runStatus: null,
    consecutiveFailures: 0,
    lastError: null,
    lastPolledAt: null,
    phoneFix: null,
    lastUpdate: null,
    expiresAt,
  };
}

/** The state after one poll. A failed poll keeps the last good data and counts the failure. */
export function applyPoll(state: RunState, outcome: PollOutcome, now: Date): RunState {
  const lastPolledAt = toIstIso(now);
  if (outcome.kind === "failed") {
    return {
      ...state,
      consecutiveFailures: state.consecutiveFailures + 1,
      lastError: outcome.error,
      lastPolledAt,
    };
  }
  const { snapshot } = outcome;
  const stops = haltingStops(snapshot.route);
  return {
    ...state,
    observedAt: snapshot.observedAt ?? state.observedAt,
    delayMinutes: snapshot.delayMinutes ?? state.delayMinutes,
    lastStation: snapshot.lastStation ?? state.lastStation,
    stops: stops.length > 0 ? stops : state.stops,
    exceptions: snapshot.exceptions,
    runStatus: snapshot.status ?? state.runStatus,
    consecutiveFailures: 0,
    lastError: null,
    lastPolledAt,
  };
}

/** The fields a poll changes. Never pollStatus, focusTimes or phoneFix: other writers own them. */
export function pollFields(state: RunState): Partial<RunState> {
  return {
    observedAt: state.observedAt,
    delayMinutes: state.delayMinutes,
    lastStation: state.lastStation,
    stops: state.stops,
    exceptions: state.exceptions,
    runStatus: state.runStatus,
    consecutiveFailures: state.consecutiveFailures,
    lastError: state.lastError,
    lastPolledAt: state.lastPolledAt,
  };
}

/** The event for the engine. A phone fix newer than RailRadar's data takes its place. */
export function toTrainRunUpdated(state: RunState, now: Date): TrainRunUpdated {
  const fix = state.phoneFix;
  const phone =
    fix && (!state.observedAt || Date.parse(fix.observedAt) > Date.parse(state.observedAt))
      ? fix
      : null;
  const observedAt = phone?.observedAt ?? state.observedAt;
  const lastStation = phone?.lastStation ?? state.lastStation;

  return {
    schemaVersion: SCHEMA_VERSION,
    runId: state.runId,
    trainNumber: state.trainNumber,
    startDate: state.startDate,
    now: toIstIso(now),
    source: classifySource({
      observedAt: observedAt ? parseIso(observedAt) : null,
      now,
      pollFailed: state.lastError !== null,
      fromPhone: phone !== null,
    }),
    observedAt,
    delayMinutes: phone?.delayMinutes ?? state.delayMinutes,
    lastStation,
    // Every halting stop, passed ones included: the engine needs each change station's actual
    // times to decide MADE or MISSED after both trains have moved on.
    stops: state.stops,
    exceptions: state.exceptions,
    error: state.lastError
      ? { ...state.lastError, consecutiveFailures: Math.max(1, state.consecutiveFailures) }
      : null,
  };
}
