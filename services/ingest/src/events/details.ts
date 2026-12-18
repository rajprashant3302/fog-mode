/** Builders for the events ingest emits. The shapes come from @fogmode/contracts. */
import { DETAIL_TYPE, SCHEMA_VERSION, type TripTick } from "@fogmode/contracts";
import { toIstIso } from "../lib/clock";

export { DETAIL_TYPE };

export function tripTick(tripId: string, now: Date): TripTick {
  return { schemaVersion: SCHEMA_VERSION, tripId, now: toIstIso(now) };
}
