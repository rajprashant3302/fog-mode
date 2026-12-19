/**
 * Rank the next trains from a change station, for when its connection is missed.
 *
 * For each scheduled alternative in trip.reference.connections[i].alternatives (trains from the
 * station to where the missed onward train was going), makeProbability is the share of
 * Monte Carlo samples where the passenger is on the platform at least ALTERNATIVE_SAFETY_MARGIN_MINUTES
 * before its scheduled departure (scheduled times only, live delay unknown).
 * Keep options at or above MIN_VISIBLE_MAKE_PROBABILITY, classify SAFE vs RISKY, order SAFE first
 * then earliest expected arrival home, and cap at MAX_ALTERNATIVES.
 */
import type { Alternative, ConnectionReference } from "@fogmode/contracts";
import { parseIso, toIstIso } from "../lib/clock";
import { percentile } from "../model/arrival";

export const MAX_ALTERNATIVES = 3;
export const SCHEDULED_UNKNOWN_DELAY_LABEL = "scheduled, live delay unknown" as const;

// Assumptions for ranking backup trains without live feeds.
export const ALTERNATIVE_SAFETY_MARGIN_MINUTES = 15;
export const SAFE_MAKE_PROBABILITY = 0.8;
export const MIN_VISIBLE_MAKE_PROBABILITY = 0.25;
export const DECIDE_BY_LEAD_MINUTES = 30;

export type AlternativeStatus = "SAFE" | "RISKY";

export interface RankedAlternative extends Alternative {
  status: AlternativeStatus;
  label: typeof SCHEDULED_UNKNOWN_DELAY_LABEL;
  /** Median raw minutes between platform-ready time and scheduled departure. */
  spareMinutes: number;
}

export interface RankingResult {
  options: RankedAlternative[];
  hasSafeService: boolean;
  summaryNote: string;
}

export function rankAlternativesDetailed(
  scheduled: ConnectionReference["alternatives"],
  /** Per sample, the moment the passenger is ready on the departure platform. */
  readyAtSamples: readonly Date[],
): RankingResult {
  if (scheduled.length === 0 || readyAtSamples.length === 0) {
    return {
      options: [],
      hasSafeService: false,
      summaryNote: "No later scheduled services available (scheduled, live delay unknown).",
    };
  }

  const marginMs = ALTERNATIVE_SAFETY_MARGIN_MINUTES * 60_000;
  const visible: RankedAlternative[] = [];

  for (const train of scheduled) {
    const depMs = parseIso(train.scheduledDeparture).getTime();
    let madeWithMargin = 0;
    const rawSpareMinutes: number[] = [];

    for (const ready of readyAtSamples) {
      const spareMs = depMs - ready.getTime();
      rawSpareMinutes.push(spareMs / 60_000);
      if (spareMs >= marginMs) madeWithMargin += 1;
    }

    const makeProbability = Math.round((madeWithMargin / readyAtSamples.length) * 10_000) / 10_000;
    if (makeProbability < MIN_VISIBLE_MAKE_PROBABILITY) continue;

    const status: AlternativeStatus = makeProbability >= SAFE_MAKE_PROBABILITY ? "SAFE" : "RISKY";
    visible.push({
      trainNumber: train.trainNumber,
      departure: train.scheduledDeparture,
      makeProbability,
      expectedArrival: train.scheduledArrival,
      keepsNextConnection: null,
      status,
      label: SCHEDULED_UNKNOWN_DELAY_LABEL,
      spareMinutes: Math.round(percentile(rawSpareMinutes, 0.5)),
    });
  }

  visible.sort((a, b) => {
    if (a.status !== b.status) return a.status === "SAFE" ? -1 : 1;
    const arrA = a.expectedArrival ? Date.parse(a.expectedArrival) : Date.parse(a.departure);
    const arrB = b.expectedArrival ? Date.parse(b.expectedArrival) : Date.parse(b.departure);
    return arrA - arrB;
  });

  const options = visible.slice(0, MAX_ALTERNATIVES);
  const hasSafeService = options.some((opt) => opt.status === "SAFE");

  let summaryNote: string;
  if (options.length === 0) {
    summaryNote = `No later service meets the ${ALTERNATIVE_SAFETY_MARGIN_MINUTES}-min safety margin (scheduled, live delay unknown).`;
  } else if (!hasSafeService) {
    summaryNote = `No guaranteed safe backup service found; listed options are risky (${SCHEDULED_UNKNOWN_DELAY_LABEL}).`;
  } else {
    summaryNote = `Backup options include a ${ALTERNATIVE_SAFETY_MARGIN_MINUTES}-min safety margin (${SCHEDULED_UNKNOWN_DELAY_LABEL}).`;
  }

  return { options, hasSafeService, summaryNote };
}

export function toContractAlternatives(ranked: readonly RankedAlternative[]): Alternative[] {
  return ranked.map(
    ({ trainNumber, departure, makeProbability, expectedArrival, keepsNextConnection }) => ({
      trainNumber,
      departure,
      makeProbability,
      expectedArrival,
      keepsNextConnection,
    }),
  );
}

export function rankAlternatives(
  scheduled: ConnectionReference["alternatives"],
  /** Per sample, the moment the passenger is ready on the departure platform. */
  readyAtSamples: readonly Date[],
): Alternative[] {
  return toContractAlternatives(rankAlternativesDetailed(scheduled, readyAtSamples).options);
}

/** Last moment the passenger can still act (before the onward train or the top backup leaves). */
export function computeDecideBy(input: {
  onwardDepartureIso: string | null;
  bestAlternativeDepartureIso: string | null;
  isFinal: boolean;
}): string | null {
  if (input.isFinal) return null;
  const times = [input.onwardDepartureIso, input.bestAlternativeDepartureIso]
    .filter((iso): iso is string => Boolean(iso))
    .map((iso) => parseIso(iso).getTime());
  if (times.length === 0) return null;
  const earliestMs = Math.min(...times);
  return toIstIso(new Date(earliestMs - DECIDE_BY_LEAD_MINUTES * 60_000));
}
