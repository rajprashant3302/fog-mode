/**
 * Outbound one-way voice call notifications via AWS End User Messaging SMS and Voice v2
 * (`SendVoiceMessage`) powered by Amazon Polly.
 *
 * Polly voices:
 * - Indian English (`en-IN`): `RAVEENA` (Standard Indian English voice, supported in both Amazon
 *   Polly and the `SendVoiceMessage` `VoiceId` enum).
 * - Hindi: none. `SendVoiceMessage` accepts only its `VoiceId` enum, which has no Hindi voice
 *   (Polly's ADITI and KAJAL are not in it), so this provider speaks only English and Hindi
 *   passengers get the English call. Twilio speaks Hindi through Polly.Aditi.
 */
import { MetricUnit } from "@aws-lambda-powertools/metrics";
import {
  PinpointSMSVoiceV2Client,
  SendVoiceMessageCommand,
  VoiceId,
} from "@aws-sdk/client-pinpoint-sms-voice-v2";
import type { AlertState } from "@fogmode/contracts";
import type { CallLanguage, PollyLanguageCode } from "../alerts/messages";
import { toIstIso } from "../lib/clock";
import { logger, metrics } from "../lib/observability";
import type { VoiceCallStatus, VoiceCallsStore } from "../storage/voice-calls";
import { redactPhoneNumbers } from "./redact";
import { TwilioCallProvider, type TwilioCallProviderConfig } from "./twilio";

export const POLLY_VOICE_IDS: Partial<Record<CallLanguage, VoiceId>> = {
  en: VoiceId.RAVEENA,
};

export interface CallContext {
  text: string;
  language: CallLanguage;
  pollyLanguageCode: PollyLanguageCode;
  state?: AlertState;
  recommendedTrain?: string | null;
}

export interface PlaceCallInput {
  tripId: string;
  toNumber: string;
  alertKey: string;
  context: CallContext;
}

export interface PlaceCallResult {
  status: VoiceCallStatus;
  providerCallId: string | null;
  reason?: string;
}

export interface CallProvider {
  placeCall(input: PlaceCallInput): Promise<PlaceCallResult>;
  /** Whether it can speak this language; the call is in English when it can't. Default: yes. */
  speaks?(language: CallLanguage): boolean;
}

export interface AwsVoiceProviderConfig {
  client?: PinpointSMSVoiceV2Client;
  originationIdentity?: string;
  configurationSetName?: string;
  maxPricePerMinute?: string;
  voiceIds?: Partial<Record<CallLanguage, VoiceId>>;
  store?: Pick<VoiceCallsStore, "recordCallAttempt">;
  clock?: () => Date;
}

export class AwsEndUserMessagingVoiceProvider implements CallProvider {
  private readonly client: PinpointSMSVoiceV2Client;
  private readonly originationIdentity: string | undefined;
  private readonly configurationSetName: string | undefined;
  private readonly maxPricePerMinute: string | undefined;
  private readonly voiceIds: Partial<Record<CallLanguage, VoiceId>>;
  private readonly store: Pick<VoiceCallsStore, "recordCallAttempt"> | undefined;
  private readonly clock: () => Date;

  constructor(config: AwsVoiceProviderConfig = {}) {
    this.client = config.client ?? new PinpointSMSVoiceV2Client({});
    this.originationIdentity = config.originationIdentity?.trim() || undefined;
    this.configurationSetName = config.configurationSetName?.trim() || undefined;
    this.maxPricePerMinute = config.maxPricePerMinute?.trim() || undefined;
    this.voiceIds = config.voiceIds ?? {};
    this.store = config.store;
    this.clock = config.clock ?? (() => new Date());
  }

  speaks(language: CallLanguage): boolean {
    return (this.voiceIds[language] ?? POLLY_VOICE_IDS[language]) !== undefined;
  }

