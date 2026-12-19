import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  PinpointSMSVoiceV2Client,
  SendVoiceMessageCommand,
  VoiceId,
} from "@aws-sdk/client-pinpoint-sms-voice-v2";
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger, metrics } from "../../src/lib/observability";
import {
  AwsEndUserMessagingVoiceProvider,
  createDefaultCallProvider,
  MockCallProvider,
  type PlaceCallInput,
  POLLY_VOICE_IDS,
} from "../../src/notify/voice";
import { VoiceCallsStore } from "../../src/storage/voice-calls";

const smsVoiceMock = mockClient(PinpointSMSVoiceV2Client);
const ddbMock = mockClient(DynamoDBDocumentClient);

const NOW = new Date("2026-12-18T15:34:00Z");

function makeInput(language: "en" | "hi" = "en"): PlaceCallInput {
  return {
    tripId: "trip_1",
    toNumber: "+919876543210",
    alertKey: "AT_RISK#54321",
    context: {
      text:
        language === "hi"
          ? "यह फ़ॉग मोड का स्वचालित अलर्ट है। CHG पर आपका कनेक्शन जोखिम में है।"
          : "This is an automated Fog Mode alert. Your connection at CHG is at risk.",
      language,
      pollyLanguageCode: language === "hi" ? "hi-IN" : "en-IN",
      state: "AT_RISK",
      recommendedTrain: "54321",
    },
  };
}

beforeEach(() => {
  smsVoiceMock.reset();
  ddbMock.reset();
  ddbMock.on(PutCommand).resolves({});
  ddbMock.on(UpdateCommand).resolves({});
  ddbMock.on(QueryCommand).resolves({ Items: [] });
  vi.restoreAllMocks();
});

