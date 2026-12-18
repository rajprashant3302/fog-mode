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
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import { DETAIL_TYPE, type TrainRunUpdated, type TripTick } from "@fogmode/contracts";
import middy from "@middy/core";
import type { EventBridgeEvent } from "aws-lambda";
import { logger, metrics, tracer } from "../lib/observability";

export type IngestEvent =
  | EventBridgeEvent<typeof DETAIL_TYPE.trainRunUpdated, TrainRunUpdated>
  | EventBridgeEvent<typeof DETAIL_TYPE.tripTick, TripTick>;

async function evaluate(event: IngestEvent): Promise<{ evaluated: number }> {
  switch (event["detail-type"]) {
    case DETAIL_TYPE.trainRunUpdated:
      logger.appendKeys({ runId: event.detail.runId, source: event.detail.source });
      break;
    case DETAIL_TYPE.tripTick:
      logger.appendKeys({ tripId: event.detail.tripId });
      break;
    default:
      logger.warn("Ignoring unexpected event", {
        detailType: (event as EventBridgeEvent<string, unknown>)["detail-type"],
      });
      return { evaluated: 0 };
  }

  // TODO(prashant): steps 1 to 7 in the header comment.
  logger.warn("Risk engine is not implemented yet");
  return { evaluated: 0 };
}

export const handler = middy(evaluate)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger, { resetKeys: true }))
  .use(logMetrics(metrics));
