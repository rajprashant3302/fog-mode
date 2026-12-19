/**
 * Emit a TripTick for every trip with an open risk, so verdicts keep ageing without new data.
 *
 * Only trips with at least one run still being polled are ticked: once every run has stopped,
 * every connection is decided, and a replayed night is never ticked with the real clock.
 */
import { DETAIL_TYPE } from "@fogmode/contracts";
import { tripTick } from "../events/details";
import type { EventPublisher } from "../events/publisher";
import type { TrainRunsRepository } from "../storage/train-runs";
import type { TripsRepository } from "../storage/trips";

export interface TickDeps {
  trips: TripsRepository;
  runs: TrainRunsRepository;
  publisher: EventPublisher;
}

export async function tickOpenRiskTrips(
  deps: TickDeps,
  now: Date,
): Promise<{ ticked: number; skipped: number }> {
  const trips = await deps.trips.openRiskTrips();
  if (trips.length === 0) return { ticked: 0, skipped: 0 };

  const active = await deps.runs.activeRunIds(trips.flatMap((trip) => trip.runIds));
  const due = trips.filter((trip) => trip.runIds.some((runId) => active.has(runId)));
  await deps.publisher.publish(
    DETAIL_TYPE.tripTick,
    due.map((trip) => tripTick(trip.tripId, now)),
  );
  return { ticked: due.length, skipped: trips.length - due.length };
}
