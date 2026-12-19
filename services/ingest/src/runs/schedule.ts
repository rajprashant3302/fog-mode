/**
 * How often to poll a run, to fit a night into the RailRadar quota.
 *
 * Poll rarely while the train is far from every change station it serves and every few minutes
 * near one. Stop once every connection it serves is decided, or the run has finished.
 */
import { addMinutes, minutesBetween, parseIso, toIstIso } from "../lib/clock";

export const STOP_AFTER_FOCUS_MINUTES = 90;
const FINISHED_STATUSES = new Set(["completed", "cancelled", "canceled", "terminated"]);

export interface PollPlanInput {
  now: Date;
  /** RunState.focusTimes: when the run reaches or leaves a station where a trip changes trains. */
  focusTimes: readonly string[];
  delayMinutes: number | null;
  runStatus: string | null;
  rateLimited?: boolean;
  retryAfterSeconds?: number | null;
}

export type PollPlan = { stop: false; nextPollAt: string } | { stop: true };

/** Minutes between polls, by minutes until the run reaches the next change station. */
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

  // A focus moves with the train's delay. Once it is more than STOP_AFTER_FOCUS_MINUTES behind,
  // that connection is decided; the nearest focus still open sets the pace.
  const open = input.focusTimes
    .map((focus) => minutesBetween(input.now, addMinutes(parseIso(focus), input.delayMinutes ?? 0)))
    .filter((minutes) => minutes >= -STOP_AFTER_FOCUS_MINUTES);
  if (input.focusTimes.length > 0 && open.length === 0) return { stop: true };
  const minutesToFocus = open.length > 0 ? Math.min(...open) : null;

  let interval = pollIntervalMinutes(minutesToFocus);
  if (input.rateLimited)
    interval = Math.max(interval, Math.ceil((input.retryAfterSeconds ?? 120) / 60));
  return { stop: false, nextPollAt: toIstIso(addMinutes(input.now, interval)) };
}
