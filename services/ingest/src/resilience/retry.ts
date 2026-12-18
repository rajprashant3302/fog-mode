/** Retry a RailRadar call with fixed backoff, for transient failures only. */
import { RailRadarError } from "../railradar/errors";

export const BACKOFF_MS: readonly number[] = [1000, 2000, 4000];

export interface RetryOptions {
  delaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Call, and on a RailRadarError whose action is "retry" wait and call again. Gives up after
 * delaysMs.length retries and rethrows the last error. Any other error, including a 429, is
 * rethrown at once: retrying a rate limit only makes it worse.
 */
export async function callWithRetry<T>(
  call: () => Promise<T>,
  { delaysMs = BACKOFF_MS, sleep = sleepFor }: RetryOptions = {},
): Promise<T> {
  for (const delay of delaysMs) {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof RailRadarError) || error.action !== "retry") throw error;
      await sleep(delay);
    }
  }
  return call();
}
