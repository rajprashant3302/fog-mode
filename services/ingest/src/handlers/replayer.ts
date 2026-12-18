/**
 * Replay a recorded night through the bus with a simulated clock, optionally with an outage.
 *
 * This is how the demo shows a whole foggy night in three minutes, and how the engine is tested
 * against real data. The engine cannot tell a replay from a live night: events carry the
 * simulated time in `now`.
 *
 * Trigger: invoked by hand. Owner: Mrinal.
 *
 *   aws lambda invoke --function-name fogmode-dev-replayer \
 *     --cli-binary-format raw-in-base64-out --payload file://replay.json out.json
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import middy from "@middy/core";
import { logger, tracer } from "../lib/observability";

export interface ReplayRequest {
  runs: { trainNumber: string; startDate: string }[];
  /** Simulated seconds per real second, such as 60. */
  speed: number;
  from?: string;
  until?: string;
  /** Pretend RailRadar was down in this window: emit source "stale" with SERVICE_UNAVAILABLE. */
  fault?: { apiDownFrom: string; apiDownUntil: string };
}

async function replay(_request: ReplayRequest): Promise<{ emitted: number }> {
  // TODO(mrinal): read RecordingsStore.readRun for each run, merge by fetchedAt, and emit the
  // same TrainRunUpdated the poller would have, waiting between events by the speed factor.
  // Stop before the Lambda timeout (context.getRemainingTimeInMillis()).
  logger.warn("Replayer is not implemented yet");
  return { emitted: 0 };
}

export const handler = middy(replay)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger, { logEvent: true }));
