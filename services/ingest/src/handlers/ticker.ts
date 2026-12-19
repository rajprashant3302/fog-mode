/**
 * Emit a TripTick for every trip with an open risk, so verdicts keep ageing without new data.
 *
 * When RailRadar goes quiet, no TrainRunUpdated arrives, but the clock still moves towards the
 * connection. The tick lets the engine widen its estimate and notice the decision deadline.
 *
 * Trigger: EventBridge Scheduler, every minute (infra/terraform/modules/ingest/schedules.tf). Owner: Mrinal.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import middy from "@middy/core";
import { logger, metrics, tracer } from "../lib/observability";
import { getServices } from "../lib/services";
import { tickOpenRiskTrips } from "../runs/tick";
import { type ScheduledInput, scheduledNow } from "./poller";

async function tick(input: ScheduledInput): Promise<{ ticked: number; skipped: number }> {
  const result = await tickOpenRiskTrips(getServices(), scheduledNow(input));
  logger.info("Ticked trips", result);
  return result;
}

export const handler = middy(tick)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger))
  .use(logMetrics(metrics));
