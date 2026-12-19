/**
 * Judge a whole journey: every change of trains, and which one the passenger should hear about.
 *
 *   1. Connections already made or missed keep their verdict: they are decided.
 *   2. The open ones are simulated together on the same sampled nights (model/simulate.ts).
 *   3. Each gets its own state, with its own hysteresis (alerts/states.ts), so a wobble at one
 *      station never flips another. A connection is decided once its onward train has left.
 *   4. The trip's state is the worst open connection, the earliest on a tie: that is the one
 *      worth acting on now. Any missed connection makes the trip MISSED; all made makes it MADE.
 *   5. The journey's miss probability is the share of nights where any open connection fails.
 *
 * Pure: no I/O and no clock, so the handler, the backtest and the tests share it, and the same
 * inputs always give the same verdict.
 */
import {
  type AlertState,
  type Alternative,
  type Connection,
  type ConnectionVerdict,
  connectionsOf,
  type TrainRunUpdated,
  type Trip,
  type Verdict,
} from "@fogmode/contracts";
import { FINAL_STATES, nextState } from "../alerts/states";
import {
  computeDecideBy,
  rankAlternativesDetailed,
  toContractAlternatives,
} from "../alternatives/ranking";
import { minutesBetween, parseIso, toIstIso } from "../lib/clock";
import { findStop } from "../model/arrival";
import type { Random } from "../model/random";
import {
  anyMissShare,
  connectionReference,
  type SimulationResult,
  simulateJourney,
} from "../model/simulate";
import { fallbackTransferMinutes } from "../model/transfer";

/** How bad a state is, for picking the connection to talk about. */
export const STATE_SEVERITY: Readonly<Record<AlertState, number>> = {
  MADE: 0,
  ON_TRACK: 1,
  WATCH: 2,
  AT_RISK: 3,
  LIKELY_MISSED: 4,
  MISSED: 5,
};

export interface JourneyInput {
  trip: Trip;
  /** Latest update of every run in the journey, by runId; null for a run not seen yet. */
  updates: ReadonlyMap<string, TrainRunUpdated | null>;
  now: Date;
  /** Runs with newly observed data at this moment. Only these can escalate a connection. */
  freshRunIds: ReadonlySet<string>;
  samples?: number;
  foggyNight?: boolean;
  random?: Random;
}

export interface ConnectionOutcome {
  connection: Connection;
  verdict: ConnectionVerdict;
  /** This connection's state before the evaluation; null on the first one. */
  previousState: AlertState | null;
  /** A train exception (cancelled, skips the station) worth telling the passenger now. */
  immediateAlert: boolean;
}

