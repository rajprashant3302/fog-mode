/**
 * Poll RailRadar for every train run that is due, then tell the engine what changed.
 *
 * Trigger: EventBridge Scheduler, every minute (PollerFunction in template.yaml). Owner: Mrinal.
 *
 * Each run:
 *   1. TrainRunsRepository.dueRunIds(now): which runs are due.
 *   2. Load the circuit breaker. If it is open, skip to step 5 for every run.
 *   3. Fetch /trains/{n}/live with RailRadarClient, inside callWithRetry.
 *   4. Record the response, or the error, with RecordingsStore.
 *   5. Save the run's STATE item: last good data, consecutiveFailures, nextPollAt.
 *   6. Emit one TrainRunUpdated per run, also when the poll failed (source "stale", error set),
 *      so the engine always knows how old its data is.
 *
 * Quota: nextPollAt sets how often each run is polled. Poll rarely while the train is far from
 * the change station and every few minutes near it, so a night fits the RailRadar plan.
 * Metric: add METRIC.railRadarFailures for each failed call; an alarm in template.yaml uses it.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import middy from "@middy/core";
import { logger, metrics, tracer } from "../lib/observability";

/** Input set in template.yaml: the time the scheduler meant to run, as the poll's clock. */
export interface ScheduledInput {
  scheduledTime?: string;
}

export interface PollSummary {
  polled: number;
  failed: number;
}

async function poll(_input: ScheduledInput): Promise<PollSummary> {
  // TODO(mrinal): steps 1 to 6 in the header comment.
  logger.warn("Poller is not implemented yet");
  return { polled: 0, failed: 0 };
}

export const handler = middy(poll)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger))
  .use(logMetrics(metrics));
