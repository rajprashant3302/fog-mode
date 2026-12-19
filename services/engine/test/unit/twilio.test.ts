import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger, metrics } from "../../src/lib/observability";
import { TwilioCallProvider } from "../../src/notify/twilio";
import { createDefaultCallProvider, type PlaceCallInput } from "../../src/notify/voice";
import { VoiceCallsStore } from "../../src/storage/voice-calls";

const ddbMock = mockClient(DynamoDBDocumentClient);
const NOW = new Date("2026-12-18T15:34:00Z");

function makeInput(language: "en" | "hi" = "en", text?: string): PlaceCallInput {
  return {
    tripId: "trip_twilio_1",
    toNumber: "+919876543210",
    alertKey: "2026-12-18T21:04:00+05:30:AT_RISK:54321",
    context: {
      text:
        text ??
        (language === "hi"
          ? "यह फ़ॉग मोड का स्वचालित अलर्ट है। CHG पर आपका कनेक्शन जोखिम में है।"
          : "This is an automated Fog Mode alert. Your connection at CHG is at risk."),
      language,
      pollyLanguageCode: language === "hi" ? "hi-IN" : "en-IN",
      state: "AT_RISK",
      recommendedTrain: "54321",
    },
  };
}

beforeEach(() => {
  ddbMock.reset();
  ddbMock.on(PutCommand).resolves({});
  vi.restoreAllMocks();
});

