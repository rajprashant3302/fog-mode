/**
 * How often to poll a run, to fit a night into the RailRadar quota.
 *
 * Poll rarely while the train is far from the change station and every few minutes near it.
 * Stop once the connection is decided, or the run has finished.
 */
import { addMinutes, minutesBetween, parseIso, toIstIso } from "../lib/clock";

export const STOP_AFTER_FOCUS_MINUTES = 90;
const FINISHED_STATUSES = new Set(["completed", "cancelled", "canceled", "terminated"]);

export interface PollPlanInput {
  now: Date;
  focusAt: string | null;
  delayMinutes: number | null;
  runStatus: string | null;
  rateLimited?: boolean;
  retryAfterSeconds?: number | null;
}

export type PollPlan = { stop: false; nextPollAt: string } | { stop: true };

/** Minutes between polls, by minutes until the run reaches the change station. */
export function pollIntervalMinutes(minutesToFocus: number | null): number {
  if (minutesToFocus === null) return 30;
  if (minutesToFocus > 360) return 60;
  if (minutesToFocus > 120) return 20;
  if (minutesToFocus > 45) return 10;
  return 3;
}

export function planNextPoll(input: PollPlanInput): PollPlan {
  if (input.runStatus && FINISHED_STATUSES.has(input.runStatus.toLowerCase()))
    return { stop: true };

  const minutesToFocus = input.focusAt
    ? minutesBetween(input.now, addMinutes(parseIso(input.focusAt), input.delayMinutes ?? 0))
    : null;
  if (minutesToFocus !== null && minutesToFocus < -STOP_AFTER_FOCUS_MINUTES) return { stop: true };

  let interval = pollIntervalMinutes(minutesToFocus);
  if (input.rateLimited)
    interval = Math.max(interval, Math.ceil((input.retryAfterSeconds ?? 120) / 60));
  return { stop: false, nextPollAt: toIstIso(addMinutes(input.now, interval)) };
}
