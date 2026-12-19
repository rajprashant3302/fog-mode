/**
 * Re-evaluate every trip an event affects, and decide whether to tell the passenger.
 *
 * Trigger: EventBridge rule on the Fog Mode bus for TrainRunUpdated and TripTick
 * (infra/terraform/modules/engine). Owner: Prashant.
 *
 * For each event:
 *   1. Find the trips. TrainRunUpdated: TrainRunsReader.watcherTripIds(runId).
 *      TripTick: the one tripId.
 *   2. Load each trip (TripsStore.get) and the latest state of both its runs.
 *   3. Sample A1, D2 and T with a shared fog factor (src/model), N_SAMPLES times, using
 *      seededRandom(tripId, now) so replays repeat exactly. P_miss = share of samples with
 *      D2 - A1 - T < 0.
 *   4. nextState() with hysteresis, then shouldPush().
 *   5. rankAlternatives() on the same samples.
 *   6. TripsStore.writeVerdict(), conditional on the trip being unchanged since it was read. If
 *      another evaluation got there first, read it again and redo the work: nextState() gives the
 *      same answer for the same data, so a retried or duplicate event never pushes twice.
 *   7. If the state changed, emit ConnectionRiskChanged; if push, UserAlerts.publish().
 *
 * Clock: use detail.now, never the system time, so a replayed night behaves like the real one.
 * Errors: one trip failing doesn't stop the others; the event then fails, Lambda retries it twice
 * (re-evaluating is safe), and then it goes to the dead-letter queue and the DLQ alarm tells the
 * team. An alert that can't be sent after its verdict is saved is logged and counted
 * (AlertDeliveryFailed alarm), not retried: a retry would find nothing new to send.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { MetricUnit } from "@aws-lambda-powertools/metrics";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { SNSClient } from "@aws-sdk/client-sns";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  type AlertState,
  DETAIL_TYPE,
  type TrainRunUpdated,
  type Trip,
  type TripTick,
  type Verdict,
} from "@fogmode/contracts";
import middy from "@middy/core";
import type { EventBridgeEvent } from "aws-lambda";
import { renderMessage } from "../alerts/messages";
import { MAX_PUSHES_PER_TRIP, shouldPush } from "../alerts/policy";
import { FINAL_STATES, nextState } from "../alerts/states";
import {
  computeDecideBy,
  rankAlternativesDetailed,
  toContractAlternatives,
} from "../alternatives/ranking";
import { connectionRiskChanged } from "../events/details";
import { EventPublisher } from "../events/publisher";
import { minutesBetween, parseIso, toIstIso } from "../lib/clock";
import { getSettings } from "../lib/config";
import { logger, METRIC, metrics, tracer } from "../lib/observability";
import { findStop } from "../model/arrival";
import { simulateConnection } from "../model/simulate";
import { UserAlerts } from "../notify/sns";
import { TrainRunsReader } from "../storage/train-runs";
import { TripsStore } from "../storage/trips";

export type IngestEvent =
  | EventBridgeEvent<typeof DETAIL_TYPE.trainRunUpdated, TrainRunUpdated>
  | EventBridgeEvent<typeof DETAIL_TYPE.tripTick, TripTick>;

export interface EngineDeps {
  trips: Pick<TripsStore, "get" | "writeVerdict">;
  trainRuns: Pick<TrainRunsReader, "watcherTripIds" | "getState">;
  publisher: Pick<EventPublisher, "publish">;
  alerts: Pick<UserAlerts, "publish" | "subscribeEmail">;
}

let cachedDeps: EngineDeps | undefined;

function getDeps(): EngineDeps {
  if (cachedDeps) return cachedDeps;
  const settings = getSettings();
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  cachedDeps = {
    trips: new TripsStore(settings.tripsTableName, db),
    trainRuns: new TrainRunsReader(settings.trainRunsTableName, db),
    publisher: new EventPublisher(settings.eventBusName, new EventBridgeClient({})),
    alerts: new UserAlerts(settings.userAlertsTopicArn, new SNSClient({})),
  };
  return cachedDeps;
}

function formatSourceLine(leg1Update: TrainRunUpdated | null, now: Date): string {
  if (!leg1Update || leg1Update.source === "schedule" || !leg1Update.observedAt) {
    return "Estimate from timetable and history";
  }
  const ageMin = Math.max(0, Math.round(minutesBetween(parseIso(leg1Update.observedAt), now)));
  const ago = ageMin <= 1 ? "just now" : `${ageMin} min ago`;
  if (leg1Update.source === "live") return `Live, ${ago}`;
  if (leg1Update.source === "phone") return `Phone GPS, ${ago}`;
  return `Stale, last seen ${ago}`;
}

function buildReason(
  leg1Update: TrainRunUpdated | null,
  notes: readonly string[],
  rankingNote: string,
  state: AlertState,
): string {
  const parts: string[] = [];
  if (notes.length > 0) {
    parts.push(...notes);
  } else if (leg1Update?.delayMinutes !== null && leg1Update?.delayMinutes !== undefined) {
    if (leg1Update.delayMinutes > 0) {
      parts.push(`Train ${leg1Update.trainNumber} is ${leg1Update.delayMinutes} min late.`);
    } else {
      parts.push(`Train ${leg1Update.trainNumber} is running on time.`);
    }
  } else {
    parts.push("Tracking connection from scheduled timetable.");
  }
  if (state === "AT_RISK" || state === "LIKELY_MISSED") {
    parts.push(rankingNote);
  }
  return parts.join(" ");
}

function resolveFinalState(
  trip: Trip,
  leg1Update: TrainRunUpdated | null,
  leg2Update: TrainRunUpdated | null,
  transferP50: number,
): AlertState | null {
  if (trip.alertState && FINAL_STATES.has(trip.alertState)) return trip.alertState;
  const leg1Stop = leg1Update ? findStop(leg1Update.stops, trip.changeStation) : undefined;
  const leg2Stop = leg2Update ? findStop(leg2Update.stops, trip.changeStation) : undefined;
  if (!leg1Stop?.actualArrival || !leg2Stop?.actualDeparture) return null;
  const gapMin = minutesBetween(
    parseIso(leg1Stop.actualArrival),
    parseIso(leg2Stop.actualDeparture),
  );
  return gapMin >= transferP50 ? "MADE" : "MISSED";
}

/** Tries before giving up when other evaluations keep changing the trip first. */
export const MAX_WRITE_ATTEMPTS = 3;

