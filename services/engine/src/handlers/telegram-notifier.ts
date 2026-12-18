/**
 * Forward user alerts to Telegram.
 *
 * Trigger: SNS subscription on the user alerts topic, filtered to channel=telegram
 * (TelegramNotifierFunction in template.yaml). Owner: Prashant.
 *
 * Setup: create a bot with @BotFather and store its token in SSM as a SecureString at
 * /fogmode/<stage>/telegram-bot-token (docs/runbook.md). The passenger gets their chat id by
 * messaging the bot; the trip entry form collects it.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import middy from "@middy/core";
import type { SNSEvent } from "aws-lambda";
import { logger, tracer } from "../lib/observability";

async function forward(event: SNSEvent): Promise<{ sent: number }> {
  // TODO(prashant): for each record, read the telegramChatId message attribute and call
  // sendTelegramMessage with the token from getParameter(..., { decrypt: true, maxAge: 300 }).
  logger.warn("Telegram notifier is not implemented yet", { records: event.Records.length });
  return { sent: 0 };
}

export const handler = middy(forward)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger));
