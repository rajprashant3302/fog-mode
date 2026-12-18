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
export const FAILURE_THRESHOLD = 5;
export const OPEN_MS = 120_000;

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: string | null;
}

export const CLOSED_CIRCUIT: CircuitSnapshot = {
  state: "CLOSED",
  consecutiveFailures: 0,
  openedAt: null,
};

export class CircuitBreaker {
  private snapshot: CircuitSnapshot;

  constructor(snapshot: CircuitSnapshot = CLOSED_CIRCUIT) {
    this.snapshot = { ...snapshot };
  }

  toJSON(): CircuitSnapshot {
    return { ...this.snapshot };
  }

  /** Whether the poller may call RailRadar now. May move OPEN to HALF_OPEN. */
  allowsCall(now: Date): boolean {
    if (this.snapshot.state !== "OPEN") return true;
    const openedAt = this.snapshot.openedAt ? Date.parse(this.snapshot.openedAt) : 0;
    if (now.getTime() - openedAt < OPEN_MS) return false;
    this.snapshot = { ...this.snapshot, state: "HALF_OPEN" };
    return true;
  }

  recordSuccess(): void {
    this.snapshot = { ...CLOSED_CIRCUIT };
  }

  /** Count a failure whose action is "retry" or "fatal". no_data and bad_input don't count. */
  recordFailure(now: Date): void {
    const consecutiveFailures = this.snapshot.consecutiveFailures + 1;
    const trips = this.snapshot.state === "HALF_OPEN" || consecutiveFailures >= FAILURE_THRESHOLD;
    this.snapshot = trips
      ? { state: "OPEN", consecutiveFailures, openedAt: now.toISOString() }
      : { ...this.snapshot, consecutiveFailures };
  }
}
