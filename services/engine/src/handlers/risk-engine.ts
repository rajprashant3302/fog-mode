/**
 * Re-evaluate every trip an event affects, and decide whether to tell the passenger.
 *
 * Trigger: EventBridge rule on the Fog Mode bus for TrainRunUpdated and TripTick
 * (infra/terraform/modules/engine). Owner: Prashant.
 *
 * For each event:
 *   1. Find the trips. TrainRunUpdated: TrainRunsReader.watcherTripIds(runId).
 *      TripTick: the one tripId.
 *   2. Load each trip (TripsStore.get) and the latest state of every run in its journey.
 *   3. evaluateJourney() (src/journey): for each open change of trains, sample A, D and T with
 *      one fog factor per sample shared by the whole journey, N_SAMPLES times, using
 *      seededRandom(tripId, now) so replays repeat exactly; P_miss_i = share of samples with
 *      D_i - A_i - T_i < 0; nextState() with hysteresis per connection; rank backup trains.
 *      The trip's state is the worst open connection (the focus).
 *   4. shouldPush() on the trip's state, its focus and the focus's recommended train.
 *   5. TripsStore.writeVerdict(), conditional on the trip being unchanged since it was read. If
 *      another evaluation got there first, read it again and redo the work: nextState() gives the
 *      same answer for the same data, so a retried or duplicate event never pushes twice.
 *   6. If the state, focus or recommended train changed, emit ConnectionRiskChanged; if push,
 *      UserAlerts.publish(). A decided trip (MADE or MISSED) is never evaluated again.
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
import { getParameter } from "@aws-lambda-powertools/parameters/ssm";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { SNSClient } from "@aws-sdk/client-sns";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  DETAIL_TYPE,
  SCHEMA_VERSION,
  type TrainRunUpdated,
  type TripTick,
} from "@fogmode/contracts";
import middy from "@middy/core";
import type { EventBridgeEvent } from "aws-lambda";
import { MAX_PUSHES_PER_TRIP, shouldPush } from "../alerts/policy";
import { FINAL_STATES } from "../alerts/states";
import { connectionRiskChanged } from "../events/details";
import { EventPublisher } from "../events/publisher";
import { evaluateJourney, previousConnections } from "../journey/evaluate";
import { parseIso } from "../lib/clock";
import { getSettings } from "../lib/config";
import { logger, METRIC, metrics, tracer } from "../lib/observability";
import { fanOutAlerts } from "../notify/fanout";
import { UserAlerts } from "../notify/sns";
import { type CallProvider, createDefaultCallProvider } from "../notify/voice";
import { TrainRunsReader } from "../storage/train-runs";
import { TripsStore } from "../storage/trips";
import { VoiceCallsStore } from "../storage/voice-calls";

export type IngestEvent =
  | EventBridgeEvent<typeof DETAIL_TYPE.trainRunUpdated, TrainRunUpdated>
  | EventBridgeEvent<typeof DETAIL_TYPE.tripTick, TripTick>;

export interface EngineDeps {
  trips: Pick<TripsStore, "get" | "writeVerdict">;
  trainRuns: Pick<TrainRunsReader, "watcherTripIds" | "getState">;
  publisher: Pick<EventPublisher, "publish">;
  alerts: Pick<UserAlerts, "publish" | "subscribeEmail">;
  callProvider?: CallProvider;
  voiceCalls?: Pick<VoiceCallsStore, "listCallsForTrip">;
  stage?: string;
  voiceAllowedNumbers?: readonly string[];
}

let cachedDeps: EngineDeps | undefined;

function getDeps(): EngineDeps {
  if (cachedDeps) return cachedDeps;
  const settings = getSettings();
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const voiceCalls = settings.voiceCallsTableName
    ? new VoiceCallsStore(settings.voiceCallsTableName, db)
    : undefined;
  cachedDeps = {
    trips: new TripsStore(settings.tripsTableName, db),
    trainRuns: new TrainRunsReader(settings.trainRunsTableName, db),
    publisher: new EventPublisher(settings.eventBusName, new EventBridgeClient({})),
    alerts: new UserAlerts(settings.userAlertsTopicArn, new SNSClient({})),
    voiceCalls,
    callProvider: createDefaultCallProvider({
      voiceProvider: settings.voiceProvider,
      originationIdentity: settings.voiceOriginationIdentity,
      configurationSetName: settings.voiceConfigurationSetName,
      maxPricePerMinute: settings.voiceMaxPricePerMinute,
      voiceIds: {
        ...(settings.voiceIdEn ? { en: settings.voiceIdEn } : {}),
        ...(settings.voiceIdHi ? { hi: settings.voiceIdHi } : {}),
      },
      twilio: {
        accountSid: settings.twilioAccountSid,
        authToken: settings.twilioAuthToken,
        getAuthToken: settings.twilioAuthTokenParameter
          ? () =>
              getParameter(settings.twilioAuthTokenParameter as string, {
                decrypt: true,
                maxAge: 300,
              })
          : undefined,
        fromNumber: settings.twilioFromNumber,
        twimlUrl: settings.twilioTwimlUrl,
      },
      store: voiceCalls,
    }),
    stage: settings.stage,
    voiceAllowedNumbers: settings.voiceAllowedNumbers,
  };
  return cachedDeps;
}

/** Tries before giving up when other evaluations keep changing the trip first. */
export const MAX_WRITE_ATTEMPTS = 3;

