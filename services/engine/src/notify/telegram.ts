/** Send a message through the Telegram Bot API (https://core.telegram.org/bots/api#sendmessage). */

export const TELEGRAM_API = "https://api.telegram.org";

export class TelegramError extends Error {
  override name = "TelegramError";
  constructor(
    message: string,
    readonly status?: number,
    /** On 429, how long Telegram asks us to wait (parameters.retry_after). */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

/** Send plain text. Errors never include the bot token. */
export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(`${TELEGRAM_API}/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    throw new TelegramError(
      `Telegram unreachable: ${error instanceof Error ? error.name : "error"}`,
    );
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    const retryAfter =
      typeof body === "object" && body !== null && "parameters" in body
        ? (body.parameters as { retry_after?: unknown } | null)?.retry_after
        : undefined;
    throw new TelegramError(
      `Telegram answered HTTP ${response.status}`,
      response.status,
      typeof retryAfter === "number" ? retryAfter : undefined,
    );
  }
}
