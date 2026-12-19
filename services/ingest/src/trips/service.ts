/**
 * What the trips API does: create, read and delete trips, and take phone location fixes.
 *
 * Creating a trip checks every leg and every change of trains with RailRadar, starts watching
 * every run, saves the trip and sends the engine a first TrainRunUpdated for each run, so a
 * verdict appears within seconds. It also hands out the trip's owner key, once: deleting the
 * trip or sending a location for it needs that key (owner-key.ts).
 */

import { randomUUID } from "node:crypto";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import {
  type CreateTripRequest,
  DETAIL_TYPE,
  type LocationAccepted,
  type LocationFix,
  SCHEMA_VERSION,
  type TrainRunUpdated,
  type Trip,
} from "@fogmode/contracts";
import { STALE_AFTER_MS } from "../events/freshness";
import type { EventPublisher } from "../events/publisher";
import { parseIso, toIstIso } from "../lib/clock";
import { logger } from "../lib/observability";
import { estimateDelayMinutes } from "../location/estimate";
import { MAX_ACCURACY_METERS, MAX_OFFSET_KM, type RoutePoint, snapToRoute } from "../location/snap";
import type { RailRadarClient } from "../railradar/client";
import { RailRadarError } from "../railradar/errors";
import { toRoutePoints } from "../railradar/mappers";
import { callWithRetry, type RetryOptions } from "../resilience/retry";
import { planNextPoll } from "../runs/schedule";
import {
  applyPoll,
  mergeFocusTimes,
  newRunState,
  type PhoneFix,
  pollFields,
  type RunState,
  toTrainRunUpdated,
} from "../runs/state";
import type { RecordingsStore } from "../storage/recordings";
import type { RouteStore } from "../storage/routes";
import type { TrainRunsRepository } from "../storage/train-runs";
import type { TripsRepository } from "../storage/trips";
import { ApiError, upstreamUnavailable } from "./errors";
import { hashOwnerKey, isOwnerKey, newOwnerKey, notTripOwner } from "./owner-key";
import {
  arrivalAt,
  changesOf,
  checkConnection,
  fetchReference,
  type ResolvedLeg,
  resolveLeg,
} from "./planner";

const MAX_FIX_AHEAD_MS = 2 * 60_000;
const DAY_SECONDS = 86_400;

export interface TripsDeps {
  trips: TripsRepository;
  runs: TrainRunsRepository;
  recordings: RecordingsStore;
  routes: RouteStore;
  publisher: EventPublisher;
  railRadar: () => Promise<RailRadarClient>;
  clock?: () => Date;
  newTripId?: () => string;
  retry?: RetryOptions;
}

const tripNotFound = () => new ApiError(404, "TRIP_NOT_FOUND", "No such trip");

export class TripsService {
  private readonly clock: () => Date;
  private readonly newTripId: () => string;

  constructor(private readonly deps: TripsDeps) {
    this.clock = deps.clock ?? (() => new Date());
    this.newTripId = deps.newTripId ?? randomUUID;
  }

