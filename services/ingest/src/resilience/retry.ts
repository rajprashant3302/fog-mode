/** Retry a RailRadar call with fixed backoff, for transient failures only. */
import { REQUEST_TIMEOUT_MS } from "../railradar/client";
import { RailRadarError } from "../railradar/errors";

export const BACKOFF_MS: readonly number[] = [1000, 2000, 4000];

export interface RetryOptions {
  delaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  /**
   * Milliseconds left for RailRadar calls. No attempt starts, and no backoff begins, unless it
   * and one whole request still fit: the caller keeps time to save state and answer.
   */
  timeLeftMs?: () => number;
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const outOfTime = () =>
  new RailRadarError({ code: "TIMEOUT", httpStatus: null, message: "No time left to call" });

/**
 * Call, and on a RailRadarError whose action is "retry" wait and call again. Gives up after
 * delaysMs.length retries, or when time runs out, and rethrows the last error. Any other error,
 * including a 429, is rethrown at once: retrying a rate limit only makes it worse.
 */
export async function callWithRetry<T>(
  call: () => Promise<T>,
  { delaysMs = BACKOFF_MS, sleep = sleepFor, timeLeftMs }: RetryOptions = {},
): Promise<T> {
  const fits = (waitMs: number) => !timeLeftMs || timeLeftMs() >= waitMs + REQUEST_TIMEOUT_MS;
  if (!fits(0)) throw outOfTime();

  for (const delay of delaysMs) {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof RailRadarError) || error.action !== "retry") throw error;
      if (!fits(delay)) throw error;
      await sleep(delay);
    }
  }
  return call();
}
