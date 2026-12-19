/**
 * What the trips API does: create, read and delete trips, and take phone location fixes.
 *
 * Creating a trip checks both legs with RailRadar, starts watching both runs, saves the trip and
 * sends the engine a first TrainRunUpdated for each run, so a verdict appears within seconds.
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
  newRunState,
  type PhoneFix,
  pollFields,
  toTrainRunUpdated,
} from "../runs/state";
import type { RecordingsStore } from "../storage/recordings";
import type { RouteStore } from "../storage/routes";
import type { TrainRunsRepository } from "../storage/train-runs";
import type { TripsRepository } from "../storage/trips";
import { ApiError, upstreamUnavailable } from "./errors";
import {
  arrivalAt,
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

  async create(request: CreateTripRequest): Promise<Trip> {
    const now = this.clock();
    const client = await this.deps.railRadar();
    const legs = await Promise.all([
      resolveLeg(client, request.legs[0], 0, this.deps.retry),
      resolveLeg(client, request.legs[1], 1, this.deps.retry),
    ]);
    const { arrives, departs } = checkConnection(legs[0], legs[1]);
    const reference = await fetchReference(
      client,
      legs,
      request.changeStation,
      now,
      this.deps.retry,
    );

    const finalArrival = arrivalAt(legs[1].to) ?? departs;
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
      legs: [legOf(legs[0]), legOf(legs[1])],
      changeStation: request.changeStation,
      reference,
      verdict: null,
      alertState: null,
      pushCount: 0,
    };

    // Watch the runs before saving the trip: a watch without a trip is harmless, a trip
    // without watches would never get a verdict.
    const events = [
      await this.watchRun(legs[0], arrives, trip.tripId, expiresAt, now),
      await this.watchRun(legs[1], departs, trip.tripId, expiresAt, now),
    ];
    await this.deps.trips.create(trip);
    await this.deps.publisher.publish(DETAIL_TYPE.trainRunUpdated, events);
    logger.info("Trip created", { tripId: trip.tripId, runIds: legs.map((leg) => leg.runId) });
    return trip;
  }

  async get(tripId: string): Promise<Trip> {
    const trip = await this.deps.trips.get(tripId);
    if (!trip) throw tripNotFound();
    return trip;
  }

  async delete(tripId: string): Promise<void> {
    const trip = await this.get(tripId);
    await this.deps.trips.delete(tripId);
    for (const { runId } of trip.legs) {
      await this.deps.runs.removeWatch(runId, tripId);
      if ((await this.deps.runs.watcherTripIds(runId)).length > 0) continue;
      // Nobody watches the run any more: stop polling it.
      await this.deps.runs.updateState(runId, {}, ["pollStatus", "nextPollAt"]).catch((error) => {
        if (!(error instanceof ConditionalCheckFailedException)) throw error;
      });
    }
  }

  async shareLocation(tripId: string, fix: LocationFix): Promise<LocationAccepted> {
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

    const trip = await this.get(tripId);
    const leg = trip.legs[0];
    const state = await this.deps.runs.getState(leg.runId);
    if (!state)
      throw new ApiError(409, "RUN_NOT_WATCHED", "This trip's first train isn't being watched");

    const route = await this.loadRoute(leg.trainNumber);
    const snapped = snapToRoute(fix.latitude, fix.longitude, route);
    if (snapped.offsetKm > MAX_OFFSET_KM) {
      throw new ApiError(422, "NOT_ON_ROUTE", "You don't seem to be on the first train's route");
    }

    const point = snapped.lastStationIndex === null ? undefined : route[snapped.lastStationIndex];
    const sequence =
      point?.sequence ?? state.stops.find((stop) => stop.code === point?.stationCode)?.sequence;
    const phoneFix: PhoneFix = {
      observedAt: toIstIso(fixedAt),
      lastStation: point?.stationCode && sequence ? { code: point.stationCode, sequence } : null,
      delayMinutes:
        estimateDelayMinutes(route, snapped, state.stops, fixedAt) ?? state.delayMinutes,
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

  /** Seed or refresh the run's state from the response we just fetched, and add a watch. */
  private async watchRun(
    leg: ResolvedLeg,
    focusAt: string,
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
      focusAt: earliest(existing?.focusAt, focusAt),
      expiresAt: Math.max(existing?.expiresAt ?? 0, expiresAt),
    };
    const event = toTrainRunUpdated(state, now);
    const plan = planNextPoll({
      now,
      focusAt: state.focusAt,
      delayMinutes: state.delayMinutes,
      runStatus: state.runStatus,
    });
    const polling = plan.stop ? {} : { pollStatus: "ACTIVE" as const, nextPollAt: plan.nextPollAt };

    if (existing) {
      await this.deps.runs.updateState(leg.runId, {
        ...pollFields(state),
        focusAt: state.focusAt,
        expiresAt: state.expiresAt,
        lastUpdate: event,
        ...polling,
      });
    } else {
      await this.deps.runs.putState({ ...state, lastUpdate: event, ...polling });
    }
    await this.deps.runs.addWatch(leg.runId, tripId, expiresAt);
    return event;
  }

  /** Leg 1's route shape: from the S3 cache, or fetched once from RailRadar. */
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

function earliest(a: string | null | undefined, b: string): string {
  return a && Date.parse(a) < Date.parse(b) ? a : b;
}
