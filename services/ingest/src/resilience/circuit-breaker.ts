/**
 * A circuit breaker around RailRadar, shared by every poller run.
 *
 * When RailRadar keeps failing, stop calling it for a while: each failed call costs quota and
 * time, and the engine already copes with stale data.
 *
 *   CLOSED     Calls go through. FAILURE_THRESHOLD failures in a row -> OPEN.
 *   OPEN       No calls until OPEN_MS have passed -> HALF_OPEN.
 *   HALF_OPEN  One trial call. Success -> CLOSED. Failure -> OPEN again.
 *
 * The poller loads the state from the TrainRuns table (CIRCUIT_PK, STATE_SK) at the start of a
 * run and saves it at the end, so a cold start does not forget an outage.
 */
import { notImplemented } from "../lib/not-implemented";

export const FAILURE_THRESHOLD = 5;
export const OPEN_MS = 120_000;

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: string | null;
}

export class CircuitBreaker {
  constructor(
    private snapshot: CircuitSnapshot = { state: "CLOSED", consecutiveFailures: 0, openedAt: null },
  ) {}

  toJSON(): CircuitSnapshot {
    return { ...this.snapshot };
  }

  /** Whether the poller may call RailRadar now. May move OPEN to HALF_OPEN. */
  allowsCall(_now: Date): boolean {
    // TODO(mrinal): the transitions in the header comment.
    return notImplemented("CircuitBreaker.allowsCall");
  }

  recordSuccess(): void {
    notImplemented("CircuitBreaker.recordSuccess");
  }

  /** Count a failure whose action is "retry" or "fatal". no_data and bad_input don't count. */
  recordFailure(_now: Date): void {
    notImplemented("CircuitBreaker.recordFailure");
  }
}
