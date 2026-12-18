import type { SNSEvent } from "aws-lambda";
import { describe, expect, it, vi } from "vitest";
import { forwardTelegramAlerts } from "../../src/handlers/telegram-notifier";
import { sendTelegramMessage, TelegramError } from "../../src/notify/telegram";

function makeSnsEvent(records: { chatId?: string; message: string; tripId?: string }[]): SNSEvent {
  return {
    Records: records.map((rec, index) => ({
      EventSource: "aws:sns",
      EventVersion: "1.0",
      EventSubscriptionArn: "arn:aws:sns:ap-south-1:123456789012:alerts:sub",
      Sns: {
        Type: "Notification",
        MessageId: `msg-${index}`,
        TopicArn: "arn:aws:sns:ap-south-1:123456789012:alerts",
        Subject: "Fog Mode: Connection at risk",
        Message: rec.message,
        Timestamp: "2026-12-18T15:34:00.000Z",
        SignatureVersion: "1",
        Signature: "sig",
        SigningCertUrl: "https://sns.example.test/cert.pem",
        UnsubscribeUrl: "https://sns.example.test/unsub",
        MessageAttributes: {
          channel: { Type: "String", Value: "telegram" },
          ...(rec.tripId ? { tripId: { Type: "String", Value: rec.tripId } } : {}),
          ...(rec.chatId ? { telegramChatId: { Type: "String", Value: rec.chatId } } : {}),
        },
      },
    })),
  };
}

describe("sendTelegramMessage", () => {
  it("posts text via Bot API fetch without leaking token in errors", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    await sendTelegramMessage("secret-token-123", "987654", "Connection at risk", fetchMock);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://api.telegram.org/botsecret-token-123/sendMessage");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      chat_id: "987654",
      text: "Connection at risk",
    });

    const failFetch = vi.fn<typeof fetch>(async () => new Response("bad", { status: 503 }));
    await expect(
      sendTelegramMessage("secret-token-123", "987654", "hi", failFetch),
    ).rejects.toMatchObject({ name: "TelegramError", status: 503 });
  });
});

describe("telegram-notifier handler", () => {
  it("sends the rendered SNS message using the token from SSM", async () => {
    const send = vi.fn(async () => {});
    const event = makeSnsEvent([
      { chatId: "987654", message: "Connection at risk (62%).", tripId: "trip_1" },
    ]);

    const result = await forwardTelegramAlerts(event, {
      getBotToken: async () => "bot-token-xyz",
      send,
      sleep: async () => {},
    });

    expect(result).toEqual({ sent: 1, failed: 0 });
    expect(send).toHaveBeenCalledWith("bot-token-xyz", "987654", "Connection at risk (62%).");
  });

  it("retries transient Telegram 503 failures and succeeds on retry", async () => {
    const send = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new TelegramError("Telegram answered HTTP 503", 503))
      .mockResolvedValueOnce(undefined);
    const sleep = vi.fn(async () => {});

    const result = await forwardTelegramAlerts(
      makeSnsEvent([{ chatId: "987654", message: "Test alert", tripId: "trip_1" }]),
      {
        getBotToken: async () => "bot-token-xyz",
        send,
        sleep,
      },
    );

    expect(result).toEqual({ sent: 1, failed: 0 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("never crashes if Telegram stays down across all retries", async () => {
    const send = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new TelegramError("Telegram unreachable: TimeoutError"));
    const sleep = vi.fn(async () => {});

    const result = await forwardTelegramAlerts(
      makeSnsEvent([{ chatId: "987654", message: "Test alert", tripId: "trip_1" }]),
      {
        getBotToken: async () => "bot-token-xyz",
        send,
        sleep,
      },
    );

    expect(result).toEqual({ sent: 0, failed: 1 });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("never crashes if bot token cannot be fetched from SSM", async () => {
    const send = vi.fn(async () => {});
    const result = await forwardTelegramAlerts(
      makeSnsEvent([{ chatId: "987654", message: "Test alert", tripId: "trip_1" }]),
      {
        getBotToken: async () => {
          throw new Error("SSM unavailable");
        },
        send,
        sleep: async () => {},
      },
    );

    expect(result).toEqual({ sent: 0, failed: 1 });
    expect(send).not.toHaveBeenCalled();
  });
});
