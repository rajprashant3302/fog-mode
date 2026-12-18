/**
 * Alert states, with hysteresis so the verdict doesn't flap as P_miss wobbles.
 *
 *   ON_TRACK -> WATCH          P_miss >= 20%                      back below 10%
 *   WATCH -> AT_RISK           P_miss >= 50% on a fresh report    back below 35%
 *   AT_RISK -> LIKELY_MISSED   P_miss >= 85% on a fresh report    back below 70%
 *
 * A fresh report is a TrainRunUpdated with newly observed data (source live or phone, newer
 * observedAt). Ticks and stale data can lower confidence but never escalate on their own:
 * escalate only on news. MADE and MISSED are final, set once leg 2 has left.
 */
import type { AlertState } from "@fogmode/contracts";
import { notImplemented } from "../lib/not-implemented";

export const FINAL_STATES: ReadonlySet<AlertState> = new Set(["MADE", "MISSED"]);

export interface Band {
  state: AlertState;
  /** Move up into this state when P_miss reaches this. */
  enterAt: number;
  /** Drop back out of this state when P_miss falls below this. */
  leaveBelow: number;
  needsFreshReport: boolean;
}

export const BANDS: readonly Band[] = [
  { state: "WATCH", enterAt: 0.2, leaveBelow: 0.1, needsFreshReport: false },
  { state: "AT_RISK", enterAt: 0.5, leaveBelow: 0.35, needsFreshReport: true },
  { state: "LIKELY_MISSED", enterAt: 0.85, leaveBelow: 0.7, needsFreshReport: true },
];

/** Apply BANDS to the current state. Final states never change. */
export function nextState(
  _current: AlertState,
  _missProbability: number,
  _options: { freshReport: boolean },
): AlertState {
  return notImplemented("nextState"); // TODO(prashant)
}
