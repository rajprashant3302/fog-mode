/** Settings for the engine Lambdas, read from the environment that infra/terraform/modules/engine sets. */
import { VoiceId } from "@aws-sdk/client-pinpoint-sms-voice-v2";

export interface Settings {
  stage: string;
  eventBusName: string;
  tripsTableName: string;
  trainRunsTableName: string;
  userAlertsTopicArn: string;
  telegramBotTokenParameter: string;
  voiceCallsTableName?: string;
  voiceOriginationIdentity?: string;
  voiceConfigurationSetName?: string;
  voiceMaxPricePerMinute?: string;
  voiceIdEn?: VoiceId;
  voiceIdHi?: VoiceId;
  voiceAllowedNumbers: string[];
  voiceProvider?: "aws" | "twilio";
  twilioAccountSid?: string;
  twilioAuthToken?: string;
  twilioAuthTokenParameter?: string;
  twilioFromNumber?: string;
  twilioTwimlUrl?: string;
}

let cached: Settings | undefined;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

/** SendVoiceMessage rejects any other id, so a typo fails at start-up, not on every call. */
function optionalVoiceId(name: string): VoiceId | undefined {
  const value = optional(name)?.toUpperCase();
  if (value === undefined) return undefined;
  if (!(Object.values(VoiceId) as string[]).includes(value)) {
    throw new Error(`${name} must be a SendVoiceMessage voice id such as RAVEENA, not ${value}`);
  }
  return value as VoiceId;
}

function optionalList(name: string): string[] {
  const raw = optional(name);
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Read once per Lambda container. Throws naming the first missing variable. */
export function getSettings(): Settings {
  cached ??= {
    stage: required("STAGE"),
    eventBusName: required("EVENT_BUS_NAME"),
    tripsTableName: required("TRIPS_TABLE_NAME"),
    trainRunsTableName: required("TRAIN_RUNS_TABLE_NAME"),
    userAlertsTopicArn: required("USER_ALERTS_TOPIC_ARN"),
    telegramBotTokenParameter: required("TELEGRAM_BOT_TOKEN_PARAMETER"),
    voiceCallsTableName: optional("VOICE_CALLS_TABLE_NAME"),
    voiceOriginationIdentity: optional("VOICE_ORIGINATION_IDENTITY"),
    voiceConfigurationSetName: optional("VOICE_CONFIGURATION_SET_NAME"),
    voiceMaxPricePerMinute: optional("VOICE_MAX_PRICE_PER_MINUTE"),
    voiceIdEn: optionalVoiceId("VOICE_ID_EN"),
    voiceIdHi: optionalVoiceId("VOICE_ID_HI"),
    voiceAllowedNumbers: optionalList("VOICE_ALLOWED_NUMBERS"),
    voiceProvider: parseVoiceProvider(optional("VOICE_PROVIDER")),
    twilioAccountSid: optional("TWILIO_ACCOUNT_SID"),
    twilioAuthToken: optional("TWILIO_AUTH_TOKEN"),
    twilioAuthTokenParameter: optional("TWILIO_AUTH_TOKEN_PARAMETER"),
    twilioFromNumber: optional("TWILIO_FROM_NUMBER"),
    twilioTwimlUrl: optional("TWILIO_TWIML_URL"),
  };
  return cached;
}

function parseVoiceProvider(value: string | undefined): "aws" | "twilio" | undefined {
  if (value === "aws" || value === "twilio") return value;
  return undefined;
}
