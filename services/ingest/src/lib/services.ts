/** AWS clients and repositories, created once per Lambda container on first use. */
import { getParameter } from "@aws-lambda-powertools/parameters/ssm";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { S3Client } from "@aws-sdk/client-s3";
import { EventPublisher } from "../events/publisher";
import { RailRadarClient } from "../railradar/client";
import { createDocumentClient } from "../storage/dynamo";
import { RecordingsStore } from "../storage/recordings";
import { RouteStore } from "../storage/routes";
import { StationListStore } from "../storage/stations";
import { TrainRunsRepository } from "../storage/train-runs";
import { TripsRepository } from "../storage/trips";
import { UsersRepository } from "../storage/users";
import { getSettings } from "./config";
import { tracer } from "./observability";

export interface Services {
  trips: TripsRepository;
  runs: TrainRunsRepository;
  users?: UsersRepository;
  /** Read from SSM and cached for five minutes, like the RailRadar key. */
  jwtSecret?: () => Promise<string>;
  /** The Telegram bot token, read from SSM and cached for five minutes. */
  telegramBotToken?: () => Promise<string>;
  recordings: RecordingsStore;
  routes: RouteStore;
  stationLists: StationListStore;
  publisher: EventPublisher;
  /** The key is read from SSM and cached for five minutes. */
  railRadar: () => Promise<RailRadarClient>;
}

let services: Services | undefined;

async function readSecret(name: string): Promise<string> {
  const value = await getParameter(name, { decrypt: true, maxAge: 300 });
  if (!value) throw new Error(`SSM parameter ${name} is empty`);
  return value;
}

export function getServices(): Services {
  if (services) return services;
  const settings = getSettings();
  const db = createDocumentClient();
  const s3 = tracer.captureAWSv3Client(new S3Client({}));
  services = {
    trips: new TripsRepository(settings.tripsTableName, db),
    runs: new TrainRunsRepository(settings.trainRunsTableName, db),
    ...(settings.usersTableName ? { users: new UsersRepository(settings.usersTableName, db) } : {}),
    ...(settings.jwtSecretParameter
      ? { jwtSecret: () => readSecret(settings.jwtSecretParameter as string) }
      : {}),
    ...(settings.telegramBotTokenParameter
      ? { telegramBotToken: () => readSecret(settings.telegramBotTokenParameter as string) }
      : {}),
    recordings: new RecordingsStore(settings.recordingsBucketName, s3),
    routes: new RouteStore(settings.recordingsBucketName, s3),
    stationLists: new StationListStore(settings.recordingsBucketName, s3),
    publisher: new EventPublisher(
      settings.eventBusName,
      tracer.captureAWSv3Client(new EventBridgeClient({})),
    ),
    railRadar: () =>
      RailRadarClient.fromSsm(settings.railRadarApiKeyParameter, settings.railRadarBaseUrl),
  };
  return services;
}