describe("TwilioCallProvider", () => {
  it("places a one-way Indian English call with Polly.Raveena and records sid in DynamoDB", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ sid: "CA1234567890" }), { status: 201 }),
    );
    const infoSpy = vi.spyOn(logger, "info");
    const metricSpy = vi.spyOn(metrics, "addMetric");
    const store = new VoiceCallsStore(
      "voice-calls",
      DynamoDBDocumentClient.from(new DynamoDBClient({})),
    );

    const provider = new TwilioCallProvider({
      accountSid: "AC123",
      authToken: "secret-token-xyz",
      fromNumber: "+15017122661",
      fetchImpl: fetchMock,
      store,
      clock: () => NOW,
    });

    const result = await provider.placeCall(makeInput("en"));

    expect(result).toEqual({ status: "initiated", providerCallId: "CA1234567890" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC123/Calls.json");
    expect((init?.headers as Record<string, string>)?.authorization).toBe(
      `Basic ${Buffer.from("AC123:secret-token-xyz").toString("base64")}`,
    );

    const params = new URLSearchParams(String(init?.body));
    expect(params.get("To")).toBe("+919876543210");
    expect(params.get("From")).toBe("+15017122661");
    expect(params.get("Twiml")).toContain('voice="Polly.Raveena"');
    expect(params.get("Twiml")).toContain('language="en-IN"');

    expect(ddbMock.commandCalls(PutCommand)[0]?.args[0].input.Item).toMatchObject({
      tripId: "trip_twilio_1",
      providerCallId: "CA1234567890",
      status: "initiated",
      voiceId: "Polly.Raveena",
      language: "en",
    });
    expect(infoSpy).toHaveBeenCalledWith(
      "Voice call initiated",
      expect.objectContaining({
        provider: "twilio",
        providerCallId: "CA1234567890",
      }),
    );
    expect(metricSpy).toHaveBeenCalledWith("VoiceCallsInitiated", "Count", 1);
  });

  it("uses Polly.Aditi (hi-IN) for Hindi and escapes XML special characters in Twiml", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ sid: "CA_HI_1" }), { status: 201 }),
    );
    const provider = new TwilioCallProvider({
      accountSid: "AC123",
      authToken: "secret-token-xyz",
      fromNumber: "+15017122661",
      fetchImpl: fetchMock,
      clock: () => NOW,
    });

    const result = await provider.placeCall(makeInput("hi", 'ट्रेन <12345> & "54321" CHG पर है।'));

    expect(result).toEqual({ status: "initiated", providerCallId: "CA_HI_1" });
    const params = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body));
    const twiml = params.get("Twiml") ?? "";
    expect(twiml).toContain('voice="Polly.Aditi"');
    expect(twiml).toContain('language="hi-IN"');
    expect(twiml).toContain("&lt;12345&gt; &amp; &quot;54321&quot;");
  });

  it("skips and logs a clear error when Twilio credentials or fromNumber are missing", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const errorSpy = vi.spyOn(logger, "error");
    const store = new VoiceCallsStore(
      "voice-calls",
      DynamoDBDocumentClient.from(new DynamoDBClient({})),
    );
    const provider = new TwilioCallProvider({
      accountSid: "AC123",
      authToken: "",
      fromNumber: "+15017122661",
      fetchImpl: fetchMock,
      store,
      clock: () => NOW,
    });

    const result = await provider.placeCall(makeInput("en"));

    expect(result.status).toBe("skipped");
    expect(result.providerCallId).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "Voice call skipped: missing Twilio configuration",
      expect.objectContaining({ tripId: "trip_twilio_1" }),
    );
    expect(ddbMock.commandCalls(PutCommand)[0]?.args[0].input.Item).toMatchObject({
      status: "skipped",
      expiresAt: expect.any(Number), // no providerCallId: a null index key is rejected
    });
  });

  it("records failed status without leaking authToken when Twilio returns an error", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            code: 21219,
            message:
              "The number +919876543210 is unverified. Trial accounts may only call verified numbers.",
          }),
          { status: 400 },
        ),
    );
    const errorSpy = vi.spyOn(logger, "error");
    const store = new VoiceCallsStore(
      "voice-calls",
      DynamoDBDocumentClient.from(new DynamoDBClient({})),
    );
    const provider = new TwilioCallProvider({
      accountSid: "AC123",
      authToken: "super-secret-token",
      fromNumber: "+15017122661",
      fetchImpl: fetchMock,
      store,
      clock: () => NOW,
    });

    const result = await provider.placeCall(makeInput("en"));

    expect(result).toEqual({
      status: "failed",
      providerCallId: null,
      reason:
        "Twilio answered HTTP 400: The number [number] is unverified. Trial accounts may only call verified numbers.",
    });
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("super-secret-token");
    // The passenger's number stays out of logs and the stored reason.
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("9876543210");
    expect(ddbMock.commandCalls(PutCommand)[0]?.args[0].input.Item).toMatchObject({
      status: "failed",
      expiresAt: expect.any(Number),
    });
  });

  it("uses Url with query parameters instead of inline Twiml when twimlUrl is set for trial accounts", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ sid: "CA_BIN_1" }), { status: 201 }),
    );
    const provider = new TwilioCallProvider({
      accountSid: "AC123",
      authToken: "secret-token-xyz",
      fromNumber: "+15017122661",
      twimlUrl: "https://handler.twilio.com/twiml/EH123",
      fetchImpl: fetchMock,
      clock: () => NOW,
    });

    const result = await provider.placeCall(makeInput("hi"));

    expect(result).toEqual({ status: "initiated", providerCallId: "CA_BIN_1" });
    const params = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(params.get("Twiml")).toBeNull();
    const callUrl = new URL(params.get("Url") ?? "");
    expect(`${callUrl.origin}${callUrl.pathname}`).toBe("https://handler.twilio.com/twiml/EH123");
    expect(callUrl.searchParams.get("voice")).toBe("Polly.Aditi");
    expect(callUrl.searchParams.get("lang")).toBe("hi-IN");
    expect(callUrl.searchParams.get("text")).toBe(
      "यह फ़ॉग मोड का स्वचालित अलर्ट है। CHG पर आपका कनेक्शन जोखिम में है।",
    );
  });

  it("uses Message[0] query param when twimlUrl points to twimlets.com/message", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ sid: "CA_TWIMLET_1" }), { status: 201 }),
    );
    const provider = new TwilioCallProvider({
      accountSid: "AC123",
      authToken: "secret-token-xyz",
      fromNumber: "+15017122661",
      twimlUrl: "https://twimlets.com/message",
      fetchImpl: fetchMock,
      clock: () => NOW,
    });

    const result = await provider.placeCall(makeInput("en"));

    expect(result).toEqual({ status: "initiated", providerCallId: "CA_TWIMLET_1" });
    const params = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body));
    const callUrl = new URL(params.get("Url") ?? "");
    expect(`${callUrl.origin}${callUrl.pathname}`).toBe("https://twimlets.com/message");
    expect(callUrl.searchParams.get("Message[0]")).toBe(
      "This is an automated Fog Mode alert. Your connection at CHG is at risk.",
    );
  });

  it("is selected by createDefaultCallProvider when Twilio is configured", () => {
    const provider = createDefaultCallProvider({
      voiceProvider: "twilio",
      twilio: {
        accountSid: "AC123",
        authToken: "secret",
        fromNumber: "+15017122661",
      },
    });
    expect(provider).toBeInstanceOf(TwilioCallProvider);
  });
});
