/**
 * Re-evaluate every trip an event affects, and decide whether to tell the passenger.
 *
 * Trigger: EventBridge rule on the Fog Mode bus for TrainRunUpdated and TripTick
 * (RiskEngineFunction in template.yaml). Owner: Prashant.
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
 *   6. TripsStore.writeVerdict(), conditional on pushCount, so a retried event never pushes twice.
 *   7. If the state changed, emit ConnectionRiskChanged; if push, UserAlerts.publish().
 *
 * Clock: use detail.now, never the system time, so a replayed night behaves like the real one.
 * Errors: throw, don't swallow. Lambda retries twice, then the event goes to the dead-letter
 * queue and the DLQ alarm tells the team.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { getParameter } from "@aws-lambda-powertools/parameters/ssm";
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
import { logger, metrics, tracer } from "../lib/observability";
import { findStop } from "../model/arrival";
import { simulateConnection } from "../model/simulate";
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

async function evaluateTrip(
  tripId: string,
  now: Date,
  freshReport: boolean,
  runOverride: TrainRunUpdated | undefined,
  deps: EngineDeps,
): Promise<boolean> {
  const trip = await deps.trips.get(tripId);
  if (!trip) return false;

  const nowIso = toIstIso(now);

  // First evaluation: subscribe passenger email if provided.
  if (trip.alertState === null && trip.contact.email) {
    await deps.alerts.subscribeEmail(trip.tripId, trip.contact.email);
  }

  // Idempotency guard: if this exact moment was already evaluated, never re-send alerts.
  if (trip.verdict?.updatedAt === nowIso) {
    return false;
  }

  const [leg1, leg2] = trip.legs;
  const leg1Update =
    runOverride?.runId === leg1.runId
      ? runOverride
      : ((await deps.trainRuns.getState(leg1.runId))?.lastUpdate ?? null);
  const leg2Update =
    runOverride?.runId === leg2.runId
      ? runOverride
      : ((await deps.trainRuns.getState(leg2.runId))?.lastUpdate ?? null);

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
    await deps.trips.writeVerdict(trip.tripId, {
      verdict,
      alertState: nextAlertState,
      pushCount: trip.pushCount,
      expectedPushCount: trip.pushCount,
    });
    return true;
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
    expectedPushCount: trip.pushCount,
  });

  if (!wrote) {
    logger.info("Skipping duplicate or concurrent verdict write", { tripId: trip.tripId });
    return false;
  }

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
    await deps.publisher.publish(DETAIL_TYPE.connectionRiskChanged, [detail]);

    if (push) {
      await fanOutAlerts({
        trip,
        change: detail,
        alerts: deps.alerts,
        callProvider: deps.callProvider,
        voiceCalls: deps.voiceCalls,
        stage: deps.stage,
        allowedNumbers: deps.voiceAllowedNumbers,
      });
    }
  }

  return true;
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
      const freshReport =
        (detail.source === "live" || detail.source === "phone") && detail.observedAt !== null;
      const tripIds = await deps.trainRuns.watcherTripIds(detail.runId);
      let evaluated = 0;
      for (const tripId of tripIds) {
        if (await evaluateTrip(tripId, now, freshReport, detail, deps)) evaluated += 1;
      }
      return { evaluated };
    }
    case DETAIL_TYPE.tripTick: {
      const detail = event.detail;
      logger.appendKeys({ tripId: detail.tripId });
      const now = parseIso(detail.now);
      const didEvaluate = await evaluateTrip(detail.tripId, now, false, undefined, deps);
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