describe("AwsEndUserMessagingVoiceProvider", () => {
  it("is the default runtime provider", () => {
    const provider = createDefaultCallProvider({
      originationIdentity: "+12065550100",
    });
    expect(provider).toBeInstanceOf(AwsEndUserMessagingVoiceProvider);
  });

  it("places a one-way Indian English call with RAVEENA and records providerCallId in DynamoDB and CloudWatch", async () => {
    smsVoiceMock.on(SendVoiceMessageCommand).resolves({ MessageId: "voice-msg-en-1" });
    const infoSpy = vi.spyOn(logger, "info");
    const metricSpy = vi.spyOn(metrics, "addMetric");

    const store = new VoiceCallsStore(
      "voice-calls",
      DynamoDBDocumentClient.from(new DynamoDBClient({})),
    );
    const provider = new AwsEndUserMessagingVoiceProvider({
      client: new PinpointSMSVoiceV2Client({}),
      originationIdentity: "+12065550100",
      configurationSetName: "fogmode-voice-events",
      maxPricePerMinute: "0.25",
      store,
      clock: () => NOW,
    });

    const result = await provider.placeCall(makeInput("en"));

    expect(result).toEqual({ status: "initiated", providerCallId: "voice-msg-en-1" });
    expect(POLLY_VOICE_IDS.en).toBe("RAVEENA");

    const sendInput = smsVoiceMock.commandCalls(SendVoiceMessageCommand)[0]?.args[0].input;
    expect(sendInput).toMatchObject({
      DestinationPhoneNumber: "+919876543210",
      OriginationIdentity: "+12065550100",
      MessageBodyTextType: "TEXT",
      VoiceId: "RAVEENA",
      ConfigurationSetName: "fogmode-voice-events",
      MaxPricePerMinute: "0.25",
      Context: {
        tripId: "trip_1",
        alertKey: "AT_RISK#54321",
        language: "en",
      },
    });

    const putItem = ddbMock.commandCalls(PutCommand)[0]?.args[0].input.Item;
    expect(putItem).toMatchObject({
      tripId: "trip_1",
      alertKey: "AT_RISK#54321",
      providerCallId: "voice-msg-en-1",
      status: "initiated",
      voiceId: "RAVEENA",
      language: "en",
    });
    expect(infoSpy).toHaveBeenCalledWith(
      "Voice call initiated",
      expect.objectContaining({
        tripId: "trip_1",
        alertKey: "AT_RISK#54321",
        providerCallId: "voice-msg-en-1",
        voiceId: "RAVEENA",
      }),
    );
    expect(metricSpy).toHaveBeenCalledWith("VoiceCallsInitiated", "Count", 1);
  });

  it("only ever sends a voice id SendVoiceMessage accepts, and says it can't speak Hindi", async () => {
    smsVoiceMock.on(SendVoiceMessageCommand).resolves({ MessageId: "voice-msg-hi-1" });
    const provider = new AwsEndUserMessagingVoiceProvider({
      client: new PinpointSMSVoiceV2Client({}),
      originationIdentity: "+12065550100",
      clock: () => NOW,
    });

    expect(provider.speaks("en")).toBe(true);
    expect(provider.speaks("hi")).toBe(false);
    await provider.placeCall(makeInput("hi"));
    const sendInput = smsVoiceMock.commandCalls(SendVoiceMessageCommand)[0]?.args[0].input;
    expect(Object.values(VoiceId)).toContain(sendInput?.VoiceId);
    for (const id of Object.values(POLLY_VOICE_IDS)) expect(Object.values(VoiceId)).toContain(id);
  });

  it("logs a clear error and skips when originationIdentity is missing", async () => {
    const errorSpy = vi.spyOn(logger, "error");
    const metricSpy = vi.spyOn(metrics, "addMetric");
    const store = new VoiceCallsStore(
      "voice-calls",
      DynamoDBDocumentClient.from(new DynamoDBClient({})),
    );
    const provider = new AwsEndUserMessagingVoiceProvider({
      client: new PinpointSMSVoiceV2Client({}),
      originationIdentity: "",
      store,
      clock: () => NOW,
    });

    const result = await provider.placeCall(makeInput("en"));

    expect(result.status).toBe("skipped");
    expect(result.providerCallId).toBeNull();
    expect(smsVoiceMock.commandCalls(SendVoiceMessageCommand)).toHaveLength(0);
    expect(errorSpy).toHaveBeenCalledWith(
      "Voice call skipped: missing voice origination number or configuration",
      expect.objectContaining({ tripId: "trip_1", alertKey: "AT_RISK#54321" }),
    );
    expect(metricSpy).toHaveBeenCalledWith("VoiceCallsSkipped", "Count", 1);
    expect(ddbMock.commandCalls(PutCommand)[0]?.args[0].input.Item).toMatchObject({
      tripId: "trip_1",
      alertKey: "AT_RISK#54321",
      status: "skipped",
      expiresAt: expect.any(Number), // no providerCallId: a null index key is rejected
    });
  });

  it("logs failure, records failed status in DynamoDB, and never throws when SendVoiceMessage fails", async () => {
    smsVoiceMock.on(SendVoiceMessageCommand).rejects(new Error("Sandbox restriction"));
    const errorSpy = vi.spyOn(logger, "error");
    const metricSpy = vi.spyOn(metrics, "addMetric");
    const store = new VoiceCallsStore(
      "voice-calls",
      DynamoDBDocumentClient.from(new DynamoDBClient({})),
    );
    const provider = new AwsEndUserMessagingVoiceProvider({
      client: new PinpointSMSVoiceV2Client({}),
      originationIdentity: "+12065550100",
      store,
      clock: () => NOW,
    });

    const result = await provider.placeCall(makeInput("en"));

    expect(result).toEqual({
      status: "failed",
      providerCallId: null,
      reason: "Sandbox restriction",
    });
    expect(errorSpy).toHaveBeenCalledWith(
      "Voice call failed",
      expect.objectContaining({
        tripId: "trip_1",
        alertKey: "AT_RISK#54321",
        reason: "Sandbox restriction",
      }),
    );
    expect(metricSpy).toHaveBeenCalledWith("VoiceCallsFailed", "Count", 1);
    expect(ddbMock.commandCalls(PutCommand)[0]?.args[0].input.Item).toMatchObject({
      tripId: "trip_1",
      alertKey: "AT_RISK#54321",
      status: "failed",
      expiresAt: expect.any(Number),
      reason: "Sandbox restriction",
    });
    // by-provider-call-id is keyed on it, so it must be absent rather than null.
    expect(ddbMock.commandCalls(PutCommand)[0]?.args[0].input.Item).not.toHaveProperty(
      "providerCallId",
    );
  });
});

