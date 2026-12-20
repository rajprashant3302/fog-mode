import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it, vi } from "vitest";
import { createRouter, type TelegramBot } from "../../src/handlers/trips-api";
import type { StationDirectory } from "../../src/stations/directory";
import {
  chatIdOf,
  chatIdReply,
  isFromTelegram,
  replyWithChatId,
  SECRET_HEADER,
  webhookSecret,
} from "../../src/telegram/webhook";
import type { TripsService } from "../../src/trips/service";

const TOKEN = "123456:TEST-token_abc";
const unused = () => {
  throw new Error("not used by the webhook");
};

function router(bot: Partial<TelegramBot> = {}) {
  const replies: string[] = [];
  const telegram: TelegramBot = {
    token: async () => TOKEN,
    replyWithChatId: async (chatId) => {
      replies.push(chatId);
    },
    ...bot,
  };
  const route = createRouter(
    unused as () => TripsService,
    unused as () => StationDirectory,
    unused,
    () => telegram,
  );
  return { route, replies };
}

const update = (chatId: number) => ({
  update_id: 1,
  message: { message_id: 7, chat: { id: chatId, type: "private" }, text: "/start" },
});

const webhook = (body: unknown, headers: Record<string, string> = {}) =>
  ({
    routeKey: "POST /telegram/webhook",
    headers,
    body: JSON.stringify(body),
  }) as unknown as APIGatewayProxyEventV2;

const FROM_TELEGRAM = { [SECRET_HEADER]: webhookSecret(TOKEN) };

describe("webhook secret", () => {
  it("matches what the deploy computes with openssl", () => {
    // printf '%s' fogmode-telegram-webhook | openssl dgst -sha256 -hmac "123456:TEST-token_abc"
    expect(webhookSecret(TOKEN)).toBe(
      "45ae88d4e547658fe145e4ca251e0e3b5005cebf87961477062cfd454c6dcd4c",
    );
  });

  it("accepts only the exact secret", () => {
    expect(isFromTelegram(webhookSecret(TOKEN), TOKEN)).toBe(true);
    expect(isFromTelegram(undefined, TOKEN)).toBe(false);
    expect(isFromTelegram("", TOKEN)).toBe(false);
    expect(isFromTelegram(webhookSecret("other:token"), TOKEN)).toBe(false);
    expect(isFromTelegram(webhookSecret(TOKEN).slice(1), TOKEN)).toBe(false);
  });
});

describe("chatIdOf", () => {
  it("reads private and group chats", () => {
    expect(chatIdOf(update(987654321))).toBe("987654321");
    expect(chatIdOf(update(-1001234567890))).toBe("-1001234567890");
  });

  it("ignores updates that aren't messages", () => {
    expect(chatIdOf({ update_id: 1, edited_message: update(1).message })).toBeNull();
    expect(chatIdOf({ message: { chat: { id: "123" } } })).toBeNull();
    expect(chatIdOf(null)).toBeNull();
    expect(chatIdOf("text")).toBeNull();
  });
});

describe("replyWithChatId", () => {
  it("sends the ID as tap-to-copy code to that chat", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    await replyWithChatId(TOKEN, "987654321", fetchImpl as unknown as typeof fetch);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(JSON.parse(String(init.body))).toEqual({
      chat_id: "987654321",
      text: chatIdReply("987654321"),
      parse_mode: "HTML",
    });
    expect(chatIdReply("987654321")).toContain("<code>987654321</code>");
  });

  it("reports a failure without the token", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 403 }));
    const error = await replyWithChatId(TOKEN, "1", fetchImpl as unknown as typeof fetch).catch(
      (e: unknown) => e as Error,
    );
    expect(error?.message).toBe("Telegram answered HTTP 403");
    expect(error?.message).not.toContain(TOKEN);
  });
});

describe("POST /telegram/webhook", () => {
  it("replies to the sender with their chat ID", async () => {
    const { route, replies } = router();
    const result = await route(webhook(update(987654321), FROM_TELEGRAM));
    expect(result.statusCode).toBe(200);
    expect(replies).toEqual(["987654321"]);
  });

  it("refuses a request without Telegram's secret", async () => {
    const { route, replies } = router();
    const attempts: Record<string, string>[] = [{}, { [SECRET_HEADER]: "guess" }];
    for (const headers of attempts) {
      const result = await route(webhook(update(987654321), headers));
      expect(result.statusCode).toBe(401);
    }
    expect(replies).toEqual([]);
  });

  it("is not there when the environment has no bot", async () => {
    const { route } = router({ token: async () => null });
    const result = await route(webhook(update(1), FROM_TELEGRAM));
    expect(result.statusCode).toBe(404);
  });

  it("answers 200 to updates it doesn't reply to, so Telegram doesn't resend them", async () => {
    const { route, replies } = router();
    const result = await route(webhook({ update_id: 2, my_chat_member: {} }, FROM_TELEGRAM));
    expect(result.statusCode).toBe(200);
    expect(replies).toEqual([]);
  });

  it("still answers 200 when the reply can't be sent", async () => {
    const { route } = router({
      replyWithChatId: async () => {
        throw new Error("Telegram answered HTTP 403");
      },
    });
    const result = await route(webhook(update(5), FROM_TELEGRAM));
    expect(result.statusCode).toBe(200);
  });
});
