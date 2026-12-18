/**
 * Estimate the delay from a snapped phone position: where the timetable says the train should be
 * now, against where it is. Interpolates between the halting stops on either side of the fix.
 */
import type { Stop } from "@fogmode/contracts";
import { cumulativeKm, type RoutePoint, type SnappedPosition } from "./snap";

/** Trains rarely run early; a larger "early" figure means the fix is at a station stop. */
const MAX_EARLY_MINUTES = 15;

export function estimateDelayMinutes(
  route: readonly RoutePoint[],
  snapped: SnappedPosition,
  stops: readonly Stop[],
  at: Date,
): number | null {
  const distances = cumulativeKm(route);
  const stopsByCode = new Map(stops.map((stop) => [stop.code, stop]));
  let previous: { km: number; time: number } | null = null;
  let next: { km: number; time: number } | null = null;

  route.forEach((point, index) => {
    const stop = point.stationCode ? stopsByCode.get(point.stationCode) : undefined;
    const km = distances[index] ?? 0;
    if (!stop) return;
    if (km <= snapped.distanceAlongKm) {
      const time = stop.scheduledDeparture ?? stop.scheduledArrival;
      if (time) previous = { km, time: Date.parse(time) };
    } else if (!next) {
      const time = stop.scheduledArrival ?? stop.scheduledDeparture;
      if (time) next = { km, time: Date.parse(time) };
    }
  });

  const before = previous as { km: number; time: number } | null;
  const after = next as { km: number; time: number } | null;
  if (!before || !after || after.km <= before.km) return null;

  const fraction = (snapped.distanceAlongKm - before.km) / (after.km - before.km);
  const scheduledHere = before.time + fraction * (after.time - before.time);
  return Math.max(-MAX_EARLY_MINUTES, Math.round((at.getTime() - scheduledHere) / 60_000));
}