/** Log and count a failure to reach the passenger; the alarm on the metric tells the team. */
function deliveryFailed(what: string, tripId: string, error: unknown): void {
  metrics.addMetric(METRIC.alertDeliveryFailed, MetricUnit.Count, 1);
  logger.error(`Could not send ${what}`, { tripId, error });
}

/**
 * Newly observed data in this round: a live or phone report produced at this moment. Any leg
 * counts, since the poller reports every leg of a trip in the same round.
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
  // A trip saved under an older contract has another shape: leave it, it expires in a day.
  if (trip.schemaVersion !== SCHEMA_VERSION) {
    logger.warn("Skipping a trip from an older contract", {
      tripId,
      schemaVersion: trip.schemaVersion,
    });
    return "skipped";
  }
  // Decided: every connection made, or one missed. Nothing left to tell the passenger.
  if (trip.alertState && FINAL_STATES.has(trip.alertState)) return "skipped";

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

  // The latest state of every run in the journey; the event's own run comes from the event.
  const runIds = [...new Set(trip.legs.map((leg) => leg.runId))];
  const updates = new Map<string, TrainRunUpdated | null>(
    await Promise.all(
      runIds.map(
        async (runId) =>
          [
            runId,
            runOverride?.runId === runId
              ? runOverride
              : ((await deps.trainRuns.getState(runId))?.lastUpdate ?? null),
          ] as const,
      ),
    ),
  );
  const freshRunIds = new Set(
    runOverride === undefined
      ? []
      : runIds.filter((runId) => isFreshReport(updates.get(runId) ?? null, now)),
  );

  const evaluation = evaluateJourney({ trip, updates, now, freshRunIds });
  const { verdict, alertState: nextAlertState, focus, outcomes } = evaluation;
  const focusOutcome = outcomes[focus];
  if (!focusOutcome) throw new Error(`Trip ${trip.tripId} has no connection ${focus}`);
  const focusVerdict = focusOutcome.verdict;

  const previousState = trip.alertState;
  const previous = previousConnections(
    trip,
    outcomes.map((outcome) => outcome.connection),
  );
  const previousFocus = previous.length > 0 && trip.verdict ? trip.verdict.focus : null;
  const focusChanged = previousFocus !== null && previousFocus !== focus;
  // Compare like with like: the plan B for this connection, last time and now.
  const previousRecommendedTrain = previous[focus]?.alternatives[0]?.trainNumber ?? null;
  const recommendedTrain = focusVerdict.alternatives[0]?.trainNumber ?? null;
  const stateChanged = previousState !== nextAlertState;
  const recommendedChanged =
    previousState !== null &&
    !FINAL_STATES.has(nextAlertState) &&
    previousRecommendedTrain !== recommendedTrain;
  const decideByDate = focusVerdict.decideBy ? parseIso(focusVerdict.decideBy) : null;

  const policyPush = shouldPush({
    previous: previousState,
    current: nextAlertState,
    previousRecommendedTrain,
    recommendedTrain,
    focusChanged,
    pushCount: trip.pushCount,
    now,
    decideBy: decideByDate,
  });
  const immediateExceptionPush =
    focusOutcome.immediateAlert && stateChanged && trip.pushCount < MAX_PUSHES_PER_TRIP;
  const push = policyPush || immediateExceptionPush;

  // Changes made since the last evaluation, other than the focus, lead the message.
  const madeNow = outcomes
    .filter(
      (outcome) =>
        outcome.connection.index !== focus &&
        outcome.verdict.state === "MADE" &&
        outcome.previousState !== "MADE",
    )
    .map((outcome) => `You made the change at ${outcome.connection.station}.`);
  const reason = [...madeNow, focusVerdict.reason].join(" ");

  const nextPushCount = trip.pushCount + (push ? 1 : 0);
  const wrote = await deps.trips.writeVerdict(trip.tripId, {
    verdict,
    alertState: nextAlertState,
    pushCount: nextPushCount,
    ...expected,
  });
  if (!wrote) return "conflict";

  if (stateChanged || recommendedChanged || focusChanged) {
    const detail = connectionRiskChanged({
      tripId: trip.tripId,
      now,
      station: focusOutcome.connection.station,
      connectionIndex: focus,
      connectionCount: outcomes.length,
      previousState,
      state: nextAlertState,
      previousRecommendedTrain,
      recommendedTrain,
      missProbability: focusVerdict.missProbability,
      reason,
      decideBy: decideByDate,
      alternatives: focusVerdict.alternatives,
      push,
    });
    // The verdict is saved, so these go out at most once. Each channel is tried on its own.
    try {
      await deps.publisher.publish(DETAIL_TYPE.connectionRiskChanged, [detail]);
    } catch (error) {
      deliveryFailed("the ConnectionRiskChanged event", trip.tripId, error);
    }

    if (push) {
      const fanOut = await fanOutAlerts({
        trip,
        change: detail,
        alerts: deps.alerts,
        callProvider: deps.callProvider,
        voiceCalls: deps.voiceCalls,
        stage: deps.stage,
        allowedNumbers: deps.voiceAllowedNumbers,
      });
      if (fanOut.email.status === "failed") {
        deliveryFailed("the email alert", trip.tripId, fanOut.email.reason);
      }
      if (fanOut.telegram.status === "failed") {
        deliveryFailed("the Telegram alert", trip.tripId, fanOut.telegram.reason);
      }
      if (fanOut.call.status === "failed") {
        deliveryFailed("the voice call", trip.tripId, fanOut.call.reason ?? "unknown");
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