  /** A new trip, and its owner key: the only time the key is ever sent. */
  async create(request: CreateTripRequest): Promise<{ trip: Trip; ownerKey: string }> {
    const now = this.clock();
    const client = await this.deps.railRadar();
    const legs = await Promise.all(
      request.legs.map((leg, index) => resolveLeg(client, leg, index, this.deps.retry)),
    );
    const changes = changesOf(legs).map((change) => ({
      ...change,
      ...checkConnection(change.arriving, change.departing, change.index),
    }));
    const [first, ...later] = changes;
    const last = changes.at(-1);
    if (!first || !last) {
      throw new ApiError(400, "VALIDATION_ERROR", "Enter two to four trains", "legs");
    }
    const reference = await fetchReference(client, legs, now, this.deps.retry);

    const finalArrival = arrivalAt(last.departing.to) ?? last.departs;
    const expiresAt = Math.floor(Date.parse(finalArrival) / 1000) + DAY_SECONDS;
    const trip: Trip = {
      schemaVersion: SCHEMA_VERSION,
      tripId: this.newTripId(),
      createdAt: toIstIso(now),
      expiresAt,
      contact: {
        email: request.contact.email ?? null,
        telegramChatId: request.contact.telegramChatId ?? null,
        language: request.contact.language ?? "en",
        phone: request.contact.phone ?? null,
        callConsent: request.contact.callConsent ?? false,
      },
      personFactor: request.personFactor,
      legs: [
        legOf(first.arriving),
        legOf(first.departing),
        ...later.map((change) => legOf(change.departing)),
      ],
      reference,
      verdict: null,
      alertState: null,
      pushCount: 0,
    };

    // A change makes both its trains matter: the arriving one as it gets in, the onward one as
    // it leaves. A train in the middle of the journey matters at both ends. A run that serves
    // two legs is watched once, with every time it matters.
    const watches = new Map<string, { leg: ResolvedLeg; focusTimes: string[] }>();
    const focusOn = (leg: ResolvedLeg, focus: string) => {
      const watch = watches.get(leg.runId) ?? { leg, focusTimes: [] };
      watch.focusTimes.push(focus);
      watches.set(leg.runId, watch);
    };
    for (const change of changes) {
      focusOn(change.arriving, change.arrives);
      focusOn(change.departing, change.departs);
    }

    // Watch the runs before saving the trip: a watch without a trip is harmless, a trip
    // without watches would never get a verdict.
    const events = await Promise.all(
      [...watches.values()].map(({ leg, focusTimes }) =>
        this.watchRun(leg, focusTimes, trip.tripId, expiresAt, now),
      ),
    );
    const ownerKey = newOwnerKey();
    await this.deps.trips.create(trip, hashOwnerKey(ownerKey));
    // The trip is saved and watched, so the next poll of its runs gives it a verdict anyway.
    // Failing here would lose the owner key, and a retry would make a second trip that alerts.
    try {
      await this.deps.publisher.publish(DETAIL_TYPE.trainRunUpdated, events);
    } catch (error) {
      logger.error("First verdict delayed: could not publish the new trip's runs", {
        tripId: trip.tripId,
        error,
      });
    }
    logger.info("Trip created", { tripId: trip.tripId, runIds: legs.map((leg) => leg.runId) });
    return { trip, ownerKey };
  }

  async get(tripId: string): Promise<Trip> {
    const trip = await this.deps.trips.get(tripId);
    if (!trip) throw tripNotFound();
    return trip;
  }

  /** The trip, if `ownerKey` is its owner key. A missing trip is 404 whatever the key. */
  private async owned(tripId: string, ownerKey: string): Promise<Trip> {
    const owned = await this.deps.trips.getOwned(tripId);
    if (!owned) throw tripNotFound();
    if (!isOwnerKey(ownerKey, owned.ownerKeyHash)) throw notTripOwner();
    return owned.trip;
  }

  async delete(tripId: string, ownerKey: string): Promise<void> {
    const trip = await this.owned(tripId, ownerKey);
    await this.deps.trips.delete(tripId);
    for (const { runId } of trip.legs) {
      await this.deps.runs.removeWatch(runId, tripId);
      // Read before the watchers: a trip that starts watching after this read bumps the version,
      // and one that started before it is in the watchers. Either way the stop is skipped.
      const seen = (await this.deps.runs.getState(runId))?.watchVersion;
      if ((await this.deps.runs.watcherTripIds(runId)).length > 0) continue;
      // Nobody watches the run any more: stop polling it.
      await this.deps.runs.stopPolling(runId, seen).catch((error) => {
        if (!(error instanceof ConditionalCheckFailedException)) throw error;
      });
    }
  }

