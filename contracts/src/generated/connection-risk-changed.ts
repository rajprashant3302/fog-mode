/* Generated from contracts/events/connection-risk-changed.schema.json by `npm run generate`. Do not edit. */

export type AlertState = "ON_TRACK" | "WATCH" | "AT_RISK" | "LIKELY_MISSED" | "MADE" | "MISSED";

/**
 * The detail of a ConnectionRiskChanged event (source fogmode.engine). The engine emits one whenever a trip's alert state changes, whether or not a push is sent.
 */
export interface ConnectionRiskChanged {
  schemaVersion: 1;
  tripId: string;
  now: string;
  previousState: null | AlertState;
  state: AlertState;
  missProbability: number;
  /**
   * One line, written for the passenger.
   */
  reason: string;
  decideBy: string | null;
  alternatives: Alternative[];
  /**
   * Whether this change sends a notification.
   */
  push: boolean;
}
export interface Alternative {
  trainNumber: string;
  departure: string;
  makeProbability: number;
  expectedArrival: string | null;
}