/** Log and count a failure to reach the passenger; the alarm on the metric tells the team. */
function deliveryFailed(what: string, tripId: string, error: unknown): void {
  metrics.addMetric(METRIC.alertDeliveryFailed, MetricUnit.Count, 1);
  logger.error(`Could not send ${what}`, { tripId, error });
}

/**
 * Newly observed data in this round: a live or phone report produced at this moment. Either leg
 * counts, since the poller reports both legs of a trip in the same round.
 */
function isFreshReport(update: TrainRunUpdated | null, now: Date): boolean {
  return (
    update !== null &&
    (update.source === "live" || update.source === "phone") &&
    update.observedAt !== null &&
    parseIso(update.now).getTime() === now.getTime()
  );
}

type Outcome = "written" | "skipped" | "conflict";

/**
 * Evaluate one trip, reading it again if another evaluation changed it first.
 * runOverride: the TrainRunUpdated being handled, or undefined for a TripTick, which never
 * escalates on its own.
 */
async function evaluateTrip(
  tripId: string,
  now: Date,
  runOverride: TrainRunUpdated | undefined,
  deps: EngineDeps,
): Promise<boolean> {
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
    const outcome = await evaluateOnce(tripId, now, runOverride, deps);
    if (outcome !== "conflict") return outcome === "written";
    logger.info("Trip changed while it was evaluated; reading it again", { tripId, attempt });
  }
  logger.warn("Trip kept changing; leaving it to the next event", { tripId });
  return false;
}

