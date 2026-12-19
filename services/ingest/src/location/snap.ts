/**
 * Snap a phone location fix to the current train's route, so the phone can stand in for RailRadar.
 *
 * The route comes from RailRadar's /route endpoint and is cached in S3 (storage/routes.ts).
 * Only the snapped position is stored, never the raw coordinates. A fix is rejected when it is
 * too far from the route (the passenger is not on the train) or too inaccurate.
 */
export const EARTH_RADIUS_KM = 6371.0088;
export const MAX_OFFSET_KM = 1;
export const MAX_ACCURACY_METERS = 500;

export interface RoutePoint {
  latitude: number;
  longitude: number;
  /** Set on points that are stations, so a fix can be turned into a last-station. */
  stationCode?: string;
  /** The station's sequence on the train's route, when known. */
  sequence?: number;
}

export interface SnappedPosition {
  /** Distance from the first route point, along the route. */
  distanceAlongKm: number;
  /** Distance from the fix to the nearest point on the route. */
  offsetKm: number;
  /** Index in the route of the last station passed, if any. */
  lastStationIndex: number | null;
  /** Index in the route of the next station ahead, if any. */
  nextStationIndex: number | null;
}

const radians = (degrees: number) => (degrees * Math.PI) / 180;

export function haversineKm(a: RoutePoint, b: RoutePoint): number {
  const dLat = radians(b.latitude - a.latitude);
  const dLon = radians(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Distance along the route to each point, starting at 0. */
export function cumulativeKm(route: readonly RoutePoint[]): number[] {
  const distances = [0];
  for (let i = 1; i < route.length; i += 1) {
    distances.push(
      (distances[i - 1] ?? 0) + haversineKm(route[i - 1] as RoutePoint, route[i] as RoutePoint),
    );
  }
  return distances;
}

export function snapToRoute(
  latitude: number,
  longitude: number,
  route: readonly RoutePoint[],
): SnappedPosition {
  if (route.length === 0) throw new Error("Cannot snap to an empty route");
  const distances = cumulativeKm(route);

  // Project onto each segment in a local flat (equirectangular) frame around the fix: accurate
  // enough over the few kilometres that matter here.
  const kmPerDegLat = radians(1) * EARTH_RADIUS_KM;
  const kmPerDegLon = kmPerDegLat * Math.cos(radians(latitude));
  const toXy = (p: RoutePoint) => ({
    x: (p.longitude - longitude) * kmPerDegLon,
    y: (p.latitude - latitude) * kmPerDegLat,
  });

  let best = { offsetKm: Number.POSITIVE_INFINITY, distanceAlongKm: 0, segment: 0 };
  const segments = Math.max(route.length - 1, 1);
  for (let i = 0; i < segments; i += 1) {
    const start = route[i] as RoutePoint;
    const end = route[Math.min(i + 1, route.length - 1)] as RoutePoint;
    const a = toXy(start);
    const b = toXy(end);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    const t =
      lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, -(a.x * dx + a.y * dy) / lengthSquared));
    const offsetKm = Math.hypot(a.x + t * dx, a.y + t * dy);
    if (offsetKm < best.offsetKm) {
      const along = (distances[i] ?? 0) + t * haversineKm(start, end);
      best = { offsetKm, distanceAlongKm: along, segment: i };
    }
  }

  let lastStationIndex: number | null = null;
  let nextStationIndex: number | null = null;
  route.forEach((point, index) => {
    if (!point.stationCode) return;
    if ((distances[index] ?? 0) <= best.distanceAlongKm) lastStationIndex = index;
    else nextStationIndex ??= index;
  });

  return {
    distanceAlongKm: Math.round(best.distanceAlongKm * 10) / 10,
    offsetKm: Math.round(best.offsetKm * 1000) / 1000,
    lastStationIndex,
    nextStationIndex,
  };
}
