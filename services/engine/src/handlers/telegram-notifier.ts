/**
 * Forward user alerts to Telegram.
 *
 * Trigger: SNS subscription on the user alerts topic, filtered to channel=telegram
 * (infra/terraform/modules/engine). Owner: Prashant.
 *
 * Setup: create a bot with @BotFather and put its token in the GitHub secret TELEGRAM_BOT_TOKEN;
 * each deploy copies it to SSM at /fogmode/<stage>/telegram-bot-token (docs/runbook.md). The
 * passenger gets their chat id by messaging the bot first; the trip entry form collects it in
 * trip.contact.telegramChatId.
 *
 * Errors: a problem a retry can fix (no token yet, SSM or Telegram down) fails the invocation, so
 * Lambda retries it twice and then puts it on the dead-letter queue, where the DLQ alarm tells the
 * team. A problem a retry can't fix (chat not found, bot blocked) is logged and counted.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { MetricUnit } from "@aws-lambda-powertools/metrics";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { getParameter } from "@aws-lambda-powertools/parameters/ssm";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import middy from "@middy/core";
import type { SNSEvent } from "aws-lambda";
import { getSettings } from "../lib/config";
import { logger, METRIC, metrics, tracer } from "../lib/observability";
import { sendTelegramMessage, TelegramError } from "../notify/telegram";

/** Assumptions: bounded retry for brief Telegram outages; longer ones go to Lambda's retries. */
export const TELEGRAM_MAX_ATTEMPTS = 3;
export const TELEGRAM_BASE_BACKOFF_MS = 250;
/** The longest 429 retry_after honoured in place; anything longer is left to Lambda's retries. */
export const TELEGRAM_MAX_WAIT_MS = 10_000;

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

/**
 * Retry only when the message surely didn't go out: Telegram refused it (429, 5xx) or the
 * request never reached it. A timeout may have been delivered, so it is not resent.
 */
function isRetryableTelegramError(error: unknown): boolean {
  if (!(error instanceof TelegramError) || error.maybeDelivered) return false;
  if (error.status === undefined) return true; // never reached Telegram
  return error.status === 429 || error.status >= 500;
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

type SendResult = "sent" | "retryable" | "permanent";

async function sendWithRetry(
  token: string,
  chatId: string,
  text: string,
  tripId: string | undefined,
  deps: TelegramNotifierDeps,
): Promise<SendResult> {
  for (let attempt = 1; attempt <= TELEGRAM_MAX_ATTEMPTS; attempt += 1) {
    try {
      await deps.send(token, chatId, text);
      logger.info("Telegram alert sent", { tripId, attempt });
      return "sent";
    } catch (error) {
      const retryable = isRetryableTelegramError(error);
      if (!retryable || attempt === TELEGRAM_MAX_ATTEMPTS) {
        logger.error("Telegram delivery failed", {
          tripId,
          attempt,
          retryable,
          reason: reasonOf(error),
        });
        return retryable ? "retryable" : "permanent";
      }
      const asked = error instanceof TelegramError ? error.retryAfterSeconds : undefined;
      const waitMs = asked !== undefined ? asked * 1000 : TELEGRAM_BASE_BACKOFF_MS * attempt;
      if (waitMs > TELEGRAM_MAX_WAIT_MS) {
        logger.warn("Telegram asked us to wait too long; leaving it to Lambda", { tripId, waitMs });
        return "retryable";
      }
      logger.warn("Telegram delivery attempt failed; retrying", {
        tripId,
        attempt,
        reason: reasonOf(error),
      });
      await deps.sleep(waitMs);
    }
  }
  return "retryable";
}

export async function forwardTelegramAlerts(
  event: SNSEvent,
  deps: TelegramNotifierDeps = defaultDeps(),
): Promise<{ sent: number; failed: number }> {
  if (event.Records.length === 0) return { sent: 0, failed: 0 };

  // Without a token nothing can be sent: fail, so the alert waits in Lambda's retries and then the
  // dead-letter queue instead of being dropped.
  const token = await deps.getBotToken();
  if (!token) throw new Error("The Telegram bot token parameter is empty");

  let sent = 0;
  let failed = 0;
  let retryable = 0;
  for (const record of event.Records) {
    const attrs = record.Sns.MessageAttributes;
    const chatId = attrs?.telegramChatId?.Value;
    const tripId = attrs?.tripId?.Value;
    if (!chatId) {
      logger.error("Telegram alert has no telegramChatId attribute", { tripId });
      metrics.addMetric(METRIC.alertDeliveryFailed, MetricUnit.Count, 1);
      failed += 1;
      continue;
    }
    const result = await sendWithRetry(token, chatId, record.Sns.Message, tripId, deps);
    if (result === "sent") {
      sent += 1;
      continue;
    }
    failed += 1;
    metrics.addMetric(METRIC.alertDeliveryFailed, MetricUnit.Count, 1);
    if (result === "retryable") retryable += 1;
  }

  // SNS hands Lambda one record per invocation, so a retry never resends one that went out.
  if (retryable > 0) throw new Error(`${retryable} Telegram alerts failed; Lambda will retry`);
  return { sent, failed };
}

export const handler = middy((event: SNSEvent) => forwardTelegramAlerts(event))
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger, { resetKeys: true }))
  .use(logMetrics(metrics));