async function evaluateOnce(
  tripId: string,
  now: Date,
  runOverride: TrainRunUpdated | undefined,
  deps: EngineDeps,
): Promise<Outcome> {
  const trip = await deps.trips.get(tripId);
  if (!trip) return "skipped";

  const nowIso = toIstIso(now);

  // A late retry of an older event never replaces a newer verdict.
  if (trip.verdict && parseIso(trip.verdict.updatedAt).getTime() > now.getTime()) {
    return "skipped";
  }

  // First evaluation: subscribe the passenger's email. Safe to repeat, and never blocks the
  // verdict: the page still works without email alerts.
  if (trip.alertState === null && trip.contact.email) {
    try {
      await deps.alerts.subscribeEmail(trip.contact.email);
    } catch (error) {
      deliveryFailed("the email subscription", trip.tripId, error);
    }
  }

  const expected = {
    expectedPushCount: trip.pushCount,
    expectedAlertState: trip.alertState,
    expectedUpdatedAt: trip.verdict?.updatedAt ?? null,
  };

  const [leg1, leg2] = trip.legs;
  const leg1Update =
    runOverride?.runId === leg1.runId
      ? runOverride
      : ((await deps.trainRuns.getState(leg1.runId))?.lastUpdate ?? null);
  const leg2Update =
    runOverride?.runId === leg2.runId
      ? runOverride
      : ((await deps.trainRuns.getState(leg2.runId))?.lastUpdate ?? null);

  const freshReport =
    runOverride !== undefined && (isFreshReport(leg1Update, now) || isFreshReport(leg2Update, now));

  const sim = simulateConnection({ trip, leg1Update, leg2Update, now });
  const sourceLine = formatSourceLine(leg1Update, now);

  if (sim.kind === "insufficient_data") {
    const verdict: Verdict = {
      updatedAt: nowIso,
      missProbability: trip.verdict?.missProbability ?? 0,
      arrivalRange: trip.verdict?.arrivalRange ?? { p10: nowIso, p50: nowIso, p90: nowIso },
      transferMinutes: trip.verdict?.transferMinutes ?? { p10: 12, p50: 12, p90: 12 },
      sourceLine,
      reason: sim.reason,
      decideBy: trip.verdict?.decideBy ?? null,
      alternatives: trip.verdict?.alternatives ?? [],
    };
    const nextAlertState: AlertState = trip.alertState ?? "ON_TRACK";
    const wrote = await deps.trips.writeVerdict(trip.tripId, {
      verdict,
      alertState: nextAlertState,
      pushCount: trip.pushCount,
      ...expected,
    });
    return wrote ? "written" : "conflict";
  }

  const ranking = rankAlternativesDetailed(trip.reference.alternatives, sim.readyAtSamples);
  const contractAlts = toContractAlternatives(ranking.options);

  const finalState = resolveFinalState(trip, leg1Update, leg2Update, sim.transferMinutes.p50);
  const previousState = trip.alertState;
  const currentBase: AlertState = previousState ?? "ON_TRACK";

  let nextAlertState: AlertState;
  if (finalState) {
    nextAlertState = finalState;
  } else if (sim.overrideState) {
    nextAlertState = sim.overrideState;
  } else {
    nextAlertState = nextState(currentBase, sim.missProbability, { freshReport });
  }

  const leg2Stop = leg2Update ? findStop(leg2Update.stops, trip.changeStation) : undefined;
  const leg2DepartureIso = leg2Stop?.scheduledDeparture ?? leg2Stop?.scheduledArrival ?? null;
  const decideByIso = computeDecideBy({
    leg2ScheduledDepartureIso: leg2DepartureIso,
    bestAlternativeDepartureIso: contractAlts[0]?.departure ?? null,
    isFinal: FINAL_STATES.has(nextAlertState),
  });
  const decideByDate = decideByIso ? parseIso(decideByIso) : null;

  const previousRecommendedTrain = trip.verdict?.alternatives[0]?.trainNumber ?? null;
  const recommendedTrain = contractAlts[0]?.trainNumber ?? null;
  const stateChanged = previousState !== nextAlertState;
  const recommendedChanged =
    previousState !== null &&
    !FINAL_STATES.has(nextAlertState) &&
    previousRecommendedTrain !== recommendedTrain;

  const policyPush = shouldPush({
    previous: previousState,
    current: nextAlertState,
    previousRecommendedTrain,
    recommendedTrain,
    pushCount: trip.pushCount,
    now,
    decideBy: decideByDate,
  });

  const immediateExceptionPush =
    sim.immediateAlert && stateChanged && trip.pushCount < MAX_PUSHES_PER_TRIP;

  const push = policyPush || immediateExceptionPush;
  const reason = buildReason(leg1Update, sim.notes, ranking.summaryNote, nextAlertState);

  const verdict: Verdict = {
    updatedAt: nowIso,
    missProbability: Math.round(sim.missProbability * 10_000) / 10_000,
    arrivalRange: sim.arrivalRange,
    transferMinutes: sim.transferMinutes,
    sourceLine,
    reason,
    decideBy: decideByIso,
    alternatives: contractAlts,
  };

  const nextPushCount = trip.pushCount + (push ? 1 : 0);
  const wrote = await deps.trips.writeVerdict(trip.tripId, {
    verdict,
    alertState: nextAlertState,
    pushCount: nextPushCount,
    ...expected,
  });
  if (!wrote) return "conflict";

  if (stateChanged || recommendedChanged) {
    const detail = connectionRiskChanged({
      tripId: trip.tripId,
      now,
      previousState,
      state: nextAlertState,
      previousRecommendedTrain,
      recommendedTrain,
      missProbability: verdict.missProbability,
      reason: verdict.reason,
      decideBy: decideByDate,
      alternatives: contractAlts,
      push,
    });
    // The verdict is saved, so these go out at most once. Each channel is tried on its own.
    try {
      await deps.publisher.publish(DETAIL_TYPE.connectionRiskChanged, [detail]);
    } catch (error) {
      deliveryFailed("the ConnectionRiskChanged event", trip.tripId, error);
    }

    if (push) {
      const msg = renderMessage(detail);
      if (trip.contact.email) {
        await deps.alerts
          .publish({
            tripId: trip.tripId,
            channel: "email",
            subject: msg.subject,
            text: msg.text,
            email: trip.contact.email,
          })
          .catch((error: unknown) => deliveryFailed("the email alert", trip.tripId, error));
      }
      if (trip.contact.telegramChatId) {
        await deps.alerts
          .publish({
            tripId: trip.tripId,
            channel: "telegram",
            subject: msg.subject,
            text: msg.text,
            telegramChatId: trip.contact.telegramChatId,
          })
          .catch((error: unknown) => deliveryFailed("the Telegram alert", trip.tripId, error));
      }
    }
  }

  return "written";
}

