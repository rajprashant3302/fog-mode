/**
 * Turn what the passenger typed into checked train runs and reference data.
 *
 * The passenger gives the date they board, but RailRadar keys a run by the date the train leaves
 * its source station. A train that left yesterday evening and reaches the boarding station after
 * midnight is yesterday's run, so the start date is worked out from the station's day number.
 */
import type { ConnectionReference, CreateTripLeg, Reference } from "@fogmode/contracts";
import { addDays, istDate, parseIso, toIstIso } from "../lib/clock";
import { logger } from "../lib/observability";
import type { JsonObject, RailRadarClient } from "../railradar/client";
import { RailRadarError } from "../railradar/errors";
import {
  type LiveSnapshot,
  type RouteEntry,
  type ScheduledTrain,
  toCoachPosition,
  toDelayProfile,
  toLiveSnapshot,
  toScheduledTrains,
} from "../railradar/mappers";
import { callWithRetry, type RetryOptions } from "../resilience/retry";
import { runIdFor } from "../storage/train-runs";
import { ApiError, legError, ordinal } from "./errors";

const MAX_CONNECTION_HOURS = 24;
const MIN_ALTERNATIVES = 3;
const MAX_ALTERNATIVES = 6;

export interface ResolvedLeg {
  index: number;
  request: CreateTripLeg;
  trainNumber: string;
  startDate: string;
  runId: string;
  /** The raw live response, recorded for replays. */
  body: JsonObject;
  fetchedAt: Date;
  snapshot: LiveSnapshot;
  from: RouteEntry;
  to: RouteEntry;
}

/** A change of trains between resolved legs: legs[index] arrives, legs[index + 1] departs. */
export interface ResolvedChange {
  index: number;
  station: string;
  arriving: ResolvedLeg;
  departing: ResolvedLeg;
}

/** The changes of trains along the legs, in travel order, as connectionsOf walks a trip. */
export function changesOf(legs: readonly ResolvedLeg[]): ResolvedChange[] {
  return legs.flatMap((arriving, index) => {
    const departing = legs[index + 1];
    return departing ? [{ index, station: arriving.request.toStation, arriving, departing }] : [];
  });
}

const haltAt = (snapshot: LiveSnapshot, station: string, afterSequence = 0) =>
  snapshot.route.find((s) => s.isHalt && s.code === station && s.sequence > afterSequence);

/** Find the run that serves the boarding date, and check it stops at both stations in order. */
export async function resolveLeg(
  client: RailRadarClient,
  request: CreateTripLeg,
  index: number,
  retry?: RetryOptions,
): Promise<ResolvedLeg> {
  const field = `legs[${index}]`;
  const fetchLive = async (date?: string) => {
    try {
      const body = await callWithRetry(() => client.getLive(request.trainNumber, date), retry);
      return { body, fetchedAt: new Date(), snapshot: toLiveSnapshot(body) };
    } catch (error) {
      throw legError(error, index);
    }
  };

  // Try the boarding date as the start date. If the train doesn't leave its source that day,
  // any run will do to learn the boarding station's day number.
  let live = await fetchLive(request.travelDate).catch(async (error: unknown) => {
    if (error instanceof ApiError && error.code === "TRAIN_NOT_RUNNING") return fetchLive();
    throw error;
  });

  const boarding = haltAt(live.snapshot, request.fromStation);
  if (!boarding) {
    throw new ApiError(
      422,
      "STATION_NOT_ON_ROUTE",
      `The ${ordinal(index)} train doesn't stop at ${request.fromStation}.`,
      `${field}.fromStation`,
    );
  }
  const startDate = addDays(request.travelDate, -((boarding.day ?? 1) - 1));
  if (live.snapshot.startDate !== startDate) live = await fetchLive(startDate);

  const from = haltAt(live.snapshot, request.fromStation);
  const to = from && haltAt(live.snapshot, request.toStation, from.sequence);
  if (!from || !to) {
    throw new ApiError(
      422,
      "STATION_NOT_ON_ROUTE",
      `The ${ordinal(index)} train doesn't stop at ${request.toStation} after ${request.fromStation}.`,
      `${field}.toStation`,
    );
  }

  return {
    index,
    request,
    trainNumber: request.trainNumber,
    startDate,
    runId: runIdFor(request.trainNumber, startDate),
    ...live,
    from,
    to,
  };
}

export const arrivalAt = (stop: RouteEntry) => stop.scheduledArrival ?? stop.scheduledDeparture;
export const departureAt = (stop: RouteEntry) => stop.scheduledDeparture ?? stop.scheduledArrival;