  async placeCall(input: PlaceCallInput): Promise<PlaceCallResult> {
    const voiceId =
      this.voiceIds[input.context.language] ??
      POLLY_VOICE_IDS[input.context.language] ??
      VoiceId.RAVEENA;
    const nowIso = toIstIso(this.clock());

    if (!this.originationIdentity) {
      const reason = "Missing voice origination identity configuration";
      logger.error("Voice call skipped: missing voice origination number or configuration", {
        tripId: input.tripId,
        alertKey: input.alertKey,
      });
      metrics.addMetric("VoiceCallsSkipped", MetricUnit.Count, 1);
      await this.safeRecordAttempt({
        tripId: input.tripId,
        alertKey: input.alertKey,
        providerCallId: null,
        status: "skipped",
        toNumber: input.toNumber,
        language: input.context.language,
        voiceId,
        reason,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      return { status: "skipped", providerCallId: null, reason };
    }

    if (!input.toNumber.trim() || !input.context.text.trim()) {
      const reason = "Missing destination number or call text";
      logger.error("Voice call skipped: missing call input", {
        tripId: input.tripId,
        alertKey: input.alertKey,
      });
      metrics.addMetric("VoiceCallsSkipped", MetricUnit.Count, 1);
      return { status: "skipped", providerCallId: null, reason };
    }

    try {
      const response = await this.client.send(
        new SendVoiceMessageCommand({
          DestinationPhoneNumber: input.toNumber,
          OriginationIdentity: this.originationIdentity,
          MessageBody: input.context.text,
          MessageBodyTextType: "TEXT",
          VoiceId: voiceId,
          ...(this.configurationSetName ? { ConfigurationSetName: this.configurationSetName } : {}),
          ...(this.maxPricePerMinute ? { MaxPricePerMinute: this.maxPricePerMinute } : {}),
          Context: {
            tripId: input.tripId,
            alertKey: input.alertKey,
            language: input.context.language,
          },
        }),
      );

      const providerCallId = response.MessageId ?? null;
      logger.info("Voice call initiated", {
        tripId: input.tripId,
        alertKey: input.alertKey,
        providerCallId,
        voiceId,
        language: input.context.language,
      });
      metrics.addMetric("VoiceCallsInitiated", MetricUnit.Count, 1);

      await this.safeRecordAttempt({
        tripId: input.tripId,
        alertKey: input.alertKey,
        providerCallId,
        status: "initiated",
        toNumber: input.toNumber,
        language: input.context.language,
        voiceId,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      return { status: "initiated", providerCallId };
    } catch (error) {
      const reason = redactPhoneNumbers(error instanceof Error ? error.message : String(error));
      logger.error("Voice call failed", {
        tripId: input.tripId,
        alertKey: input.alertKey,
        voiceId,
        language: input.context.language,
        errorName: error instanceof Error ? error.name : "UnknownError",
        reason,
      });
      metrics.addMetric("VoiceCallsFailed", MetricUnit.Count, 1);

      await this.safeRecordAttempt({
        tripId: input.tripId,
        alertKey: input.alertKey,
        providerCallId: null,
        status: "failed",
        toNumber: input.toNumber,
        language: input.context.language,
        voiceId,
        reason,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      return { status: "failed", providerCallId: null, reason };
    }
  }

  private async safeRecordAttempt(
    attempt: Parameters<VoiceCallsStore["recordCallAttempt"]>[0],
  ): Promise<void> {
    if (!this.store) return;
    try {
      await this.store.recordCallAttempt(attempt);
    } catch (error) {
      logger.error("Failed to persist voice call record to DynamoDB", {
        tripId: attempt.tripId,
        alertKey: attempt.alertKey,
        providerCallId: attempt.providerCallId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export type VoiceProviderKind = "aws" | "twilio";

export interface DefaultCallProviderConfig extends AwsVoiceProviderConfig {
  voiceProvider?: VoiceProviderKind;
  twilio?: TwilioCallProviderConfig;
}

/**
 * Default runtime call provider: selects Twilio when `voiceProvider === "twilio"` (or when
 * Twilio credentials are configured and `voiceProvider !== "aws"`), otherwise AWS End User
 * Messaging Voice. Never returns the mock.
 */
export function createDefaultCallProvider(config: DefaultCallProviderConfig = {}): CallProvider {
  const useTwilio =
    config.voiceProvider === "twilio" ||
    (config.voiceProvider !== "aws" && Boolean(config.twilio?.accountSid?.trim()));
  if (useTwilio) {
    return new TwilioCallProvider({
      store: config.store,
      clock: config.clock,
      ...config.twilio,
    });
  }
  return new AwsEndUserMessagingVoiceProvider(config);
}

/**
 * Unit-test-only call provider. Logs the call attempt and records it in memory without dialing.
 */
export class MockCallProvider implements CallProvider {
  readonly calls: PlaceCallInput[] = [];
  private sequence = 0;

  constructor(private readonly resultStatus: VoiceCallStatus = "initiated") {}

  async placeCall(input: PlaceCallInput): Promise<PlaceCallResult> {
    this.sequence += 1;
    this.calls.push(input);
    const providerCallId =
      this.resultStatus === "failed" || this.resultStatus === "skipped"
        ? null
        : `mock-call-${this.sequence}`;

    logger.info("Mock voice call placed", {
      tripId: input.tripId,
      alertKey: input.alertKey,
      providerCallId,
      language: input.context.language,
      status: this.resultStatus,
    });

    return {
      status: this.resultStatus,
      providerCallId,
    };
  }
}
