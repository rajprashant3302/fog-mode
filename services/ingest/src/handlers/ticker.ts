/**
 * Emit a TripTick for every trip with an open risk, so verdicts keep ageing without new data.
 *
 * When RailRadar goes quiet, no TrainRunUpdated arrives, but the clock still moves towards the
 * connection. The tick lets the engine widen its estimate and notice the decision deadline.
 *
 * Trigger: EventBridge Scheduler, every minute (TickerFunction in template.yaml). Owner: Mrinal.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import middy from "@middy/core";
import { logger, metrics, tracer } from "../lib/observability";
import type { ScheduledInput } from "./poller";

async function tick(_input: ScheduledInput): Promise<{ ticked: number }> {
  // TODO(mrinal): TripsRepository.openRiskTripIds(), then EventPublisher.publish(
  // DETAIL_TYPE.tripTick, ids.map((id) => tripTick(id, now))) with now = input.scheduledTime.
  logger.warn("Ticker is not implemented yet");
  return { ticked: 0 };
}

export const handler = middy(tick)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger))
  .use(logMetrics(metrics));
