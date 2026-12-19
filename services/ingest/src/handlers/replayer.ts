/**
 * Replay a recorded night through the bus with a simulated clock, optionally with an outage.
 *
 * This is how the demo shows a whole foggy night in three minutes, and how the engine is tested
 * against real data. The work is in runs/replay.ts.
 *
 * Trigger: invoked by hand. Owner: Mrinal.
 *
 *   aws lambda invoke --function-name fogmode-dev-replayer --cli-read-timeout 0 \
 *     --cli-binary-format raw-in-base64-out --payload file://replay.json out.json
 *
 * replay.json:
 *   {
 *     "runs": [{ "trainNumber": "12345", "startDate": "2026-12-18" }],
 *     "speed": 120,
 *     "fault": { "apiDownFrom": "2026-12-18T22:10:00+05:30", "apiDownUntil": "2026-12-18T22:40:00+05:30" }
 *   }
 *
 * Runs the poller is polling live are skipped. If the result says finished: false, invoke again
 * with "from" set to resumeFrom.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import middy from "@middy/core";
import type { Context } from "aws-lambda";
import { logger, tracer } from "../lib/observability";
import { getServices } from "../lib/services";
import { parseReplayRequest, type ReplayRequest, type ReplayResult, replay } from "../runs/replay";

export type { ReplayRequest, ReplayResult };

async function run(input: unknown, context: Context): Promise<ReplayResult> {
  const result = await replay(
    { ...getServices(), remainingMs: () => context.getRemainingTimeInMillis() },
    parseReplayRequest(input),
  );
  logger.info("Replay done", { ...result });
  return result;
}

export const handler = middy(run)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger, { logEvent: true }));
