/**
 * Snap a phone location fix to leg 1's route, so the phone can stand in for RailRadar.
 *
 * The route comes from RailRadar's live response with geometry=true, saved when the trip is
 * created. Only the snapped position is stored, never the raw coordinates. A fix is rejected
 * when it is too far from the route (the passenger is not on the train) or too inaccurate.
 */
import { notImplemented } from "../lib/not-implemented";

export const EARTH_RADIUS_KM = 6371.0088;
export const MAX_OFFSET_KM = 1;
export const MAX_ACCURACY_METERS = 500;

export interface RoutePoint {
  latitude: number;
  longitude: number;
  /** Set on points that are stations, so a fix can be turned into a last-station. */
  stationCode?: string;
}

export interface SnappedPosition {
  /** Distance from the first route point, along the route. */
  distanceAlongKm: number;
  /** Distance from the fix to the nearest point on the route. */
  offsetKm: number;
  /** Index in the route of the last station passed, if any. */
  lastStationIndex: number | null;
}

export function snapToRoute(
  _latitude: number,
  _longitude: number,
  _route: readonly RoutePoint[],
): SnappedPosition {
  // TODO(mrinal): project onto each segment (an equirectangular projection is accurate enough
  // over a few kilometres), keep the nearest, and add up segment lengths with haversine.
  return notImplemented("snapToRoute");
}
