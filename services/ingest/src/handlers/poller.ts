/**
 * Poll RailRadar for every train run that is due, then tell the engine what changed.
 *
 * Trigger: EventBridge Scheduler, every minute (infra/terraform/modules/ingest/schedules.tf). Owner: Mrinal.
 * The work is in runs/poll.ts; how often each run is polled is in runs/schedule.ts.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import middy from "@middy/core";
import type { Context } from "aws-lambda";
import { parseIso } from "../lib/clock";
import { logger, metrics, tracer } from "../lib/observability";
import { getServices } from "../lib/services";
import { type PollSummary, pollDueRuns } from "../runs/poll";

/** Input the schedule sends (schedules.tf): the time the scheduler meant to run, as the poll's clock. */
export interface ScheduledInput {
  scheduledTime?: string;
}

export type { PollSummary };

export const scheduledNow = (input: ScheduledInput | undefined) =>
  input?.scheduledTime ? parseIso(input.scheduledTime) : new Date();

async function poll(input: ScheduledInput, context: Context): Promise<PollSummary> {
  const summary = await pollDueRuns(
    { ...getServices(), remainingMs: () => context.getRemainingTimeInMillis() },
    scheduledNow(input),
  );
  logger.info("Poll round done", { ...summary });
  return summary;
}

export const handler = middy(poll)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger))
  .use(logMetrics(metrics));
