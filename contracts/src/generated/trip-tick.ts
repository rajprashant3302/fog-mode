/* Generated from contracts/events/trip-tick.schema.json by `npm run generate`. Do not edit. */

/**
 * The detail of a TripTick event (source fogmode.ingest). Ingest emits one a minute for every trip with an open risk, so the engine re-evaluates even when no new data arrives.
 */
export interface TripTick {
  schemaVersion: 2;
  tripId: string;
  now: string;
}