export interface JourneyEvaluation {
  verdict: Verdict;
  alertState: AlertState;
  focus: number;
  outcomes: ConnectionOutcome[];
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** The last evaluation's verdict for each connection, when it describes the same station. */
export function previousConnections(
  trip: Trip,
  connections: readonly Connection[],
): (ConnectionVerdict | undefined)[] {
  const previous = trip.verdict?.connections ?? [];
  return connections.map((connection) => {
    const verdict = previous[connection.index];
    return verdict?.station === connection.station ? verdict : undefined;
  });
}

/** The trip's state and the connection it describes. */
export function journeyState(states: readonly AlertState[]): { state: AlertState; focus: number } {
  const missed = states.indexOf("MISSED");
  if (missed >= 0) return { state: "MISSED", focus: missed };

  let focus = -1;
  let worst: AlertState | null = null;
  for (const [index, state] of states.entries()) {
    if (state === "MADE") continue;
    if (worst === null || STATE_SEVERITY[state] > STATE_SEVERITY[worst]) {
      worst = state;
      focus = index;
    }
  }
  if (worst === null) return { state: "MADE", focus: Math.max(0, states.length - 1) };
  return { state: worst, focus };
}

/**
 * Made or missed, once the onward train has actually left. Null while it hasn't.
 * Made when the passenger had at least the median transfer time between the two trains.
 */
export function resolveConnection(
  station: string,
  arrivingUpdate: TrainRunUpdated | null,
  departingUpdate: TrainRunUpdated | null,
  transferP50: number,
): "MADE" | "MISSED" | null {
  const departingStop = departingUpdate ? findStop(departingUpdate.stops, station) : undefined;
  const departedIso = departingStop?.actualDeparture;
  if (!departedIso) return null;

  const arrivingStop = arrivingUpdate ? findStop(arrivingUpdate.stops, station) : undefined;
  if (arrivingStop?.actualArrival) {
    const gapMin = minutesBetween(parseIso(arrivingStop.actualArrival), parseIso(departedIso));
    return gapMin >= transferP50 ? "MADE" : "MISSED";
  }

  // The onward train has left, and the arriving train was seen short of the station after that:
  // it can only arrive later, so the connection is gone.
  const last = arrivingUpdate?.lastStation;
  const observedAt = arrivingUpdate?.observedAt;
  if (
    arrivingStop &&
    last &&
    observedAt &&
    last.sequence < arrivingStop.sequence &&
    parseIso(observedAt).getTime() >= parseIso(departedIso).getTime()
  ) {
    return "MISSED";
  }
  return null;
}

export function formatSourceLine(update: TrainRunUpdated | null, now: Date): string {
  if (!update || update.source === "schedule" || !update.observedAt) {
    return "Estimate from timetable and history";
  }
  const ageMin = Math.max(0, Math.round(minutesBetween(parseIso(update.observedAt), now)));
  const ago = ageMin <= 1 ? "just now" : `${ageMin} min ago`;
  if (update.source === "live") return `Live, ${ago}`;
  if (update.source === "phone") return `Phone GPS, ${ago}`;
  return `Stale, last seen ${ago}`;
}

export function buildReason(
  connection: Connection,
  arrivingUpdate: TrainRunUpdated | null,
  notes: readonly string[],
  rankingNote: string,
  state: AlertState,
): string {
  if (state === "MADE") return `You made the change at ${connection.station}.`;
  const parts: string[] = [];
  if (state === "MISSED") {
    parts.push(
      `Train ${connection.departing.trainNumber} left ${connection.station} before you could make it.`,
    );
  } else {
    // The delay leads: it is what the passenger needs first, and notes (an exception, a generic
    // walk time) add to it rather than replace it.
    if (arrivingUpdate?.delayMinutes !== null && arrivingUpdate?.delayMinutes !== undefined) {
      parts.push(
        arrivingUpdate.delayMinutes > 0
          ? `Train ${arrivingUpdate.trainNumber} is ${arrivingUpdate.delayMinutes} min late.`
          : `Train ${arrivingUpdate.trainNumber} is running on time.`,
      );
    } else if (notes.length === 0) {
      parts.push("Tracking connection from scheduled timetable.");
    }
    parts.push(...notes);
  }
  if (state === "AT_RISK" || state === "LIKELY_MISSED" || state === "MISSED") {
    parts.push(rankingNote);
  }
  return parts.join(" ");
}

/**
 * Mark each backup train with whether it still reaches the next change in time for the train
 * after it, on scheduled times. Null for the last change, or when the next one isn't known yet.
 */
export function withOnwardCheck(
  alternatives: readonly Alternative[],
  next: ConnectionVerdict | undefined,
): Alternative[] {
  const departsMs = next?.scheduledDeparture ? parseIso(next.scheduledDeparture).getTime() : null;
  return alternatives.map((alternative) => {
    if (!next || departsMs === null || !alternative.expectedArrival) {
      return { ...alternative, keepsNextConnection: null };
    }
    const readyMs =
      parseIso(alternative.expectedArrival).getTime() + next.transferMinutes.p50 * 60_000;
    return { ...alternative, keepsNextConnection: readyMs <= departsMs };
  });
}

interface Judged {
  outcome: ConnectionOutcome;
  /** The sampled slacks, when this evaluation simulated the connection. */
  slacks: number[] | null;
}

function judgeConnection(
  input: JourneyInput,
  connection: Connection,
  previous: ConnectionVerdict | undefined,
  result: SimulationResult | null,
): Judged {
  const { trip, updates, now, freshRunIds } = input;
  const previousState = previous?.state ?? null;

  // Already decided: keep it as it was.
  if (!result) {
    if (!previous) throw new Error(`Connection ${connection.index} was skipped without a verdict`);
    return {
      outcome: { connection, verdict: previous, previousState, immediateAlert: false },
      slacks: null,
    };
  }

  const arrivingUpdate = updates.get(connection.arriving.runId) ?? null;
  const departingUpdate = updates.get(connection.departing.runId) ?? null;
  const sourceLine = formatSourceLine(arrivingUpdate, now);

  if (result.kind === "insufficient_data") {
    const nowIso = toIstIso(now);
    const arrivesIso = result.scheduledArrivalIso ?? previous?.scheduledArrival ?? nowIso;
    const fallbackT = fallbackTransferMinutes(
      connectionReference(trip, connection).platformCount,
      trip.personFactor,
    );
    return {
      outcome: {
        connection,
        previousState,
        immediateAlert: false,
        verdict: {
          station: connection.station,
          state: previousState ?? "ON_TRACK",
          missProbability: previous?.missProbability ?? 0,
          scheduledArrival: result.scheduledArrivalIso ?? previous?.scheduledArrival ?? null,
          scheduledDeparture: result.scheduledDepartureIso ?? previous?.scheduledDeparture ?? null,
          arrivalRange: previous?.arrivalRange ?? {
            p10: arrivesIso,
            p50: arrivesIso,
            p90: arrivesIso,
          },
          transferMinutes: previous?.transferMinutes ?? {
            p10: fallbackT,
            p50: fallbackT,
            p90: fallbackT,
          },
          sourceLine,
          reason: result.reason,
          decideBy: previous?.decideBy ?? null,
          alternatives: previous?.alternatives ?? [],
        },
      },
      slacks: null,
    };
  }

  const ranking = rankAlternativesDetailed(
    connectionReference(trip, connection).alternatives,
    result.readyAtSamples,
  );
  const alternatives = toContractAlternatives(ranking.options);
  const finalState = resolveConnection(
    connection.station,
    arrivingUpdate,
    departingUpdate,
    result.transferMinutes.p50,
  );
  const freshReport =
    freshRunIds.has(connection.arriving.runId) || freshRunIds.has(connection.departing.runId);
  const state: AlertState =
    finalState ??
    result.overrideState ??
    nextState(previousState ?? "ON_TRACK", result.missProbability, { freshReport });
  const isFinal = FINAL_STATES.has(state);

  return {
    outcome: {
      connection,
      previousState,
      immediateAlert: result.immediateAlert,
      verdict: {
        station: connection.station,
        state,
        missProbability:
          state === "MADE" ? 0 : state === "MISSED" ? 1 : round4(result.missProbability),
        scheduledArrival: result.scheduledArrivalIso,
        scheduledDeparture: result.scheduledDepartureIso,
        arrivalRange: result.arrivalRange,
        transferMinutes: result.transferMinutes,
        sourceLine,
        reason: buildReason(connection, arrivingUpdate, result.notes, ranking.summaryNote, state),
        decideBy: computeDecideBy({
          onwardDepartureIso: result.scheduledDepartureIso,
          bestAlternativeDepartureIso: alternatives[0]?.departure ?? null,
          isFinal,
        }),
        alternatives,
      },
    },
    // An exception override (cancelled, skips the station) is a miss on every night, whatever
    // the sampled times say.
    slacks: isFinal
      ? null
      : result.overrideState === "LIKELY_MISSED"
        ? result.slackMinutes.map(() => -1)
        : result.slackMinutes,
  };
}

export function evaluateJourney(input: JourneyInput): JourneyEvaluation {
  const { trip, now } = input;
  const connections = connectionsOf(trip.legs);
  if (connections.length === 0) throw new Error(`Trip ${trip.tripId} has no change of trains`);

  const previous = previousConnections(trip, connections);
  const decided = new Set(
    connections
      .filter((connection) => {
        const state = previous[connection.index]?.state;
        return state !== undefined && FINAL_STATES.has(state);
      })
      .map((connection) => connection.index),
  );

  const results = simulateJourney({
    trip,
    connections,
    updates: input.updates,
    now,
    skip: decided,
    samples: input.samples,
    foggyNight: input.foggyNight,
    random: input.random,
  });

  const judged = connections.map((connection) =>
    judgeConnection(
      input,
      connection,
      previous[connection.index],
      results[connection.index] ?? null,
    ),
  );

  // Backup trains for change i arrive where change i + 1 happens: check they keep it.
  const outcomes = judged.map(({ outcome }, index) => ({
    ...outcome,
    verdict: {
      ...outcome.verdict,
      alternatives: withOnwardCheck(
        outcome.verdict.alternatives,
        judged[index + 1]?.outcome.verdict,
      ),
    },
  }));

  const { state: alertState, focus } = journeyState(outcomes.map((o) => o.verdict.state));

  // Every open connection on the same nights, plus any open one without fresh samples
  // (insufficient data), taken as independent at its last known probability.
  let journeyMiss: number;
  if (alertState === "MISSED") journeyMiss = 1;
  else if (alertState === "MADE") journeyMiss = 0;
  else {
    const open = judged.filter(({ outcome }) => !FINAL_STATES.has(outcome.verdict.state));
    const sampled = open.flatMap(({ slacks }) => (slacks ? [slacks] : []));
    const madeAll = open
      .filter(({ slacks }) => slacks === null)
      .reduce(
        (made, { outcome }) => made * (1 - outcome.verdict.missProbability),
        1 - anyMissShare(sampled),
      );
    journeyMiss = 1 - madeAll;
  }

  const [first, ...rest] = outcomes.map((outcome) => outcome.verdict);
  if (!first) throw new Error(`Trip ${trip.tripId} has no connection verdict`);
  return {
    verdict: {
      updatedAt: toIstIso(now),
      missProbability: round4(Math.min(1, Math.max(0, journeyMiss))),
      focus,
      connections: [first, ...rest],
    },
    alertState,
    focus,
    outcomes,
  };
}
