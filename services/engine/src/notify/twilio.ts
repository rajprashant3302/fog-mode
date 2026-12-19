/**
 * Outbound one-way voice call notifications via Twilio Programmable Voice (`Calls.json`)
 * with inline TwiML `<Say>` using Amazon Polly voices (`Polly.Raveena` for Indian English,
 * `Polly.Aditi` for Hindi).
 */
import { MetricUnit } from "@aws-lambda-powertools/metrics";
import type { CallLanguage } from "../alerts/messages";
import { toIstIso } from "../lib/clock";
import { logger, metrics } from "../lib/observability";
import type { VoiceCallsStore } from "../storage/voice-calls";
import { redactPhoneNumbers } from "./redact";
import type { CallProvider, PlaceCallInput, PlaceCallResult } from "./voice";

export const TWILIO_API_BASE = "https://api.twilio.com/2010-04-01";

export const TWILIO_POLLY_VOICES: Record<CallLanguage, string> = {
  en: "Polly.Raveena",
  hi: "Polly.Aditi",
};

export interface TwilioCallProviderConfig {
  accountSid?: string;
  authToken?: string;
  getAuthToken?: () => Promise<string | undefined>;
  fromNumber?: string;
  twimlUrl?: string;
  statusCallbackUrl?: string;
  fetchImpl?: typeof fetch;
  store?: Pick<VoiceCallsStore, "recordCallAttempt">;
  clock?: () => Date;
}

function buildTwimlBinUrl(baseUrl: string, text: string, voice: string, lang: string): string {
  const url = new URL(baseUrl);
  if (url.hostname === "twimlets.com") {
    url.searchParams.set("Message[0]", text);
    return url.toString();
  }
  url.searchParams.set("voice", voice);
  url.searchParams.set("lang", lang);
  url.searchParams.set("text", text);
  return url.toString();
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function buildTwiml(text: string, voice: string, pollyLanguageCode: string): string {
  return `<Response><Say voice="${escapeXml(voice)}" language="${escapeXml(pollyLanguageCode)}">${escapeXml(text)}</Say></Response>`;
}

export class TwilioCallProvider implements CallProvider {
  private readonly accountSid: string | undefined;
  private readonly authToken: string | undefined;
  private readonly getAuthToken: (() => Promise<string | undefined>) | undefined;
  private readonly fromNumber: string | undefined;
  private readonly twimlUrl: string | undefined;
  private readonly statusCallbackUrl: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly store: Pick<VoiceCallsStore, "recordCallAttempt"> | undefined;
  private readonly clock: () => Date;

  constructor(config: TwilioCallProviderConfig = {}) {
    this.accountSid = config.accountSid?.trim() || undefined;
    this.authToken = config.authToken?.trim() || undefined;
    this.getAuthToken = config.getAuthToken;
    this.fromNumber = config.fromNumber?.trim() || undefined;
    this.twimlUrl = config.twimlUrl?.trim() || undefined;
    this.statusCallbackUrl = config.statusCallbackUrl?.trim() || undefined;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.store = config.store;
    this.clock = config.clock ?? (() => new Date());
  }

  async placeCall(input: PlaceCallInput): Promise<PlaceCallResult> {
    const voice = TWILIO_POLLY_VOICES[input.context.language];
    const nowIso = toIstIso(this.clock());

    let authToken = this.authToken;
    if (!authToken && this.getAuthToken) {
      try {
        authToken = (await this.getAuthToken())?.trim() || undefined;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        logger.error("Voice call skipped: failed to read Twilio auth token", {
          tripId: input.tripId,
          alertKey: input.alertKey,
          reason,
        });
        metrics.addMetric("VoiceCallsSkipped", MetricUnit.Count, 1);
        return { status: "skipped", providerCallId: null, reason };
      }
    }

    if (!this.accountSid || !authToken || !this.fromNumber) {
      const reason = "Missing Twilio account SID, auth token, or caller number";
      logger.error("Voice call skipped: missing Twilio configuration", {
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
        voiceId: voice,
        reason,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      return { status: "skipped", providerCallId: null, reason };
    }

    const payloadParams: Record<string, string> = {
      To: input.toNumber,
      From: this.fromNumber,
      ...(this.twimlUrl
        ? {
            Url: buildTwimlBinUrl(
              this.twimlUrl,
              input.context.text,
              voice,
              input.context.pollyLanguageCode,
            ),
          }
        : {
            Twiml: buildTwiml(input.context.text, voice, input.context.pollyLanguageCode),
          }),
      ...(this.statusCallbackUrl ? { StatusCallback: this.statusCallbackUrl } : {}),
    };
    const body = new URLSearchParams(payloadParams);

    const credentials = Buffer.from(`${this.accountSid}:${authToken}`).toString("base64");

    try {
      const response = await this.fetchImpl(
        `${TWILIO_API_BASE}/Accounts/${encodeURIComponent(this.accountSid)}/Calls.json`,
        {
          method: "POST",
          headers: {
            authorization: `Basic ${credentials}`,
            "content-type": "application/x-www-form-urlencoded",
          },
          body: body.toString(),
          signal: AbortSignal.timeout(8000),
        },
      );

      if (!response.ok) {
        const detail = await readTwilioError(response);
        const reason = detail
          ? `Twilio answered HTTP ${response.status}: ${detail}`
          : `Twilio answered HTTP ${response.status}`;
        logger.error("Voice call failed", {
          provider: "twilio",
          tripId: input.tripId,
          alertKey: input.alertKey,
          voiceId: voice,
          language: input.context.language,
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
          voiceId: voice,
          reason,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        return { status: "failed", providerCallId: null, reason };
      }

      const payload = (await response.json()) as { sid?: string };
      const providerCallId = payload.sid ?? null;

      logger.info("Voice call initiated", {
        provider: "twilio",
        tripId: input.tripId,
        alertKey: input.alertKey,
        providerCallId,
        voiceId: voice,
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
        voiceId: voice,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      return { status: "initiated", providerCallId };
    } catch (error) {
      const reason = `Twilio unreachable: ${error instanceof Error ? error.name : "error"}`;
      logger.error("Voice call failed", {
        provider: "twilio",
        tripId: input.tripId,
        alertKey: input.alertKey,
        voiceId: voice,
        language: input.context.language,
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
        voiceId: voice,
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

async function readTwilioError(response: Response): Promise<string | undefined> {
  try {
    const parsed = (await response.json()) as { message?: unknown };
    return typeof parsed.message === "string" && parsed.message.trim() !== ""
      ? redactPhoneNumbers(parsed.message.trim())
      : undefined;
  } catch {
    return undefined;
  }
}
