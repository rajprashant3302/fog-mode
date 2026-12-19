/* Generated from contracts/events/train-run-updated.schema.json by `npm run generate`. Do not edit. */

export type StationCode = string;

/**
 * The detail of a TrainRunUpdated event (source fogmode.ingest). Ingest emits one after every poll, replayed record or phone location fix, including polls that failed.
 */
export interface TrainRunUpdated {
  schemaVersion: 1;
  /**
   * <trainNumber>#<startDate>.
   */
  runId: string;
  trainNumber: string;
  /**
   * The day the train leaves its source station, in IST.
   */
  startDate: string;
  /**
   * The clock of this event: real time when live, simulated time during a replay. The engine must use this, never the system clock.
   */
  now: string;
  /**
   * live: fresh API data. stale: the last observation is old, or the latest poll failed. phone: a location fix from the passenger. schedule: nothing observed yet.
   */
  source: "live" | "stale" | "phone" | "schedule";
  /**
   * When the train's position was last observed (RailRadar lastUpdatedAt, or the phone fix time). Null if never observed.
   */
  observedAt: string | null;
  delayMinutes: number | null;
  lastStation: null | {
    code: StationCode;
    sequence: number;
  };
  /**
   * Every halting stop of the run in route order, passed ones included (with their actual times).
   */
  stops: Stop[];
  exceptions: Exception[];
  /**
   * Set when the latest poll failed. The rest of the event then carries the last good data.
   */
  error: null | {
    /**
     * RailRadar error.code, or TIMEOUT for a transport failure.
     */
    code: string;
    httpStatus: number | null;
    consecutiveFailures: number;
  };
}
export interface Stop {
  code: StationCode;
  sequence: number;
  scheduledArrival?: string | null;
  scheduledDeparture?: string | null;
  actualArrival?: string | null;
  actualDeparture?: string | null;
  platform?: string | null;
}
export interface Exception {
  type: "cancelled" | "partially_cancelled" | "diverted" | "rescheduled";
  stationCode?: StationCode;
  details?: string;
}
