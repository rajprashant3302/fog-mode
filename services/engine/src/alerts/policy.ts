/**
 * Whether a state change sends a push.
 *
 *   - At most MAX_PUSHES_PER_TRIP pushes per trip, ever.
 *   - Push on entering AT_RISK or LIKELY_MISSED.
 *   - One good-news push when the trip drops from AT_RISK back to WATCH or ON_TRACK.
 *   - Inside DECISION_WINDOW_MS of the decision deadline (the last moment the passenger can still
 *     act, such as getting off early or booking the next train), lower the bar: a late warning is
 *     worth more than a quiet phone.
 *   - WATCH alone never pushes: the verdict page shows it.
 */
import type { AlertState } from "@fogmode/contracts";
import { notImplemented } from "../lib/not-implemented";

export const MAX_PUSHES_PER_TRIP = 4;
export const DECISION_WINDOW_MS = 30 * 60_000;

export interface PushInput {
  previous: AlertState | null;
  current: AlertState;
  pushCount: number;
  now: Date;
  decideBy: Date | null;
}

export function shouldPush(_input: PushInput): boolean {
  return notImplemented("shouldPush"); // TODO(prashant): the rules in the header comment
}