describe("VoiceCallsStore.recordStatusEvent", () => {
  it.each([
    ["VOICE_ANSWERED", "answered", "VoiceCallAnswered"],
    ["VOICE_NO_ANSWER", "not_answered", "VoiceCallNotAnswered"],
    ["VOICE_BUSY", "not_answered", "VoiceCallNotAnswered"],
    ["VOICE_TTL_EXPIRED", "not_answered", "VoiceCallNotAnswered"],
    ["VOICE_FAILED", "failed", "VoiceCallFailed"],
  ] as const)(
    "records %s as %s in DynamoDB and CloudWatch",
    async (eventType, expectedStatus, expectedMetric) => {
      const metricSpy = vi.spyOn(metrics, "addMetric");
      const logSpy = vi.spyOn(logger, expectedStatus === "failed" ? "error" : "info");
      const store = new VoiceCallsStore(
        "voice-calls",
        DynamoDBDocumentClient.from(new DynamoDBClient({})),
      );

      const status = await store.recordStatusEvent({
        eventType,
        messageId: "voice-msg-1",
        eventTimestamp: NOW.getTime(),
        messageStatusDescription: `Status ${eventType}`,
        context: { tripId: "trip_1", alertKey: "AT_RISK#54321" },
      });

      expect(status).toBe(expectedStatus);
      const update = ddbMock.commandCalls(UpdateCommand)[0]?.args[0].input;
      expect(update?.Key).toEqual({ tripId: "trip_1", alertKey: "AT_RISK#54321" });
      expect(update?.ExpressionAttributeValues?.[":status"]).toBe(expectedStatus);
      expect(update?.ExpressionAttributeValues?.[":eventType"]).toBe(eventType);
      expect(metricSpy).toHaveBeenCalledWith(expectedMetric, "Count", 1);
      expect(logSpy).toHaveBeenCalledWith(
        "Voice call status event recorded",
        expect.objectContaining({
          tripId: "trip_1",
          alertKey: "AT_RISK#54321",
          providerCallId: "voice-msg-1",
          eventType,
          status: expectedStatus,
        }),
      );
    },
  );

  it("looks up the call by providerCallId index when context is missing", async () => {
    ddbMock.on(QueryCommand).resolves({
      Items: [{ tripId: "trip_9", alertKey: "LIKELY_MISSED#54329" }],
    });
    const store = new VoiceCallsStore(
      "voice-calls",
      DynamoDBDocumentClient.from(new DynamoDBClient({})),
    );

    const status = await store.recordStatusEvent({
      eventType: "VOICE_ANSWERED",
      messageId: "voice-msg-99",
      eventTimestamp: NOW.getTime(),
    });

    expect(status).toBe("answered");
    expect(ddbMock.commandCalls(QueryCommand)[0]?.args[0].input.IndexName).toBe(
      "by-provider-call-id",
    );
    expect(ddbMock.commandCalls(UpdateCommand)[0]?.args[0].input.Key).toEqual({
      tripId: "trip_9",
      alertKey: "LIKELY_MISSED#54329",
    });
  });
});

describe("MockCallProvider", () => {
  it("logs the call and never dials AWS", async () => {
    const infoSpy = vi.spyOn(logger, "info");
    const mock = new MockCallProvider();

    const result = await mock.placeCall(makeInput("hi"));

    expect(result.status).toBe("initiated");
    expect(result.providerCallId).toMatch(/^mock-call-/);
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]?.toNumber).toBe("+919876543210");
    expect(smsVoiceMock.commandCalls(SendVoiceMessageCommand)).toHaveLength(0);
    expect(infoSpy).toHaveBeenCalledWith(
      "Mock voice call placed",
      expect.objectContaining({
        tripId: "trip_1",
        alertKey: "AT_RISK#54321",
      }),
    );
  });
});
