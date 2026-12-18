/**
 * RailRadar error codes, and what ingest does about each one.
 *
 * RailRadar answers errors with {"success": false, "error": {"code", "message", "details"}}.
 * Branch on the code, not only the HTTP status: a 404 can mean a mistyped train number or a train
 * that simply has no live data yet, and those need different handling.
 */

/**
 * - retry: transient. Retry now with backoff (1, 2, 4 s), then count one failure.
 * - back_off: rate limited. Stop calling for this round and poll later. Never retry at once.
 * - no_data: RailRadar has nothing yet, but the request was right. Use schedule and history.
 * - bad_input: the trip itself is wrong (train, station or date). Tell the user at entry.
 * - config: our key or plan is wrong. Alert the team; users see degraded estimates.
 * - fatal: RailRadar is broken in a way retries won't fix. Count a failure, alert the team.
 */
export type Action = "retry" | "back_off" | "no_data" | "bad_input" | "config" | "fatal";

export const ACTIONS: Readonly<Record<string, Action>> = {
  VALIDATION_ERROR: "bad_input",
  INVALID_DATE: "bad_input",
  UNAUTHORIZED: "config",
  FORBIDDEN: "config",
  HISTORICAL_NOT_INCLUDED: "config",
  TRAIN_NOT_FOUND: "bad_input",
  STATION_NOT_FOUND: "bad_input",
  COACH_DATA_UNAVAILABLE: "no_data",
  LIVE_DATA_UNAVAILABLE: "no_data",
  // At trip entry, details.candidates lists the start dates the train does run on: offer them.
  TRAIN_NOT_RUNNING: "bad_input",
  TOO_MANY_REQUESTS: "back_off",
  INTERNAL_ERROR: "retry",
  DB_SCHEMA_ERROR: "fatal",
  SERVICE_UNAVAILABLE: "retry",
  // Ours, not RailRadar's: no HTTP response at all (timeout, DNS, connection reset).
  TIMEOUT: "retry",
};

/** Used only when the body carries no code we know. */
const ACTIONS_BY_STATUS: Readonly<Record<number, Action>> = {
  400: "bad_input",
  401: "config",
  403: "config",
  404: "no_data",
  422: "bad_input",
  429: "back_off",
};

export function actionFor(code: string | null, httpStatus: number | null): Action {
  const byCode = code ? ACTIONS[code] : undefined;
  if (byCode) return byCode;
  if (httpStatus === null || httpStatus >= 500) return "retry";
  return ACTIONS_BY_STATUS[httpStatus] ?? "fatal";
}

export interface RailRadarErrorInit {
  code: string;
  httpStatus: number | null;
  message?: string;
  details?: Record<string, unknown>;
  retryAfterSeconds?: number | null;
}

/** A failed RailRadar call. `code` goes into TrainRunUpdated.error.code as it is. */
export class RailRadarError extends Error {
  override name = "RailRadarError";
  readonly code: string;
  readonly httpStatus: number | null;
  readonly details: Record<string, unknown>;
  readonly retryAfterSeconds: number | null;

  constructor(init: RailRadarErrorInit) {
    super(
      `${init.code} (HTTP ${init.httpStatus ?? "none"})${init.message ? `: ${init.message}` : ""}`,
    );
    this.code = init.code;
    this.httpStatus = init.httpStatus;
    this.details = init.details ?? {};
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }

  get action(): Action {
    return actionFor(this.code, this.httpStatus);
  }
}
