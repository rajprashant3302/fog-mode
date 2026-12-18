/**
 * Train exception rules (cancelled, partially_cancelled, diverted, rescheduled).
 * Overrides P_miss when a leg is cancelled or clearly bypasses the change station,
 * and lowers confidence with an explicit reason when diversion impact is ambiguous.
 */
import type { AlertState, RunException, TrainRunUpdated, Trip } from "@fogmode/contracts";
import { findStop } from "./arrival";

/** Assumption: widen arrival uncertainty by 2x when a diversion's impact on changeStation is unclear. */
export const DIVERSION_UNCERTAINTY_SPREAD_MULTIPLIER = 2;

export interface ExceptionEvaluation {
  overrideState: AlertState | null;
  immediateAlert: boolean;
  shouldRankAlternatives: boolean;
  uncertainDiversion: boolean;
  rescheduledDepartureIso: string | null;
  rescheduledDelayMinutes: number | null;
  notes: string[];
}

const ISO_TIMESTAMP_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})/;
const SKIP_WORD_RE =
  /\b(skip|skips|skipped|bypass|bypasses|bypassed|omit|omits|omitted|not stopping)\b/i;

function mentionsStation(details: string | undefined, stationCode: string): boolean {
  if (!details) return false;
  const escaped = stationCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(details);
}

function affectsStations(
  exc: RunException,
  update: TrainRunUpdated,
  relevantStations: readonly string[],
  mustBeInStops: string,
): "affected" | "unaffected" | "uncertain" {
  const upperRelevant = new Set(relevantStations.map((s) => s.toUpperCase()));
  if (exc.stationCode && upperRelevant.has(exc.stationCode.toUpperCase())) {
    return "affected";
  }
  if (relevantStations.some((s) => mentionsStation(exc.details, s))) {
    return "affected";
  }
  if (update.stops.length > 0 && !findStop(update.stops, mustBeInStops)) {
    return "affected";
  }
  if (exc.stationCode) {
    return "unaffected";
  }
  return "uncertain";
}

function evaluatesDiversionSkip(
  exc: RunException,
  leg1Update: TrainRunUpdated,
  changeStation: string,
): "skipped" | "uncertain" {
  if (leg1Update.stops.length > 0 && !findStop(leg1Update.stops, changeStation)) {
    return "skipped";
  }
  if (
    exc.details &&
    SKIP_WORD_RE.test(exc.details) &&
    mentionsStation(exc.details, changeStation)
  ) {
    return "skipped";
  }
  return "uncertain";
}

export function evaluateExceptions(input: {
  trip: Trip;
  leg1Update: TrainRunUpdated | null;
  leg2Update: TrainRunUpdated | null;
}): ExceptionEvaluation {
  const { trip, leg1Update, leg2Update } = input;
  const [leg1, leg2] = trip.legs;
  const notes: string[] = [];

  let overrideState: AlertState | null = null;
  let immediateAlert = false;
  let shouldRankAlternatives = false;
  let uncertainDiversion = false;
  let rescheduledDepartureIso: string | null = null;
  let rescheduledDelayMinutes: number | null = null;

  if (leg1Update) {
    for (const exc of leg1Update.exceptions) {
      if (exc.type === "cancelled") {
        overrideState = "LIKELY_MISSED";
        immediateAlert = true;
        shouldRankAlternatives = true;
        notes.push(`Train ${leg1.trainNumber} is cancelled.`);
      } else if (exc.type === "partially_cancelled") {
        const impact = affectsStations(
          exc,
          leg1Update,
          [leg1.fromStation, trip.changeStation],
          trip.changeStation,
        );
        if (impact === "affected") {
          overrideState = "LIKELY_MISSED";
          immediateAlert = true;
          shouldRankAlternatives = true;
          notes.push(
            `Train ${leg1.trainNumber} is partially cancelled across your stretch to ${trip.changeStation}.`,
          );
        } else if (impact === "unaffected") {
          notes.push(
            `Train ${leg1.trainNumber} is partially cancelled at ${exc.stationCode}, which does not affect your stretch to ${trip.changeStation}.`,
          );
        } else {
          uncertainDiversion = true;
          notes.push(
            `Train ${leg1.trainNumber} is marked partially cancelled without a station code; confidence is lowered.`,
          );
        }
      } else if (exc.type === "diverted") {
        const skipStatus = evaluatesDiversionSkip(exc, leg1Update, trip.changeStation);
        if (skipStatus === "skipped") {
          overrideState = "LIKELY_MISSED";
          immediateAlert = true;
          shouldRankAlternatives = true;
          notes.push(`Train ${leg1.trainNumber} is diverted and skips ${trip.changeStation}.`);
        } else {
          uncertainDiversion = true;
          notes.push(
            `Train ${leg1.trainNumber} is diverted and current data cannot confirm whether it still stops at ${trip.changeStation}; confidence is lowered.`,
          );
        }
      }
    }
  }

  if (leg2Update) {
    for (const exc of leg2Update.exceptions) {
      if (exc.type === "cancelled") {
        overrideState = "LIKELY_MISSED";
        immediateAlert = true;
        shouldRankAlternatives = true;
        notes.push(`Connecting train ${leg2.trainNumber} is cancelled.`);
      } else if (exc.type === "partially_cancelled") {
        const impact = affectsStations(
          exc,
          leg2Update,
          [trip.changeStation, leg2.toStation],
          trip.changeStation,
        );
        if (impact === "affected") {
          overrideState = "LIKELY_MISSED";
          immediateAlert = true;
          shouldRankAlternatives = true;
          notes.push(
            `Connecting train ${leg2.trainNumber} is partially cancelled across your stretch from ${trip.changeStation}.`,
          );
        } else if (impact === "unaffected") {
          notes.push(
            `Connecting train ${leg2.trainNumber} is partially cancelled at ${exc.stationCode}, which does not affect your stretch from ${trip.changeStation}.`,
          );
        } else {
          notes.push(
            `Connecting train ${leg2.trainNumber} is marked partially cancelled without a station code; check announcements.`,
          );
        }
      } else if (exc.type === "rescheduled") {
        const isoMatch = exc.details?.match(ISO_TIMESTAMP_RE);
        if (isoMatch) {
          rescheduledDepartureIso = isoMatch[0];
        } else if (leg2Update.delayMinutes !== null && leg2Update.delayMinutes > 0) {
          rescheduledDelayMinutes = leg2Update.delayMinutes;
        }
        notes.push(
          `Connecting train ${leg2.trainNumber} is rescheduled; connection evaluated against the updated departure.`,
        );
      }
    }
  }

  return {
    overrideState,
    immediateAlert,
    shouldRankAlternatives,
    uncertainDiversion,
    rescheduledDepartureIso,
    rescheduledDelayMinutes,
    notes,
  };
}