  async shareLocation(
    tripId: string,
    ownerKey: string,
    fix: LocationFix,
  ): Promise<LocationAccepted> {
    const trip = await this.owned(tripId, ownerKey);
    const now = this.clock();
    const fixedAt = parseIso(fix.observedAt);
    if (fixedAt.getTime() > now.getTime() + MAX_FIX_AHEAD_MS) {
      throw new ApiError(
        422,
        "FIX_IN_FUTURE",
        "The location's time is in the future",
        "observedAt",
      );
    }
    if (now.getTime() - fixedAt.getTime() > STALE_AFTER_MS) {
      throw new ApiError(422, "FIX_TOO_OLD", "That location is too old to help", "observedAt");
    }
    if (fix.accuracyMeters > MAX_ACCURACY_METERS) {
      throw new ApiError(
        422,
        "FIX_TOO_INACCURATE",
        "Your location isn't accurate enough yet",
        "accuracyMeters",
      );
    }

    const { leg, state, route, snapped } = await this.locate(trip, fix, fixedAt);
    const point = snapped.lastStationIndex === null ? undefined : route[snapped.lastStationIndex];
    const sequence =
      point?.sequence ?? state.stops.find((stop) => stop.code === point?.stationCode)?.sequence;
    const delayMinutes =
      estimateDelayMinutes(route, snapped, state.stops, fixedAt) ?? state.delayMinutes;
    // The run is shared by everyone on the train, so a fix may only say what is physically possible.
    if (!isReachableDelay(state, delayMinutes, fixedAt)) {
      throw new ApiError(
        422,
        "FIX_IMPLAUSIBLE",
        "That position doesn't match where your train can be right now",
      );
    }
    const phoneFix: PhoneFix = {
      observedAt: toIstIso(fixedAt),
      lastStation: point?.stationCode && sequence ? { code: point.stationCode, sequence } : null,
      delayMinutes,
      distanceAlongKm: snapped.distanceAlongKm,
    };
    const event = toTrainRunUpdated({ ...state, phoneFix }, now);
    await this.deps.runs.updateState(leg.runId, { phoneFix, lastUpdate: event });
    await this.deps.publisher.publish(DETAIL_TYPE.trainRunUpdated, [event]);
    return {
      source: event.source,
      lastStation: event.lastStation,
      delayMinutes: event.delayMinutes,
    };
  }

  /**
   * The train a fix is from: the current one, or the next once that train is due to have left the
   * change station. The engine marks a change MADE only after RailRadar reports the departure, so
   * during an outage the passenger may already be on the next train.
   */
  private async locate(trip: Trip, fix: LocationFix, fixedAt: Date) {
    const index = currentLegIndex(trip);
    const current = trip.legs[index] ?? trip.legs[0];
    const next = trip.legs[index + 1];
    if (next) {
      const state = await this.deps.runs.getState(next.runId);
      if (state && hasLikelyLeft(state, next.fromStation, fixedAt)) {
        const route = await this.loadRoute(next.trainNumber);
        const snapped = snapToRoute(fix.latitude, fix.longitude, route);
        if (snapped.offsetKm <= MAX_OFFSET_KM) return { leg: next, state, route, snapped };
      }
    }

    const state = current ? await this.deps.runs.getState(current.runId) : undefined;
    if (!current || !state) {
      throw new ApiError(409, "RUN_NOT_WATCHED", "This trip's current train isn't being watched");
    }
    const route = await this.loadRoute(current.trainNumber);
    const snapped = snapToRoute(fix.latitude, fix.longitude, route);
    if (snapped.offsetKm > MAX_OFFSET_KM) {
      throw new ApiError(422, "NOT_ON_ROUTE", "You don't seem to be on your current train's route");
    }
    return { leg: current, state, route, snapped };
  }

  /** Seed or refresh the run's state from the response we just fetched, and add a watch. */
  private async watchRun(
    leg: ResolvedLeg,
    focusTimes: readonly string[],
    tripId: string,
    expiresAt: number,
    now: Date,
  ): Promise<TrainRunUpdated> {
    try {
      await this.deps.recordings.put(leg.trainNumber, leg.startDate, leg.fetchedAt, leg.body);
    } catch (error) {
      logger.warn("Could not record a RailRadar response", { runId: leg.runId, error });
    }

    const existing = await this.deps.runs.getState(leg.runId);
    const base = existing ?? newRunState(leg.trainNumber, leg.startDate, expiresAt);
    const polled = applyPoll(base, { kind: "ok", snapshot: leg.snapshot }, now);
    const state = {
      ...polled,
      focusTimes: mergeFocusTimes(existing?.focusTimes ?? [], focusTimes),
      expiresAt: Math.max(existing?.expiresAt ?? 0, expiresAt),
    };
    const event = toTrainRunUpdated(state, now);
    const plan = planNextPoll({
      now,
      focusTimes: state.focusTimes,
      delayMinutes: state.delayMinutes,
      runStatus: state.runStatus,
    });
    const polling = plan.stop ? {} : { pollStatus: "ACTIVE" as const, nextPollAt: plan.nextPollAt };

    // The watch goes in before the run is marked ACTIVE, so a trip deleted meanwhile sees it.
    await this.deps.runs.addWatch(leg.runId, tripId, expiresAt);
    const created =
      !existing && (await this.deps.runs.createState({ ...state, lastUpdate: event, ...polling }));
    if (!created) {
      // Atomic: a trip created at the same moment on the same run keeps its focus times too.
      await this.deps.runs.watch(
        leg.runId,
        {
          ...pollFields(state),
          expiresAt: state.expiresAt,
          lastUpdate: event,
          ...polling,
        },
        focusTimes,
      );
    }
    return event;
  }

