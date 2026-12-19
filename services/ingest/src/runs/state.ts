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
import { parseIso, toIstIso } from "../lib/clock";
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
  /** When the run matters most: leg 1's arrival or leg 2's departure at the change station. */
  focusAt: string | null;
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

export type PollOutcome =
  | { kind: "ok"; snapshot: LiveSnapshot }
  | { kind: "failed"; error: RunError; retryAfterSeconds?: number | null };

export function newRunState(trainNumber: string, startDate: string, expiresAt: number): RunState {
  return {
    runId: `${trainNumber}#${startDate}`,
    trainNumber,
    startDate,
    focusAt: null,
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

/** The fields a poll changes. Never pollStatus, focusAt or phoneFix: other writers own them. */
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
    // Every halting stop, passed ones included: the engine needs the change station's actual
    // times to decide MADE or MISSED after both trains have moved on.
    stops: state.stops,
    exceptions: state.exceptions,
    error: state.lastError
      ? { ...state.lastError, consecutiveFailures: Math.max(1, state.consecutiveFailures) }
      : null,
  };
}
