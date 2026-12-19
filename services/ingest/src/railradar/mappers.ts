/**
 * Turn RailRadar response bodies into Fog Mode's own shapes.
 *
 * RailRadar is an outside service, so every field is read defensively: a missing or oddly typed
 * field becomes null rather than a crash. Times are normalised to IST ISO strings.
 */
import type {
  ConnectionReference,
  Reference,
  RunException,
  Stop,
  TrainRunUpdated,
} from "@fogmode/contracts";
import { addDays, istAt, toIstIso, toIstIsoOrNull } from "../lib/clock";
import type { RoutePoint } from "../location/snap";
import { haversineKm } from "../location/snap";
import type { JsonObject } from "./client";
import { RailRadarError } from "./errors";

export type LastStation = NonNullable<TrainRunUpdated["lastStation"]>;
export type CoachPosition = NonNullable<ConnectionReference["arriving"]>;
export type DelayProfile = NonNullable<Reference["delayProfiles"][string]>;
export type ScheduledTrain = ConnectionReference["alternatives"][number];

/** One station on a run's route, halting or not. */
export interface RouteEntry extends Stop {
  isHalt: boolean;
  /** Day of the run (1 = the start date) on which the train leaves this station. */
  day: number | null;
}

export interface LiveSnapshot {
  startDate: string | null;
  /** RailRadar's run status, such as "running" or "completed". */
  status: string | null;
  observedAt: string | null;
  delayMinutes: number | null;
  lastStation: LastStation | null;
  route: RouteEntry[];
  exceptions: RunException[];
}

const obj = (value: unknown): JsonObject | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const int = (value: unknown): number | null => {
  const n = num(value);
  return n === null ? null : Math.round(n);
};
const code = (value: unknown): string | null => text(value)?.toUpperCase().slice(0, 10) ?? null;

/** The `data` object of a success envelope. */
export function dataOf(body: JsonObject): JsonObject {
  const data = obj(body.data);
  if (body.success === false || !data) {
    throw new RailRadarError({ code: "INVALID_RESPONSE", httpStatus: 200, message: "no data" });
  }
  return data;
}

// ---------------------------------------------------------------- live status

// Actual times count only when observed. Upcoming stops can carry predictions instead.
const PASSED_STATUSES = new Set(["departed", "arrived", "at-station", "passed"]);

function toRouteEntry(raw: unknown): RouteEntry | null {
  const stop = obj(raw);
  const stationCode = code(stop?.stationCode);
  const sequence = int(stop?.sequence);
  if (!stop || !stationCode || sequence === null || sequence < 1) return null;
  const observed =
    stop.provenance === undefined
      ? PASSED_STATUSES.has(text(stop.status) ?? "")
      : stop.provenance === "observed";
  return {
    code: stationCode,
    sequence,
    isHalt: stop.isHalt !== false,
    day: int(stop.departureDay) ?? int(stop.arrivalDay),
    scheduledArrival: toIstIsoOrNull(stop.scheduledArrival),
    scheduledDeparture: toIstIsoOrNull(stop.scheduledDeparture),
    actualArrival: observed ? toIstIsoOrNull(stop.actualArrival) : null,
    actualDeparture: observed ? toIstIsoOrNull(stop.actualDeparture) : null,
    platform: text(stop.platform),
  };
}

const EXCEPTION_TYPES: Record<string, RunException["type"]> = {
  cancelled: "cancelled",
  canceled: "cancelled",
  cancellation: "cancelled",
  fully_cancelled: "cancelled",
  partially_cancelled: "partially_cancelled",
  partially_canceled: "partially_cancelled",
  partial_cancellation: "partially_cancelled",
  diverted: "diverted",
  diversion: "diverted",
  rescheduled: "rescheduled",
  reschedule: "rescheduled",
};

function toException(raw: unknown): RunException | null {
  const exception = obj(raw);
  const key = (text(exception?.type) ?? text(exception?.kind) ?? "")
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  const type = EXCEPTION_TYPES[key];
  if (!exception || !type) return null;
  const stationCode = code(exception.stationCode) ?? code(obj(exception.station)?.code);
  const details =
    text(exception.message) ?? text(exception.reason) ?? text(exception.details) ?? null;
  return {
    type,
    ...(stationCode ? { stationCode } : {}),
    ...(details ? { details } : {}),
  };
}

export function toLiveSnapshot(body: JsonObject): LiveSnapshot {
  const data = dataOf(body);
  const route = list(data.route)
    .map(toRouteEntry)
    .filter((entry): entry is RouteEntry => entry !== null)
    .sort((a, b) => a.sequence - b.sequence);

  const current = obj(data.currentLocation);
  const currentCode = code(current?.stationCode);
  const currentSequence = int(current?.sequence);
  const lastPassed = route.filter((s) => s.actualArrival || s.actualDeparture).at(-1);
  const lastStation: LastStation | null =
    currentCode && currentSequence
      ? { code: currentCode, sequence: currentSequence }
      : lastPassed
        ? { code: lastPassed.code, sequence: lastPassed.sequence }
        : null;

  return {
    startDate: text(data.startDate),
    status: text(data.status),
    observedAt: toIstIsoOrNull(data.lastUpdatedAt),
    delayMinutes: int(data.delayMinutes) ?? int(current?.delayMinutes),
    lastStation,
    route,
    exceptions: list(data.exceptions)
      .map(toException)
      .filter((e): e is RunException => e !== null),
  };
}