/** Check legs[index + 1] leaves after legs[index] arrives, within a day. Returns both times. */
export function checkConnection(arriving: ResolvedLeg, departing: ResolvedLeg, index: number) {
  const arrives = arrivalAt(arriving.to);
  const departs = departureAt(departing.from);
  if (!arrives || !departs) {
    throw new ApiError(
      422,
      "NO_TIMETABLE",
      `We couldn't find the timetable at ${arriving.request.toStation}.`,
      arrives ? `legs[${index + 1}].fromStation` : `legs[${index}].toStation`,
    );
  }
  const gapHours = (Date.parse(departs) - Date.parse(arrives)) / 3_600_000;
  if (gapHours <= 0) {
    throw new ApiError(
      422,
      "CONNECTION_IMPOSSIBLE",
      `Train ${index + 2} leaves before train ${index + 1} arrives. Check the dates.`,
      `legs[${index + 1}].travelDate`,
    );
  }
  if (gapHours > MAX_CONNECTION_HOURS) {
    throw new ApiError(
      422,
      "CONNECTION_TOO_LONG",
      `Train ${index + 2} leaves more than a day after train ${index + 1} arrives. Check the dates.`,
      `legs[${index + 1}].travelDate`,
    );
  }
  return { arrives, departs };
}

/**
 * Reference data for the engine. Each part is optional: a failure leaves it empty, not the trip.
 * Every call runs in parallel, and a call two legs need (the same train twice) runs once.
 */
export async function fetchReference(
  client: RailRadarClient,
  legs: readonly ResolvedLeg[],
  now: Date,
  retry?: RetryOptions,
): Promise<Reference> {
  // Each distinct call once, with retries, however many legs or changes need its answer.
  const calls = new Map<string, Promise<JsonObject>>();
  const once = (key: string, call: () => Promise<JsonObject>) => {
    let pending = calls.get(key);
    if (!pending) {
      pending = callWithRetry(call, retry);
      calls.set(key, pending);
    }
    return pending;
  };
  const optional = async <T>(what: string, read: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof RailRadarError)) throw error;
      logger.warn("Reference data unavailable", { what, code: error.code });
      return fallback;
    }
  };

  const delayProfile = (leg: ResolvedLeg) =>
    optional(
      "delay profile",
      async () =>
        toDelayProfile(
          await once(`delay ${leg.trainNumber}`, () => client.getDelayProfile(leg.trainNumber)),
        ),
      [],
    );
  const coachAt = (leg: ResolvedLeg, station: string) =>
    optional(
      "coach position",
      async () =>
        toCoachPosition(
          await once(`coaches ${leg.trainNumber} ${station}`, () =>
            client.getCoachPosition(leg.trainNumber, station),
          ),
          leg.request.coach ?? null,
        ),
      null,
    );
  const alternativesTo = async (station: string, onward: ResolvedLeg) => {
    const planned = departureAt(onward.from);
    const destination = onward.request.toStation;
    const trainsBetween = (day: string) =>
      once(`between ${station} ${destination} ${day}`, () =>
        client.getTrainsBetween(station, destination, day),
      );
    return planned
      ? optional("alternatives", () => laterTrains(trainsBetween, onward, planned), [])
      : [];
  };
  const connection = async (change: ResolvedChange): Promise<ConnectionReference> => {
    const { station, arriving, departing } = change;
    const [arrivingCoach, departingCoach, alternatives] = await Promise.all([
      coachAt(arriving, station),
      coachAt(departing, station),
      alternativesTo(station, departing),
    ]);
    return {
      station,
      arriving: arrivingCoach,
      departing: departingCoach,
      alternatives,
      // RailRadar has no platform counts; the engine falls back to its station-size default.
      platformCount: null,
    };
  };

  const [profiles, connections] = await Promise.all([
    Promise.all(legs.map(delayProfile)),
    Promise.all(changesOf(legs).map(connection)),
  ]);
  const [first, ...rest] = connections;
  if (!first) throw new Error("A trip needs at least two legs");
  return {
    fetchedAt: toIstIso(now),
    delayProfiles: Object.fromEntries(legs.map((leg, i) => [leg.runId, profiles[i] ?? []])),
    connections: [first, ...rest],
  };
}

/**
 * Direct trains from the change station to where the onward leg ends, leaving after the planned
 * onward train and within a day of it: what to take if the connection is missed.
 */
async function laterTrains(
  trainsBetween: (day: string) => Promise<JsonObject>,
  onward: ResolvedLeg,
  plannedDeparture: string,
): Promise<ScheduledTrain[]> {
  const planned = parseIso(plannedDeparture).getTime();
  const date = istDate(new Date(planned));
  const later = (trains: ScheduledTrain[]) =>
    trains.filter((train) => {
      const departs = Date.parse(train.scheduledDeparture);
      return (
        train.trainNumber !== onward.trainNumber &&
        departs > planned &&
        departs <= planned + 86_400_000
      );
    });
  const fetchDay = async (day: string) => toScheduledTrains(await trainsBetween(day), day);

  let trains = later(await fetchDay(date));
  if (trains.length < MIN_ALTERNATIVES)
    trains = later([...trains, ...(await fetchDay(addDays(date, 1)))]);

  const unique = new Map(trains.map((t) => [`${t.trainNumber}@${t.scheduledDeparture}`, t]));
  return [...unique.values()]
    .sort((a, b) => Date.parse(a.scheduledDeparture) - Date.parse(b.scheduledDeparture))
    .slice(0, MAX_ALTERNATIVES);
}