  /** A train's route shape: from the S3 cache, or fetched once from RailRadar. */
  private async loadRoute(trainNumber: string): Promise<RoutePoint[]> {
    const cached = await this.deps.routes.get(trainNumber);
    if (cached && cached.length >= 2) return cached;
    let route: RoutePoint[];
    try {
      const client = await this.deps.railRadar();
      route = toRoutePoints(
        await callWithRetry(() => client.getRoute(trainNumber), this.deps.retry),
      );
    } catch (error) {
      if (error instanceof RailRadarError) throw upstreamUnavailable();
      throw error;
    }
    if (route.length < 2) throw upstreamUnavailable();
    await this.deps.routes.put(trainNumber, route);
    return route;
  }
}

function legOf(leg: ResolvedLeg): Trip["legs"][number] {
  return {
    trainNumber: leg.trainNumber,
    startDate: leg.startDate,
    runId: leg.runId,
    fromStation: leg.request.fromStation,
    toStation: leg.request.toStation,
    coach: leg.request.coach ?? null,
  };
}

/**
 * The train the passenger is on now: the one arriving at the first change not yet made, or the
 * last train once every change is made. Before the engine's first verdict, the first train.
 */
export function currentLeg(trip: Pick<Trip, "legs" | "verdict">): Trip["legs"][number] {
  return trip.legs[currentLegIndex(trip)] ?? trip.legs[0];
}

function currentLegIndex(trip: Pick<Trip, "legs" | "verdict">): number {
  const connections = trip.verdict?.connections ?? [];
  let index = 0;
  while (index < trip.legs.length - 1 && connections[index]?.state === "MADE") index += 1;
  return index;
}

/** Whether the train left `stationCode` by `at`, going by its timetable and latest delay. */
function hasLikelyLeft(state: RunState, stationCode: string, at: Date): boolean {
  const stop = state.stops.find((candidate) => candidate.code === stationCode);
  const departure = stop?.actualDeparture ?? stop?.scheduledDeparture;
  if (!departure) return false;
  const delayMs = stop?.actualDeparture ? 0 : (state.delayMinutes ?? 0) * 60_000;
  return Date.parse(departure) + delayMs <= at.getTime();
}

/** Slack for GPS error and timetable rounding. */
const DELAY_SLACK_MINUTES = 10;
/** Recovery time in Indian timetables rarely lets a train win back more than this share. */
const MAX_RECOVERY_RATE = 0.5;

/**
 * Since RailRadar last saw the train, its delay can have grown by at most the time that passed
 * (it stood still) and shrunk by only part of it. With no RailRadar data there is nothing to check.
 */
export function isReachableDelay(
  state: Pick<RunState, "observedAt" | "delayMinutes">,
  delayMinutes: number | null,
  at: Date,
): boolean {
  if (delayMinutes === null || state.observedAt === null || state.delayMinutes === null) {
    return true;
  }
  const elapsed = Math.max(0, (at.getTime() - Date.parse(state.observedAt)) / 60_000);
  const highest = state.delayMinutes + elapsed + DELAY_SLACK_MINUTES;
  const lowest = state.delayMinutes - MAX_RECOVERY_RATE * elapsed - DELAY_SLACK_MINUTES;
  return delayMinutes >= lowest && delayMinutes <= highest;
}
