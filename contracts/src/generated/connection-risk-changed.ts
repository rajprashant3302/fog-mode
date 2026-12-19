/* Generated from contracts/events/connection-risk-changed.schema.json by `npm run generate`. Do not edit. */

export type AlertState = "ON_TRACK" | "WATCH" | "AT_RISK" | "LIKELY_MISSED" | "MADE" | "MISSED";

/**
 * The detail of a ConnectionRiskChanged event (source fogmode.engine). The engine emits one whenever a trip's alert state, the connection it is about, or the recommended next train changes, whether or not a push is sent.
 */
export interface ConnectionRiskChanged {
  schemaVersion: 2;
  tripId: string;
  now: string;
  /**
   * The change station this event is about (the trip's focus connection).
   */
  station: string;
  /**
   * Which change of trains: 0 is the first.
   */
  connectionIndex: number;
  /**
   * How many changes the journey has.
   */
  connectionCount: number;
  previousState: null | AlertState;
  state: AlertState;
  /**
   * Previous top recommended next train number, or null if none.
   */
  previousRecommendedTrain?: string | null;
  /**
   * Current top recommended next train number (alternatives[0].trainNumber), or null if none.
   */
  recommendedTrain?: string | null;
  /**
   * Chance of missing this connection.
   */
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
  /**
   * Whether this train still reaches the next change in time for the train after it. Null for the last change, or when unknown.
   */
  keepsNextConnection: boolean | null;
}
