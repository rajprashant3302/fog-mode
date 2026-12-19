/**
 * Whether a state or recommended-train change sends a push.
 *
 *   - At most MAX_PUSHES_PER_TRIP pushes per trip, ever.
 *   - Push on entering AT_RISK, LIKELY_MISSED, or MISSED.
 *   - One good-news push when the trip drops from AT_RISK or LIKELY_MISSED back to WATCH or ON_TRACK.
 *   - Inside DECISION_WINDOW_MS of the decision deadline, lower the bar (WATCH also pushes).
 *   - While AT_RISK or LIKELY_MISSED, push when the recommended next train
 *     (alternatives[0].trainNumber) changes. In calmer states the plan B doesn't matter yet, and
 *     a push there would only use up the budget before it counts.
 *   - While AT_RISK or LIKELY_MISSED, push when the risk moves to another change of trains
 *     (focusChanged): the passenger has heard about one station, and now another is the problem.
 *   - WATCH alone outside the decision window never pushes: the verdict page shows it.
 *   - Never push twice for the same evaluated snapshot (alreadyEvaluatedSameMoment).
 */
import type { AlertState } from "@fogmode/contracts";

export const MAX_PUSHES_PER_TRIP = 4;
export const DECISION_WINDOW_MS = 30 * 60_000;

export interface PushInput {
  previous: AlertState | null;
  current: AlertState;
  previousRecommendedTrain?: string | null;
  recommendedTrain?: string | null;
  /** The trip's state now describes a different connection than last time. */
  focusChanged?: boolean;
  pushCount: number;
  now: Date;
  decideBy: Date | null;
  alreadyEvaluatedSameMoment?: boolean;
}

function isInsideDecisionWindow(now: Date, decideBy: Date | null): boolean {
  if (!decideBy) return false;
  const remainingMs = decideBy.getTime() - now.getTime();
  return remainingMs <= DECISION_WINDOW_MS;
}

export function shouldPush(input: PushInput): boolean {
  if (input.alreadyEvaluatedSameMoment) return false;
  if (input.pushCount >= MAX_PUSHES_PER_TRIP) return false;

  const { previous, current } = input;
  const stateChanged = previous !== current;
  const risky = current === "AT_RISK" || current === "LIKELY_MISSED";
  const prevRec = input.previousRecommendedTrain ?? null;
  const currRec = input.recommendedTrain ?? null;
  const recommendedChanged = previous !== null && risky && prevRec !== currRec;

  if (!stateChanged) {
    return recommendedChanged || (risky && input.focusChanged === true);
  }

  if (current === "AT_RISK" || current === "LIKELY_MISSED" || current === "MISSED") {
    return true;
  }

  if (
    (previous === "AT_RISK" || previous === "LIKELY_MISSED") &&
    (current === "WATCH" || current === "ON_TRACK")
  ) {
    return true;
  }

  if (current === "WATCH" && isInsideDecisionWindow(input.now, input.decideBy)) {
    return true;
  }

  return recommendedChanged;
}
