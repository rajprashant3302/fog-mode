/**
 * A journey is two to four trains. Leg i ends where leg i + 1 starts, and that station is
 * connection i: the change of trains Fog Mode watches. Ingest, engine and web all walk a trip's
 * connections through here, so they agree on the order and the stations.
 */
import type { Leg } from "./generated/trip";

/**
 * Starts a connection's reason when the engine had no data to estimate it from. The page reads
 * it to show "waiting for data" rather than the placeholder probability.
 */
export const INSUFFICIENT_DATA_PREFIX = "Insufficient data:";

export interface Connection {
  /** 0 for the first change of trains. */
  index: number;
  /** Where the passenger changes trains: legs[index].toStation. */
  station: string;
  /** The train the passenger arrives on: legs[index]. */
  arriving: Leg;
  /** The train the passenger changes to: legs[index + 1]. */
  departing: Leg;
}

/** The trip's connections in travel order. One fewer than the legs. */
export function connectionsOf(legs: readonly Leg[]): Connection[] {
  const connections: Connection[] = [];
  for (let index = 0; index + 1 < legs.length; index += 1) {
    const arriving = legs[index];
    const departing = legs[index + 1];
    if (!arriving || !departing) continue;
    connections.push({ index, station: arriving.toStation, arriving, departing });
  }
  return connections;
}
