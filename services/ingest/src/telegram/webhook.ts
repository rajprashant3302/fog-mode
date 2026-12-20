/**
 * The Telegram bot's webhook: whoever messages the bot gets their chat ID back, to paste into the
 * trip form. The bot only ever answers with the sender's own ID.
 *
 * Telegram calls POST /telegram/webhook (handlers/trips-api.ts) with the secret it was given at
 * setWebhook (.github/workflows/deploy-environment.yml); a request without it is refused.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const TELEGRAM_API = "https://api.telegram.org";
export const SECRET_HEADER = "x-telegram-bot-api-secret-token";
const SECRET_LABEL = "fogmode-telegram-webhook";

/**
 * The secret_token given to setWebhook. Derived from the bot token, so there is nothing new to
 * store; the deploy computes the same value with `openssl dgst -sha256 -hmac <token>`.
 */
export function webhookSecret(botToken: string): string {
  return createHmac("sha256", botToken).update(SECRET_LABEL).digest("hex");
}

export function isFromTelegram(header: string | undefined, botToken: string): boolean {
  if (!header) return false;
  const expected = Buffer.from(webhookSecret(botToken));
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The chat a message came from, or null for other updates (edits, channel posts, joins). */
export function chatIdOf(update: unknown): string | null {
  if (typeof update !== "object" || update === null || !("message" in update)) return null;
  const message = update.message;
  if (typeof message !== "object" || message === null || !("chat" in message)) return null;
  const chat = message.chat;
  if (typeof chat !== "object" || chat === null || !("id" in chat)) return null;
  return Number.isSafeInteger(chat.id) ? String(chat.id) : null;
}

/** HTML, so the ID shows as code: one tap copies it in Telegram. */
export function chatIdReply(chatId: string): string {
  return [
    `Your Fog Mode chat ID is <code>${chatId}</code>`,
    "",
    "Paste it into the Telegram chat ID box when you add a trip. If a connection is at risk, we will warn you here.",
    "",
    `आपका Fog Mode चैट ID <code>${chatId}</code> है। यात्रा जोड़ते समय इसे Telegram chat ID वाले बॉक्स में डालें।`,
  ].join("\n");
}

/** Errors carry the HTTP status only, never the URL: it holds the bot token. */
export async function replyWithChatId(
  botToken: string,
  chatId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchImpl(`${TELEGRAM_API}/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: chatIdReply(chatId), parse_mode: "HTML" }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Telegram answered HTTP ${response.status}`);
}
