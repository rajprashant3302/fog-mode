/** Settings for the engine Lambdas, read from the environment that infra/terraform/modules/engine sets. */

export interface Settings {
  stage: string;
  eventBusName: string;
  tripsTableName: string;
  trainRunsTableName: string;
  userAlertsTopicArn: string;
  telegramBotTokenParameter: string;
}

let cached: Settings | undefined;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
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
  };
  return cached;
}
