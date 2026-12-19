/**
 * Train exception rules (cancelled, partially_cancelled, diverted, rescheduled) for one
 * connection: the train the passenger arrives on and the one they change to, at one station.
 * Overrides P_miss when a train is cancelled or clearly bypasses the station, and lowers
 * confidence with an explicit reason when a diversion's impact is ambiguous.
 */
import type { AlertState, Leg, RunException, TrainRunUpdated } from "@fogmode/contracts";
import { findStop } from "./arrival";

/** Assumption: widen arrival uncertainty by 2x when a diversion's impact on the change station is unclear. */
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

const ISO_TIMESTAMP_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/;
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

export interface ExceptionInput {
  /** Where the passenger changes trains. */
  station: string;
  /** The train the passenger arrives on, and its latest update. */
  arriving: { leg: Leg; update: TrainRunUpdated | null };
  /** The train the passenger changes to, and its latest update. */
  departing: { leg: Leg; update: TrainRunUpdated | null };
}

export function evaluateExceptions(input: ExceptionInput): ExceptionEvaluation {
  const { station } = input;
  const { leg: leg1, update: leg1Update } = input.arriving;
  const { leg: leg2, update: leg2Update } = input.departing;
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
        const impact = affectsStations(exc, leg1Update, [leg1.fromStation, station], station);
        if (impact === "affected") {
          overrideState = "LIKELY_MISSED";
          immediateAlert = true;
          shouldRankAlternatives = true;
          notes.push(
            `Train ${leg1.trainNumber} is partially cancelled across your stretch to ${station}.`,
          );
        } else if (impact === "unaffected") {
          notes.push(
            `Train ${leg1.trainNumber} is partially cancelled at ${exc.stationCode}, which does not affect your stretch to ${station}.`,
          );
        } else {
          uncertainDiversion = true;
          notes.push(
            `Train ${leg1.trainNumber} is marked partially cancelled without a station code; confidence is lowered.`,
          );
        }
      } else if (exc.type === "diverted") {
        const skipStatus = evaluatesDiversionSkip(exc, leg1Update, station);
        if (skipStatus === "skipped") {
          overrideState = "LIKELY_MISSED";
          immediateAlert = true;
          shouldRankAlternatives = true;
          notes.push(`Train ${leg1.trainNumber} is diverted and skips ${station}.`);
        } else {
          uncertainDiversion = true;
          notes.push(
            `Train ${leg1.trainNumber} is diverted and current data cannot confirm whether it still stops at ${station}; confidence is lowered.`,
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
        const impact = affectsStations(exc, leg2Update, [station, leg2.toStation], station);
        if (impact === "affected") {
          overrideState = "LIKELY_MISSED";
          immediateAlert = true;
          shouldRankAlternatives = true;
          notes.push(
            `Connecting train ${leg2.trainNumber} is partially cancelled across your stretch from ${station}.`,
          );
        } else if (impact === "unaffected") {
          notes.push(
            `Connecting train ${leg2.trainNumber} is partially cancelled at ${exc.stationCode}, which does not affect your stretch from ${station}.`,
          );
        } else {
          notes.push(
            `Connecting train ${leg2.trainNumber} is marked partially cancelled without a station code; check announcements.`,
          );
        }
      } else if (exc.type === "rescheduled") {
        // A time in the text is the new departure from the station the exception names, or from
        // the origin when it names none: the change station's own departure only if it is that.
        const isoMatch = exc.details?.match(ISO_TIMESTAMP_RE);
        const where = exc.stationCode ?? originCode(leg2Update);
        const shift = isoMatch && where ? shiftMinutes(leg2Update, where, isoMatch[0]) : null;
        if (isoMatch && where === station) {
          rescheduledDepartureIso = isoMatch[0];
        } else if (shift !== null && shift > 0) {
          rescheduledDelayMinutes = shift;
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

function originCode(update: TrainRunUpdated): string | undefined {
  let origin: TrainRunUpdated["stops"][number] | undefined;
  for (const stop of update.stops) if (!origin || stop.sequence < origin.sequence) origin = stop;
  return origin?.code;
}

/** How far a reschedule moved the train's departure from `stationCode`, in minutes. */
function shiftMinutes(update: TrainRunUpdated, stationCode: string, newIso: string): number | null {
  const stop = update.stops.find((candidate) => candidate.code === stationCode);
  const scheduled = stop?.scheduledDeparture ?? stop?.scheduledArrival;
  if (!scheduled) return null;
  return Math.round((Date.parse(newIso) - Date.parse(scheduled)) / 60_000);
}