/** The halting stops of a route, in the contract's Stop shape. */
export const haltingStops = (route: readonly RouteEntry[]): Stop[] =>
  route.filter((entry) => entry.isHalt).map(({ isHalt: _, day: __, ...stop }) => stop);

// ---------------------------------------------------------------- reference data

export function toDelayProfile(body: JsonObject): DelayProfile {
  return list(dataOf(body).route).flatMap((raw) => {
    const stop = obj(raw);
    const stationCode = code(stop?.stationCode);
    if (!stop || !stationCode) return [];
    return [
      {
        code: stationCode,
        avgArrivalDelayMinutes: num(stop.arrivalDelayMinutes) ?? num(stop.delayArrival),
        avgDepartureDelayMinutes: num(stop.departureDelayMinutes) ?? num(stop.delayDeparture),
      },
    ];
  });
}

/** Where `coach` stops at the station. coachIndex is null when the coach is unknown. */
export function toCoachPosition(body: JsonObject, coach: string | null): CoachPosition {
  const data = dataOf(body);
  const rake = list(data.rake).map(obj);
  const wanted = coach?.trim().toUpperCase();
  const match = wanted ? rake.find((c) => text(c?.code)?.toUpperCase() === wanted) : undefined;
  const totalCoaches = int(data.totalCoaches) ?? (rake.length || null);
  return {
    platform: text(obj(data.station)?.platform),
    coachIndex: match ? int(match.position) : null,
    totalCoaches: totalCoaches && totalCoaches > 0 ? totalCoaches : null,
  };
}

const HH_MM = /^\d{2}:\d{2}/;

/** Direct trains in a trains-between response. `date` is the date they leave the from station. */
export function toScheduledTrains(body: JsonObject, date: string): ScheduledTrain[] {
  return list(dataOf(body).trains).flatMap((raw) => {
    const item = obj(raw);
    const trainNumber = text(obj(item?.train)?.number);
    const from = obj(item?.from);
    const to = obj(item?.to);
    const departs = text(from?.departure);
    const arrives = text(to?.arrival);
    if (!trainNumber || !departs || !arrives || !HH_MM.test(departs) || !HH_MM.test(arrives)) {
      return [];
    }
    try {
      const departure = istAt(date, departs.slice(0, 5));
      const fromDay = int(from?.day);
      const toDay = int(to?.day);
      let arrival = istAt(
        addDays(date, fromDay !== null && toDay !== null ? toDay - fromDay : 0),
        arrives.slice(0, 5),
      );
      if (arrival <= departure) arrival = new Date(arrival.getTime() + 86_400_000);
      return [
        {
          trainNumber,
          scheduledDeparture: toIstIso(departure),
          scheduledArrival: toIstIso(arrival),
        },
      ];
    } catch {
      return [];
    }
  });
}

// ---------------------------------------------------------------- route geometry

const MIN_POINT_SPACING_KM = 0.2;

/** Route points for snapping: the track, thinned out, with stations marked. */
export function toRoutePoints(body: JsonObject): RoutePoint[] {
  const data = dataOf(body);
  const geometry = obj(obj(data.geojson)?.geometry) ?? obj(data.geometry);
  const track: RoutePoint[] = list(geometry?.coordinates).flatMap((pair) => {
    const [lng, lat] = list(pair).map(num);
    return lat != null && lng != null ? [{ latitude: lat, longitude: lng }] : [];
  });
  const stations = list(data.stops).flatMap((raw) => {
    const stop = obj(raw);
    const stationCode = code(stop?.code) ?? code(stop?.stationCode);
    const latitude = num(stop?.lat);
    const longitude = num(stop?.lng);
    if (!stationCode || latitude === null || longitude === null) return [];
    return [{ latitude, longitude, stationCode, sequence: int(stop?.sequence) ?? undefined }];
  });

  if (track.length < 2) return stations;

  // Mark each station on its nearest track point, moving forward only.
  let cursor = 0;
  for (const station of stations) {
    let nearest = cursor;
    for (let i = cursor; i < track.length; i += 1) {
      if (
        haversineKm(station, track[i] as RoutePoint) <
        haversineKm(station, track[nearest] as RoutePoint)
      ) {
        nearest = i;
      }
    }
    const point = track[nearest] as RoutePoint;
    if (!point.stationCode) {
      point.stationCode = station.stationCode;
      if (station.sequence !== undefined) point.sequence = station.sequence;
    }
    cursor = nearest;
  }

  const thinned: RoutePoint[] = [];
  for (const [index, point] of track.entries()) {
    const previous = thinned.at(-1);
    const keep =
      !previous ||
      point.stationCode ||
      index === track.length - 1 ||
      haversineKm(previous, point) >= MIN_POINT_SPACING_KM;
    if (keep) thinned.push(point);
  }
  return thinned;
}