export async function processIngestEvent(
  event: IngestEvent,
  deps: EngineDeps = getDeps(),
): Promise<{ evaluated: number }> {
  switch (event["detail-type"]) {
    case DETAIL_TYPE.trainRunUpdated: {
      const detail = event.detail;
      logger.appendKeys({ runId: detail.runId, source: detail.source });
      const now = parseIso(detail.now);
      const tripIds = await deps.trainRuns.watcherTripIds(detail.runId);
      let evaluated = 0;
      const failed: string[] = [];
      // One broken trip must not keep the others on this train from their verdicts.
      for (const tripId of tripIds) {
        try {
          if (await evaluateTrip(tripId, now, detail, deps)) evaluated += 1;
        } catch (error) {
          failed.push(tripId);
          logger.error("Trip evaluation failed", { tripId, error });
        }
      }
      if (failed.length > 0) {
        // Fail the event so Lambda retries it; trips already evaluated are evaluated again safely.
        throw new Error(`${failed.length} of ${tripIds.length} trips failed: ${failed.join(", ")}`);
      }
      return { evaluated };
    }
    case DETAIL_TYPE.tripTick: {
      const detail = event.detail;
      logger.appendKeys({ tripId: detail.tripId });
      const now = parseIso(detail.now);
      const didEvaluate = await evaluateTrip(detail.tripId, now, undefined, deps);
      return { evaluated: didEvaluate ? 1 : 0 };
    }
    default:
      logger.warn("Ignoring unexpected event", {
        detailType: (event as EventBridgeEvent<string, unknown>)["detail-type"],
      });
      return { evaluated: 0 };
  }
}

export const handler = middy((event: IngestEvent) => processIngestEvent(event))
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger, { resetKeys: true }))
  .use(logMetrics(metrics));
