// Local backend server backed by LocalStack (DynamoDB, S3, EventBridge, SNS) on :4566.
// Serves the real Trips API on http://localhost:3001 and invokes the real RiskEngine on every event.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { S3Client } from "@aws-sdk/client-s3";
import { SNSClient } from "@aws-sdk/client-sns";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { build } from "esbuild";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const dotEnvPath = path.join(root, ".env");
if (existsSync(dotEnvPath)) {
  for (const rawLine of readFileSync(dotEnvPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = value;
  }
}
const PORT = Number(process.env.LOCAL_BACKEND_PORT ?? "3001");
const LOCALSTACK_ENDPOINT = process.env.AWS_ENDPOINT_URL ?? "http://localhost:4566";
const REGION = "ap-south-1";
const CREDENTIALS = { accessKeyId: "test", secretAccessKey: "test" };

const BUS_NAME = "fogmode-dev";
const TRIPS_TABLE = "fogmode-dev-trips";
const RUNS_TABLE = "fogmode-dev-train-runs";
const BUCKET = "fogmode-dev-recordings-000000000000-ap-south-1";
const USER_ALERTS_TOPIC_ARN = "arn:aws:sns:ap-south-1:000000000000:fogmode-dev-user-alerts";

const cacheDir = path.join(root, "node_modules", ".cache");
mkdirSync(cacheDir, { recursive: true });
const bundlePath = path.join(cacheDir, "fogmode-local-bundle.mjs");
await build({
  stdin: {
    contents: `
      export { createRouter } from "./services/ingest/src/handlers/trips-api.ts";
      export { TripsService } from "./services/ingest/src/trips/service.ts";
      export { TripsRepository } from "./services/ingest/src/storage/trips.ts";
      export { TrainRunsRepository } from "./services/ingest/src/storage/train-runs.ts";
      export { RecordingsStore } from "./services/ingest/src/storage/recordings.ts";
      export { RouteStore } from "./services/ingest/src/storage/routes.ts";
      export { EventPublisher as IngestEventPublisher } from "./services/ingest/src/events/publisher.ts";
      export { RailRadarClient } from "./services/ingest/src/railradar/client.ts";
      export { processIngestEvent } from "./services/engine/src/handlers/risk-engine.ts";
      export { TripsStore } from "./services/engine/src/storage/trips.ts";
      export { TrainRunsReader } from "./services/engine/src/storage/train-runs.ts";
      export { EventPublisher as EngineEventPublisher } from "./services/engine/src/events/publisher.ts";
      export { UserAlerts } from "./services/engine/src/notify/sns.ts";
      export { EVENT_SOURCE } from "./contracts/src/index.ts";
    `,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  outfile: bundlePath,
  platform: "node",
  target: "node22",
  format: "esm",
  packages: "external",
  logLevel: "warning",
});

const mod = await import(`${pathToFileURL(bundlePath).href}?t=${Date.now()}`);

const awsConfig = { region: REGION, endpoint: LOCALSTACK_ENDPOINT, credentials: CREDENTIALS };
const db = DynamoDBDocumentClient.from(new DynamoDBClient(awsConfig));
const s3 = new S3Client({ ...awsConfig, forcePathStyle: true });
const eb = new EventBridgeClient(awsConfig);
const sns = new SNSClient(awsConfig);

const engineDeps = {
  trips: new mod.TripsStore(TRIPS_TABLE, db),
  trainRuns: new mod.TrainRunsReader(RUNS_TABLE, db),
  publisher: new mod.EngineEventPublisher(BUS_NAME, eb),
  alerts: new mod.UserAlerts(USER_ALERTS_TOPIC_ARN, sns),
};

const rawIngestPublisher = new mod.IngestEventPublisher(BUS_NAME, eb);
const dispatchPublisher = {
  async publish(detailType, details) {
    await rawIngestPublisher.publish(detailType, details);
    for (const detail of details) {
      await mod.processIngestEvent(
        {
          version: "0",
          id: `local-${Date.now()}`,
          "detail-type": detailType,
          source: mod.EVENT_SOURCE.ingest,
          account: "000000000000",
          time: detail.now ?? new Date().toISOString(),
          region: REGION,
          resources: [],
          detail,
        },
        engineDeps,
      );
    }
  },
};

function makeSimulatedRailRadarClient() {
  console.log("[local-backend] No RAILRADAR_API_KEY set: using simulated RailRadar responses.");
  return {
    async getLive(trainNumber, startDate) {
      const date = startDate ?? new Date().toISOString().slice(0, 10);
      const isSecond = Number(trainNumber.replace(/\D/g, "")) % 2 === 0;
      return {
        success: true,
        data: {
          trainNumber,
          startDate: date,
          lastUpdatedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
          status: "running",
          delayMinutes: isSecond ? 5 : 42,
          currentLocation: { stationCode: "STN1", sequence: 2, status: "at-station" },
          route: [
            {
              sequence: 1,
              stationCode: "ORG",
              isHalt: true,
              status: "departed",
              scheduledArrival: `${date}T17:00:00+05:30`,
              scheduledDeparture: `${date}T17:10:00+05:30`,
              arrivalDay: 1,
              departureDay: 1,
              platform: "1",
            },
            {
              sequence: 2,
              stationCode: "NDLS",
              isHalt: true,
              status: "departed",
              scheduledArrival: `${date}T17:20:00+05:30`,
              scheduledDeparture: `${date}T17:30:00+05:30`,
              arrivalDay: 1,
              departureDay: 1,
              platform: "3",
            },
            {
              sequence: 3,
              stationCode: "STN1",
              isHalt: true,
              status: "departed",
              scheduledArrival: `${date}T19:50:00+05:30`,
              scheduledDeparture: `${date}T19:55:00+05:30`,
              arrivalDay: 1,
              departureDay: 1,
              platform: "2",
            },
            {
              sequence: 4,
              stationCode: "CNB",
              isHalt: true,
              status: "upcoming",
              scheduledArrival: isSecond ? `${date}T22:25:00+05:30` : `${date}T22:00:00+05:30`,
              scheduledDeparture: isSecond ? `${date}T22:35:00+05:30` : `${date}T22:10:00+05:30`,
              arrivalDay: 1,
              departureDay: 1,
              platform: isSecond ? "4" : "1",
            },
            {
              sequence: 5,
              stationCode: "CHG",
              isHalt: true,
              status: "upcoming",
              scheduledArrival: isSecond ? `${date}T22:30:00+05:30` : `${date}T22:05:00+05:30`,
              scheduledDeparture: isSecond ? `${date}T22:40:00+05:30` : `${date}T22:15:00+05:30`,
              arrivalDay: 1,
              departureDay: 1,
              platform: isSecond ? "4" : "1",
            },
            {
              sequence: 6,
              stationCode: "GKP",
              isHalt: true,
              status: "upcoming",
              scheduledArrival: `${date}T23:55:00+05:30`,
              scheduledDeparture: `${date}T23:59:00+05:30`,
              arrivalDay: 1,
              departureDay: 1,
              platform: "2",
            },
            {
              sequence: 7,
              stationCode: "HOME",
              isHalt: true,
              status: "upcoming",
              scheduledArrival: `${date}T23:58:00+05:30`,
              scheduledDeparture: `${date}T23:59:00+05:30`,
              arrivalDay: 1,
              departureDay: 1,
              platform: "2",
            },
          ],
          exceptions: [],
        },
      };
    },
    async getDelayProfile() {
      return { success: true, data: { stations: [] } };
    },
    async getCoachPosition() {
      return { success: true, data: { coaches: [] } };
    },
    async getTrainsBetween(_from, _to, date) {
      return {
        success: true,
        data: {
          trains: [
            {
              train: { number: "54321" },
              from: { departure: "23:40", day: 1 },
              to: { arrival: "03:15", day: 2 },
            },
            {
              train: { number: "54329" },
              from: { departure: "23:58", day: 1 },
              to: { arrival: "03:45", day: 2 },
            },
          ],
          date,
        },
      };
    },
  };
}

const railRadarFactory = async () => {
  if (process.env.RAILRADAR_API_KEY) {
    const baseUrl = process.env.RAILRADAR_BASE_URL || "https://api.railradar.in/v1";
    console.log(`[local-backend] Using REAL RailRadar API: ${baseUrl}`);
    return new mod.RailRadarClient({
      apiKey: process.env.RAILRADAR_API_KEY,
      baseUrl,
    });
  }
  return makeSimulatedRailRadarClient();
};

const tripsService = new mod.TripsService({
  trips: new mod.TripsRepository(TRIPS_TABLE, db),
  runs: new mod.TrainRunsRepository(RUNS_TABLE, db),
  recordings: new mod.RecordingsStore(BUCKET, s3),
  routes: new mod.RouteStore(BUCKET, s3),
  publisher: dispatchPublisher,
  railRadar: railRadarFactory,
});

const routeHandler = mod.createRouter(() => tripsService);

function matchRouteKey(method, pathname) {
  if (method === "POST" && pathname === "/trips") return { routeKey: "POST /trips", params: {} };
  const locMatch = pathname.match(/^\/trips\/([^/]+)\/location$/);
  if (method === "POST" && locMatch) {
    return {
      routeKey: "POST /trips/{tripId}/location",
      params: { tripId: decodeURIComponent(locMatch[1]) },
    };
  }
  const tripMatch = pathname.match(/^\/trips\/([^/]+)$/);
  if (tripMatch && (method === "GET" || method === "DELETE")) {
    return {
      routeKey: `${method} /trips/{tripId}`,
      params: { tripId: decodeURIComponent(tripMatch[1]) },
    };
  }
  return { routeKey: `${method} ${pathname}`, params: {} };
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString("utf8");
  const { routeKey, params } = matchRouteKey(req.method ?? "GET", url.pathname);

  const result = await routeHandler({
    version: "2.0",
    routeKey,
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    headers: req.headers,
    pathParameters: params,
    body: body || undefined,
    isBase64Encoded: false,
  });

  res.writeHead(result.statusCode ?? 200, {
    "content-type": "application/json",
    "Access-Control-Allow-Origin": "*",
    ...result.headers,
  });
  res.end(result.body ?? "");
});

server.listen(PORT, () => {
  console.log(`Fog Mode local backend listening on http://localhost:${PORT}`);
  console.log(`Using LocalStack AWS endpoint: ${LOCALSTACK_ENDPOINT}`);
});
