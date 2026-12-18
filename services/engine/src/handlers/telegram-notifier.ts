/**
 * Forward user alerts to Telegram.
 *
 * Trigger: SNS subscription on the user alerts topic, filtered to channel=telegram
 * (TelegramNotifierFunction in template.yaml). Owner: Prashant.
 *
 * Setup: create a bot with @BotFather and store its token in SSM as a SecureString at
 * /fogmode/<stage>/telegram-bot-token (docs/runbook.md). The passenger gets their chat id by
 * messaging the bot first; the trip entry form collects it in trip.contact.telegramChatId.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { getParameter } from "@aws-lambda-powertools/parameters/ssm";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import middy from "@middy/core";
import type { SNSEvent } from "aws-lambda";
import { getSettings } from "../lib/config";
import { logger, tracer } from "../lib/observability";
import { sendTelegramMessage, TelegramError } from "../notify/telegram";

/** Assumptions: bounded retry for transient Telegram outages without blocking or crashing. */
export const TELEGRAM_MAX_ATTEMPTS = 3;
export const TELEGRAM_BASE_BACKOFF_MS = 250;

export interface TelegramNotifierDeps {
  getBotToken: () => Promise<string | undefined>;
  send: (botToken: string, chatId: string, text: string) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
}

const defaultDeps = (): TelegramNotifierDeps => ({
  getBotToken: () =>
    getParameter(getSettings().telegramBotTokenParameter, { decrypt: true, maxAge: 300 }),
  send: (token, chatId, text) => sendTelegramMessage(token, chatId, text),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

function isRetryableTelegramError(error: unknown): boolean {
  if (!(error instanceof TelegramError)) return false;
  if (error.status === undefined) return true; // network / timeout
  return error.status === 429 || error.status >= 500;
}

async function sendWithRetry(
  token: string,
  chatId: string,
  text: string,
  tripId: string | undefined,
  deps: TelegramNotifierDeps,
): Promise<boolean> {
  for (let attempt = 1; attempt <= TELEGRAM_MAX_ATTEMPTS; attempt += 1) {
    try {
      await deps.send(token, chatId, text);
      logger.info("Telegram alert sent", { tripId, attempt });
      return true;
    } catch (error) {
      const retryable = isRetryableTelegramError(error);
      if (!retryable || attempt === TELEGRAM_MAX_ATTEMPTS) {
        logger.error("Telegram delivery failed; continuing without crashing", {
          tripId,
          attempt,
          retryable,
          reason: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
      logger.warn("Telegram delivery attempt failed; retrying", {
        tripId,
        attempt,
        reason: error instanceof Error ? error.message : String(error),
      });
      await deps.sleep(TELEGRAM_BASE_BACKOFF_MS * attempt);
    }
  }
  return false;
}

export async function forwardTelegramAlerts(
  event: SNSEvent,
  deps: TelegramNotifierDeps = defaultDeps(),
): Promise<{ sent: number; failed: number }> {
  if (event.Records.length === 0) return { sent: 0, failed: 0 };

  let token: string | undefined;
  try {
    token = await deps.getBotToken();
  } catch (error) {
    logger.error("Unable to read Telegram bot token from SSM; dropping alerts gracefully", {
      records: event.Records.length,
      reason: error instanceof Error ? error.message : String(error),
    });
    return { sent: 0, failed: event.Records.length };
  }

  if (!token) {
    logger.error("Telegram bot token parameter is empty; dropping alerts gracefully", {
      records: event.Records.length,
    });
    return { sent: 0, failed: event.Records.length };
  }

  let sent = 0;
  let failed = 0;
  for (const record of event.Records) {
    const attrs = record.Sns.MessageAttributes;
    const chatId = attrs?.telegramChatId?.Value;
    const tripId = attrs?.tripId?.Value;
    if (!chatId) {
      logger.warn("Skipping Telegram SNS record without telegramChatId attribute", { tripId });
      failed += 1;
      continue;
    }
    const ok = await sendWithRetry(token, chatId, record.Sns.Message, tripId, deps);
    if (ok) sent += 1;
    else failed += 1;
  }

  return { sent, failed };
}

export const handler = middy((event: SNSEvent) => forwardTelegramAlerts(event))
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger, { resetKeys: true }));
