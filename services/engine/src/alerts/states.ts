/**
 * Alert states, with hysteresis so the verdict doesn't flap as P_miss wobbles.
 *
 *   ON_TRACK -> WATCH          P_miss >= 20%                      back below 10%
 *   WATCH -> AT_RISK           P_miss >= 50% on a fresh report    back below 35%
 *   AT_RISK -> LIKELY_MISSED   P_miss >= 85% on a fresh report    back below 70%
 *
 * A fresh report is a TrainRunUpdated with newly observed data (source live or phone, newer
 * observedAt). Ticks and stale data can lower confidence but never escalate on their own:
 * escalate only on news. MADE and MISSED are final, set per change once its onward train has left.
 */
import type { AlertState } from "@fogmode/contracts";

export const FINAL_STATES: ReadonlySet<AlertState> = new Set(["MADE", "MISSED"]);

// Assumptions: hysteresis probability thresholds chosen to prevent flapping on noisy winter updates.
export const WATCH_ENTER_AT = 0.2;
export const WATCH_LEAVE_BELOW = 0.1;
export const AT_RISK_ENTER_AT = 0.5;
export const AT_RISK_LEAVE_BELOW = 0.35;
export const LIKELY_MISSED_ENTER_AT = 0.85;
export const LIKELY_MISSED_LEAVE_BELOW = 0.7;

export interface Band {
  state: AlertState;
  /** Move up into this state when P_miss reaches this. */
  enterAt: number;
  /** Drop back out of this state when P_miss falls below this. */
  leaveBelow: number;
  needsFreshReport: boolean;
}

export const BANDS: readonly Band[] = [
  {
    state: "WATCH",
    enterAt: WATCH_ENTER_AT,
    leaveBelow: WATCH_LEAVE_BELOW,
    needsFreshReport: false,
  },
  {
    state: "AT_RISK",
    enterAt: AT_RISK_ENTER_AT,
    leaveBelow: AT_RISK_LEAVE_BELOW,
    needsFreshReport: true,
  },
  {
    state: "LIKELY_MISSED",
    enterAt: LIKELY_MISSED_ENTER_AT,
    leaveBelow: LIKELY_MISSED_LEAVE_BELOW,
    needsFreshReport: true,
  },
];

const LIVE_ORDER: readonly AlertState[] = ["ON_TRACK", ...BANDS.map((band) => band.state)];

/** Apply BANDS to the current state. Final states never change. */
export function nextState(
  current: AlertState,
  missProbability: number,
  options: { freshReport: boolean },
): AlertState {
  if (FINAL_STATES.has(current)) return current;

  const currentIdx = LIVE_ORDER.indexOf(current);
  if (currentIdx === -1) return current;

  // Escalate to the highest eligible band above current.
  let escalatedIdx = currentIdx;
  for (let bandIdx = currentIdx; bandIdx < BANDS.length; bandIdx += 1) {
    const band = BANDS[bandIdx];
    if (!band) continue;
    if (missProbability >= band.enterAt && (!band.needsFreshReport || options.freshReport)) {
      escalatedIdx = bandIdx + 1;
    }
  }
  if (escalatedIdx > currentIdx) {
    return LIVE_ORDER[escalatedIdx] ?? current;
  }

  // De-escalate step by step only when P_miss drops below each band's leaveBelow threshold.
  let nextIdx = currentIdx;
  while (nextIdx > 0) {
    const currentBand = BANDS[nextIdx - 1];
    if (!currentBand || missProbability >= currentBand.leaveBelow) break;
    nextIdx -= 1;
  }
  return LIVE_ORDER[nextIdx] ?? current;
}
