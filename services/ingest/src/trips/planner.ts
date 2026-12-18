/**
 * Turn what the passenger typed into checked train runs and reference data.
 *
 * The passenger gives the date they board, but RailRadar keys a run by the date the train leaves
 * its source station. A train that left yesterday evening and reaches the boarding station after
 * midnight is yesterday's run, so the start date is worked out from the station's day number.
 */
import type { CreateTripLeg, Reference } from "@fogmode/contracts";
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
import { ApiError, legError } from "./errors";

const MAX_CONNECTION_HOURS = 24;
const MIN_ALTERNATIVES = 3;
const MAX_ALTERNATIVES = 6;

export interface ResolvedLeg {
  index: 0 | 1;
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

const haltAt = (snapshot: LiveSnapshot, station: string, afterSequence = 0) =>
  snapshot.route.find((s) => s.isHalt && s.code === station && s.sequence > afterSequence);

/** Find the run that serves the boarding date, and check it stops at both stations in order. */
export async function resolveLeg(
  client: RailRadarClient,
  request: CreateTripLeg,
  index: 0 | 1,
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
      `The ${index === 0 ? "first" : "second"} train doesn't stop at ${request.fromStation}.`,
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
      `The ${index === 0 ? "first" : "second"} train doesn't stop at ${request.toStation} after ${request.fromStation}.`,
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

/** Check the second train leaves after the first arrives. Returns both scheduled times. */
export function checkConnection(leg1: ResolvedLeg, leg2: ResolvedLeg) {
  const arrives = arrivalAt(leg1.to);
  const departs = departureAt(leg2.from);
  if (!arrives || !departs) {
    throw new ApiError(
      422,
      "NO_TIMETABLE",
      "We couldn't find the timetable at the change station.",
      "changeStation",
    );
  }
  const gapHours = (Date.parse(departs) - Date.parse(arrives)) / 3_600_000;
  if (gapHours <= 0) {
    throw new ApiError(
      422,
      "CONNECTION_IMPOSSIBLE",
      "The second train leaves before the first one arrives. Check the dates.",
      "legs[1].travelDate",
    );
  }
  if (gapHours > MAX_CONNECTION_HOURS) {
    throw new ApiError(
      422,
      "CONNECTION_TOO_LONG",
      "The second train leaves more than a day after the first arrives. Check the dates.",
      "legs[1].travelDate",
    );
  }
  return { arrives, departs };
}

/** Reference data for the engine. Each part is optional: a failure leaves it empty, not the trip. */
export async function fetchReference(
  client: RailRadarClient,
  legs: readonly [ResolvedLeg, ResolvedLeg],
  changeStation: string,
  now: Date,
  retry?: RetryOptions,
): Promise<Reference> {
  const optional = async <T>(what: string, call: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await callWithRetry(call, retry);
    } catch (error) {
      if (!(error instanceof RailRadarError)) throw error;
      logger.warn("Reference data unavailable", { what, code: error.code });
      return fallback;
    }
  };
  const [leg1, leg2] = legs;
  const departs = departureAt(leg2.from) as string;

  const [profile1, profile2, coach1, coach2, alternatives] = await Promise.all([
    optional(
      "delay profile",
      async () => toDelayProfile(await client.getDelayProfile(leg1.trainNumber)),
      [],
    ),
    optional(
      "delay profile",
      async () => toDelayProfile(await client.getDelayProfile(leg2.trainNumber)),
      [],
    ),
    optional(
      "coach position",
      async () =>
        toCoachPosition(
          await client.getCoachPosition(leg1.trainNumber, changeStation),
          leg1.request.coach ?? null,
        ),
      null,
    ),
    optional(
      "coach position",
      async () =>
        toCoachPosition(
          await client.getCoachPosition(leg2.trainNumber, changeStation),
          leg2.request.coach ?? null,
        ),
      null,
    ),
    optional("alternatives", () => laterTrains(client, changeStation, leg2, departs), []),
  ]);

  return {
    fetchedAt: toIstIso(now),
    delayProfiles: { [leg1.runId]: profile1, [leg2.runId]: profile2 },
    coachPositions: { [leg1.runId]: coach1, [leg2.runId]: coach2 },
    alternatives,
    // RailRadar has no platform counts; the engine falls back to its station-size default.
    stationPlatformCount: null,
  };
}

/** Direct trains to the destination that leave after the planned second train, within a day. */
async function laterTrains(
  client: RailRadarClient,
  changeStation: string,
  leg2: ResolvedLeg,
  plannedDeparture: string,
): Promise<ScheduledTrain[]> {
  const planned = parseIso(plannedDeparture).getTime();
  const date = istDate(new Date(planned));
  const later = (trains: ScheduledTrain[]) =>
    trains.filter((train) => {
      const departs = Date.parse(train.scheduledDeparture);
      return (
        train.trainNumber !== leg2.trainNumber &&
        departs > planned &&
        departs <= planned + 86_400_000
      );
    });
  const fetchDay = async (day: string) =>
    toScheduledTrains(
      await client.getTrainsBetween(changeStation, leg2.request.toStation, day),
      day,
    );

  let trains = later(await fetchDay(date));
  if (trains.length < MIN_ALTERNATIVES)
    trains = later([...trains, ...(await fetchDay(addDays(date, 1)))]);

  const unique = new Map(trains.map((t) => [`${t.trainNumber}@${t.scheduledDeparture}`, t]));
  return [...unique.values()]
    .sort((a, b) => Date.parse(a.scheduledDeparture) - Date.parse(b.scheduledDeparture))
    .slice(0, MAX_ALTERNATIVES);
}
