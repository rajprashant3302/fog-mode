/** Settings for the ingest Lambdas, read from the environment that infra/terraform/modules/ingest sets. */

export const RAILRADAR_BASE_URL = "https://api.railradar.in/v1";

export interface Settings {
  stage: string;
  eventBusName: string;
  tripsTableName: string;
  trainRunsTableName: string;
  usersTableName?: string;
  /** SSM SecureString holding the session-signing key; only the trips API is given it. */
  jwtSecretParameter?: string;
  /** SSM SecureString holding the bot token; the trips API answers the bot's webhook with it. */
  telegramBotTokenParameter?: string;
  recordingsBucketName: string;
  railRadarApiKeyParameter: string;
  railRadarBaseUrl: string;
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

/** Read once per Lambda container. Throws naming the first missing variable. */
export function getSettings(): Settings {
  cached ??= {
    stage: required("STAGE"),
    eventBusName: required("EVENT_BUS_NAME"),
    tripsTableName: required("TRIPS_TABLE_NAME"),
    trainRunsTableName: required("TRAIN_RUNS_TABLE_NAME"),
    usersTableName: optional("USERS_TABLE_NAME"),
    jwtSecretParameter: optional("JWT_SECRET_PARAMETER"),
    telegramBotTokenParameter: optional("TELEGRAM_BOT_TOKEN_PARAMETER"),
    recordingsBucketName: required("RECORDINGS_BUCKET_NAME"),
    railRadarApiKeyParameter: required("RAILRADAR_API_KEY_PARAMETER"),
    railRadarBaseUrl: process.env.RAILRADAR_BASE_URL ?? RAILRADAR_BASE_URL,
  };
  return cached;
}
