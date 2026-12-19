// Local backend server for testing Fog Mode end-to-end in the browser.
// Uses pure in-memory stores by default (no Docker/LocalStack needed), or LocalStack on :4566
// when USE_LOCALSTACK=true. Serves Trips API + /stations on http://localhost:3001 and invokes
// the real RiskEngine + fanOutAlerts (including Twilio/AWS voice call) on every event.

import { randomBytes } from "node:crypto";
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

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  for (const rawLine of readFileSync(filePath, "utf8").split(/\r?\n/)) {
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

loadEnvFile(path.join(root, ".env.local"));
loadEnvFile(path.join(root, ".env"));

const PORT = Number(process.env.LOCAL_BACKEND_PORT ?? "3001");
const USE_LOCALSTACK = process.env.USE_LOCALSTACK === "true";
const LOCALSTACK_ENDPOINT = process.env.AWS_ENDPOINT_URL ?? "http://localhost:4566";
const REGION = "ap-south-1";
const CREDENTIALS = { accessKeyId: "test", secretAccessKey: "test" };

const BUS_NAME = "fogmode-dev";
const TRIPS_TABLE = "fogmode-dev-trips";
const RUNS_TABLE = "fogmode-dev-train-runs";
const USERS_TABLE = "fogmode-dev-users";
const VOICE_CALLS_TABLE = "fogmode-dev-voice-calls";
const BUCKET = "fogmode-dev-recordings-000000000000-ap-south-1";
const USER_ALERTS_TOPIC_ARN = "arn:aws:sns:ap-south-1:000000000000:fogmode-dev-user-alerts";

const cacheDir = path.join(root, "node_modules", ".cache");
mkdirSync(cacheDir, { recursive: true });
const bundlePath = path.join(cacheDir, "fogmode-local-bundle.cjs");
await build({
  stdin: {
    contents: `
      export { createRouter } from "./services/ingest/src/handlers/trips-api.ts";
      export { AuthService } from "./services/ingest/src/auth/service.ts";
      export { parseCreateTripRequest } from "./services/ingest/src/trips/validation.ts";
      export { TripsService } from "./services/ingest/src/trips/service.ts";
      export { StationDirectory } from "./services/ingest/src/stations/directory.ts";
      export { TripsRepository } from "./services/ingest/src/storage/trips.ts";
      export { TrainRunsRepository } from "./services/ingest/src/storage/train-runs.ts";
      export { UsersRepository } from "./services/ingest/src/storage/users.ts";
      export { RecordingsStore } from "./services/ingest/src/storage/recordings.ts";
      export { RouteStore } from "./services/ingest/src/storage/routes.ts";
      export { EventPublisher as IngestEventPublisher } from "./services/ingest/src/events/publisher.ts";
      export { RailRadarClient } from "./services/ingest/src/railradar/client.ts";
      export { processIngestEvent } from "./services/engine/src/handlers/risk-engine.ts";
      export { TripsStore } from "./services/engine/src/storage/trips.ts";
      export { TrainRunsReader } from "./services/engine/src/storage/train-runs.ts";
      export { VoiceCallsStore } from "./services/engine/src/storage/voice-calls.ts";
      export { EventPublisher as EngineEventPublisher } from "./services/engine/src/events/publisher.ts";
      export { UserAlerts } from "./services/engine/src/notify/sns.ts";
      export { createDefaultCallProvider, MockCallProvider } from "./services/engine/src/notify/voice.ts";
      export { EVENT_SOURCE } from "./contracts/src/index.ts";
    `,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  outfile: bundlePath,
  platform: "node",
  target: "node22",
  format: "cjs",
  external: ["@aws-sdk/*"],
  logLevel: "warning",
});

const mod = (await import(`${pathToFileURL(bundlePath).href}?t=${Date.now()}`)).default;

function makeInMemoryInfra() {
  const tripsMap = new Map();
  const runsMap = new Map();
  const usersMap = new Map();
  const watchesMap = new Map();
  const routesMap = new Map();
  const voiceCallsList = [];
  let savedStations = null;

  const tripsRepo = {
    async create(trip, ownerKeyHash) {
      if (tripsMap.has(trip.tripId)) throw new Error(`Duplicate tripId ${trip.tripId}`);
      tripsMap.set(trip.tripId, structuredClone({ ...trip, ownerKeyHash }));
    },
    async get(tripId) {
      const item = tripsMap.get(tripId);
      if (!item) return undefined;
      const { ownerKeyHash: _h, ...trip } = item;
      return structuredClone(trip);
    },
    async getOwned(tripId) {
      const item = tripsMap.get(tripId);
      if (!item) return undefined;
      const { ownerKeyHash, ...trip } = item;
      return { trip: structuredClone(trip), ownerKeyHash: ownerKeyHash ?? null };
    },
    async delete(tripId) {
      return tripsMap.delete(tripId);
    },
  };

  const tripsStore = {
    async get(tripId) {
      return tripsRepo.get(tripId);
    },
    async writeVerdict(tripId, write) {
      const item = tripsMap.get(tripId);
      if (!item) return false;
      if (item.pushCount !== write.expectedPushCount) return false;
      if ((item.alertState ?? null) !== write.expectedAlertState) return false;
      if ((item.verdict?.updatedAt ?? null) !== write.expectedUpdatedAt) return false;
      item.verdict = structuredClone(write.verdict);
      item.alertState = write.alertState;
      item.pushCount = write.pushCount;
      return true;
    },
  };

  const runsRepo = {
    async getState(runId) {
      const state = runsMap.get(runId);
      return state ? structuredClone(state) : undefined;
    },
    async createState(state) {
      if (runsMap.has(state.runId)) return false;
      runsMap.set(state.runId, { ...structuredClone(state), watchVersion: 1 });
      return true;
    },
    async updateState(runId, changes) {
      const current = runsMap.get(runId);
      if (current) runsMap.set(runId, { ...current, ...structuredClone(changes) });
    },
    async watch(runId, changes, focusTimes) {
      const current = runsMap.get(runId);
      if (!current) return;
      runsMap.set(runId, {
        ...current,
        ...structuredClone(changes),
        focusTimes: [...(current.focusTimes ?? []), ...focusTimes],
        watchVersion: (current.watchVersion ?? 0) + 1,
      });
    },
    async stopPolling(runId, seenVersion) {
      const current = runsMap.get(runId);
      if (!current || current.watchVersion !== seenVersion) return false;
      delete current.pollStatus;
      delete current.nextPollAt;
      return true;
    },
    async addWatch(runId, tripId) {
      const watchers = watchesMap.get(runId) ?? new Set();
      watchers.add(tripId);
      watchesMap.set(runId, watchers);
    },
    async removeWatch(runId, tripId) {
      watchesMap.get(runId)?.delete(tripId);
    },
    async watcherTripIds(runId) {
      return [...(watchesMap.get(runId) ?? [])];
    },
  };

  const voiceCallsStore = {
    async listCallsForTrip(tripId) {
      return voiceCallsList.filter((c) => c.tripId === tripId);
    },
    async recordCallAttempt(attempt) {
      voiceCallsList.push({
        ...attempt,
        lastEventType: null,
        statusEvents: [],
      });
    },
  };

  const stationListsStore = {
    async get() {
      if (savedStations) return savedStations;
      const raw = JSON.parse(readFileSync(path.join(root, "web/src/data/stations.json"), "utf8"));
      savedStations = {
        fetchedAt: new Date().toISOString(),
        stations: raw.map(([code, name]) => ({ code, name })),
      };
      return savedStations;
    },
    async put(list) {
      savedStations = list;
    },
  };

  const usersRepo = {
    async create(user) {
      for (const existing of usersMap.values()) {
        if (existing.email === user.email) {
          throw new Error(`Email ${user.email} already exists`);
        }
      }
      usersMap.set(user.userId, structuredClone(user));
    },
    async get(userId) {
      const user = usersMap.get(userId);
      return user ? structuredClone(user) : undefined;
    },
    async getByEmail(email) {
      const target = email.trim().toLowerCase();
      for (const user of usersMap.values()) {
        if (user.email === target) return structuredClone(user);
      }
      return undefined;
    },
  };

  return {
    tripsRepo,
    tripsStore,
    runsRepo,
    usersRepo,
    runsReader: runsRepo,
    recordings: { async put() {} },
    routes: {
      async get(trainNumber) {
        return routesMap.get(trainNumber) ?? [];
      },
      async put(trainNumber, route) {
        routesMap.set(trainNumber, route);
      },
    },
    stationListsStore,
    voiceCallsStore,
    ingestPublisher: { async publish() {} },
    enginePublisher: {
      async publish(detailType, details) {
        for (const detail of details) {
          console.log(`[engine-event] ${detailType}:`, {
            tripId: detail.tripId,
            state: detail.state,
            station: detail.station,
            missProbability: detail.missProbability,
            recommendedTrain: detail.recommendedTrain,
            push: detail.push,
          });
        }
      },
    },
    alerts: {
      async subscribeEmail(email) {
        console.log(`[local-alerts] SNS subscribeEmail: ${email}`);
      },
      async publish(alert) {
        console.log(`[local-alerts] ${alert.channel}: ${alert.subject} | ${alert.text}`);
        return `local-${alert.channel}-${Date.now()}`;
      },
    },
  };
}

function makeInfra() {
  if (!USE_LOCALSTACK) {
    console.log(
      "[local-backend] Running with in-memory AWS emulation (set USE_LOCALSTACK=true for :4566).",
    );
    return makeInMemoryInfra();
  }
  const awsConfig = { region: REGION, endpoint: LOCALSTACK_ENDPOINT, credentials: CREDENTIALS };
  const db = DynamoDBDocumentClient.from(new DynamoDBClient(awsConfig));
  const s3 = new S3Client({ ...awsConfig, forcePathStyle: true });
  const eb = new EventBridgeClient(awsConfig);
  const sns = new SNSClient(awsConfig);
  return {
    tripsRepo: new mod.TripsRepository(TRIPS_TABLE, db),
    tripsStore: new mod.TripsStore(TRIPS_TABLE, db),
    runsRepo: new mod.TrainRunsRepository(RUNS_TABLE, db),
    usersRepo: new mod.UsersRepository(USERS_TABLE, db),
    runsReader: new mod.TrainRunsReader(RUNS_TABLE, db),
    recordings: new mod.RecordingsStore(BUCKET, s3),
    routes: new mod.RouteStore(BUCKET, s3),
    stationListsStore: makeInMemoryInfra().stationListsStore,
    voiceCallsStore: new mod.VoiceCallsStore(VOICE_CALLS_TABLE, db),
    ingestPublisher: new mod.IngestEventPublisher(BUS_NAME, eb),
    enginePublisher: new mod.EngineEventPublisher(BUS_NAME, eb),
    alerts: new mod.UserAlerts(USER_ALERTS_TOPIC_ARN, sns),
  };
}

const infra = makeInfra();
const allowedNumbers = (process.env.VOICE_ALLOWED_NUMBERS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const hasTwilio = Boolean(
  process.env.TWILIO_ACCOUNT_SID?.trim() &&
    process.env.TWILIO_AUTH_TOKEN?.trim() &&
    process.env.TWILIO_FROM_NUMBER?.trim(),
);
const hasAwsVoice = Boolean(process.env.VOICE_ORIGINATION_IDENTITY?.trim());

const callProvider =
  hasTwilio || hasAwsVoice
    ? mod.createDefaultCallProvider({
        voiceProvider:
          process.env.VOICE_PROVIDER === "aws" ? "aws" : hasTwilio ? "twilio" : undefined,
        originationIdentity: process.env.VOICE_ORIGINATION_IDENTITY,
        configurationSetName: process.env.VOICE_CONFIGURATION_SET_NAME,
        twilio: {
          accountSid: process.env.TWILIO_ACCOUNT_SID,
          authToken: process.env.TWILIO_AUTH_TOKEN,
          fromNumber: process.env.TWILIO_FROM_NUMBER,
          twimlUrl: process.env.TWILIO_TWIML_URL,
        },
        store: infra.voiceCallsStore,
      })
    : new mod.MockCallProvider();

console.log(
  `[local-backend] Voice provider: ${
    hasTwilio
      ? `TwilioCallProvider (from ${process.env.TWILIO_FROM_NUMBER}, allow-list: ${allowedNumbers.join(", ") || "EMPTY — set VOICE_ALLOWED_NUMBERS"})`
      : hasAwsVoice
        ? `AwsEndUserMessagingVoiceProvider`
        : "MockCallProvider (logs calls locally; set TWILIO_* in .env.local for live calls)"
  }`,
);

const engineDeps = {
  trips: infra.tripsStore,
  trainRuns: infra.runsReader,
  publisher: infra.enginePublisher,
  alerts: infra.alerts,
  callProvider,
  voiceCalls: infra.voiceCallsStore,
  stage: "dev",
  voiceAllowedNumbers: allowedNumbers,
};

const dispatchPublisher = {
  async publish(detailType, details) {
    await infra.ingestPublisher.publish(detailType, details);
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

function toIstIsoAt(ms) {
  const ist = new Date(ms + 330 * 60_000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(ist.getUTCDate()).padStart(2, "0");
  const hh = String(ist.getUTCHours()).padStart(2, "0");
  const mi = String(ist.getUTCMinutes()).padStart(2, "0");
  return {
    iso: `${yyyy}-${mm}-${dd}T${hh}:${mi}:00+05:30`,
    date: `${yyyy}-${mm}-${dd}`,
    hhmm: `${hh}:${mi}`,
  };
}

let activeRequestLegs = [];

function makeSimulatedRailRadarClient() {
  return {
    async getLive(trainNumber, startDate) {
      const legIndex = Math.max(
        0,
        activeRequestLegs.findIndex((l) => l.trainNumber === trainNumber),
      );
      const leg = activeRequestLegs[legIndex];
      const baseDate = leg?.travelDate ?? startDate ?? toIstIsoAt(Date.now()).date;
      const nowMs = Date.now();
      // Anchor leg timing in the near future so every simulated change is open and live.
      const boardMs = nowMs + (legIndex * 110 + 30) * 60_000;
      const arriveMs = boardMs + 85 * 60_000;
      const isDelayedFirstLeg = legIndex === 0;

      const fromCode = leg?.fromStation ?? (legIndex === 0 ? "NDLS" : "CNB");
      const toCode = leg?.toStation ?? (legIndex === 0 ? "CNB" : "GKP");

      const prevTime = toIstIsoAt(nowMs - 20 * 60_000);
      const boardTime = toIstIsoAt(boardMs);
      const arriveTime = toIstIsoAt(arriveMs);
      const dayFor = (d) => (d === baseDate ? 1 : 2);

      return {
        success: true,
        data: {
          trainNumber,
          startDate: baseDate,
          lastUpdatedAt: new Date(nowMs - 2 * 60_000).toISOString(),
          status: "running",
          delayMinutes: isDelayedFirstLeg ? 38 : 0,
          currentLocation: { stationCode: "PREV", sequence: 1, status: "departed" },
          route: [
            {
              sequence: 1,
              stationCode: "PREV",
              isHalt: true,
              status: "departed",
              scheduledArrival: prevTime.iso,
              scheduledDeparture: prevTime.iso,
              actualArrival: prevTime.iso,
              actualDeparture: prevTime.iso,
              arrivalDay: 1,
              departureDay: 1,
              platform: "1",
            },
            {
              sequence: 2,
              stationCode: fromCode,
              isHalt: true,
              status: "upcoming",
              scheduledArrival: boardTime.iso,
              scheduledDeparture: boardTime.iso,
              arrivalDay: dayFor(boardTime.date),
              departureDay: dayFor(boardTime.date),
              platform: isDelayedFirstLeg ? "1" : "4",
            },
            {
              sequence: 3,
              stationCode: toCode,
              isHalt: true,
              status: "upcoming",
              scheduledArrival: arriveTime.iso,
              scheduledDeparture: arriveTime.iso,
              arrivalDay: dayFor(arriveTime.date),
              departureDay: dayFor(arriveTime.date),
              platform: isDelayedFirstLeg ? "1" : "4",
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
      const backup1 = toIstIsoAt(Date.now() + 210 * 60_000);
      const arr1 = toIstIsoAt(Date.now() + 390 * 60_000);
      const backup2 = toIstIsoAt(Date.now() + 260 * 60_000);
      const arr2 = toIstIsoAt(Date.now() + 450 * 60_000);
      return {
        success: true,
        data: {
          trains: [
            {
              train: { number: "54321" },
              from: { departure: backup1.hhmm, day: 1 },
              to: { arrival: arr1.hhmm, day: backup1.date === arr1.date ? 1 : 2 },
            },
            {
              train: { number: "54329" },
              from: { departure: backup2.hhmm, day: 1 },
              to: { arrival: arr2.hhmm, day: backup2.date === arr2.date ? 1 : 2 },
            },
          ],
          date,
        },
      };
    },
    async getStationList() {
      return { success: true, data: [] };
    },
  };
}

const USE_SIMULATED_RAILRADAR =
  process.env.SIMULATE_RAILRADAR !== "false" || !process.env.RAILRADAR_API_KEY?.trim();

const railRadarFactory = async () => {
  if (!USE_SIMULATED_RAILRADAR) {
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
  trips: infra.tripsRepo,
  runs: infra.runsRepo,
  recordings: infra.recordings,
  routes: infra.routes,
  publisher: dispatchPublisher,
  railRadar: railRadarFactory,
});

const stationDirectory = new mod.StationDirectory({
  store: infra.stationListsStore,
  railRadar: railRadarFactory,
});

const authService = new mod.AuthService({
  users: infra.usersRepo,
  // A fresh key per run unless JWT_SECRET is set, so no shared default can sign sessions.
  jwtSecret: process.env.JWT_SECRET ?? randomBytes(32).toString("base64url"),
});

const routeHandler = mod.createRouter(
  () => tripsService,
  () => stationDirectory,
  () => authService,
);

function matchRouteKey(method, pathname) {
  if (method === "POST" && pathname === "/auth/signup") {
    return { routeKey: "POST /auth/signup", params: {} };
  }
  if (method === "POST" && pathname === "/auth/login") {
    return { routeKey: "POST /auth/login", params: {} };
  }
  if (method === "GET" && pathname === "/auth/me") {
    return { routeKey: "GET /auth/me", params: {} };
  }
  if (method === "GET" && pathname === "/stations") {
    return { routeKey: "GET /stations", params: {} };
  }
  if (method === "POST" && pathname === "/trips") return { routeKey: "POST /trips", params: {} };
  const locMatch = pathname.match(/^\/trips\/([^/]+)\/location$/);
  if (method === "POST" && locMatch) {
    return {
      routeKey: "POST /trips/{tripId}/location",
      params: { tripId: decodePart(locMatch[1]) },
    };
  }
  const tripMatch = pathname.match(/^\/trips\/([^/]+)$/);
  if (tripMatch && (method === "GET" || method === "DELETE")) {
    return {
      routeKey: `${method} /trips/{tripId}`,
      params: { tripId: decodePart(tripMatch[1]) },
    };
  }
  return { routeKey: `${method} ${pathname}`, params: {} };
}

/** A malformed escape (/trips/%E0) is a bad id, not a crash. */
function decodePart(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Only pages served from this machine may call it: it holds accounts and owner keys. */
function allowedOrigin(origin) {
  return typeof origin === "string" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
    ? origin
    : null;
}

const server = http.createServer(async (req, res) => {
  try {
    await handle(req, res);
  } catch (error) {
    console.error("Local backend request failed", error);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "INTERNAL", message: "Local backend error" } }));
  }
});

async function handle(req, res) {
  const origin = allowedOrigin(req.headers.origin);
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type, authorization");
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

  if (routeKey === "POST /trips" && body) {
    try {
      const parsed = JSON.parse(body);
      if (Array.isArray(parsed.legs)) activeRequestLegs = parsed.legs;
    } catch {
      // Let createRouter report INVALID_JSON consistently.
    }
  }

  const queryStringParameters = Object.fromEntries(url.searchParams.entries());
  const result = await routeHandler({
    version: "2.0",
    routeKey,
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    queryStringParameters,
    headers: req.headers,
    pathParameters: params,
    body: body || undefined,
    isBase64Encoded: false,
  });

  res.writeHead(result.statusCode ?? 200, {
    "content-type": "application/json",
    ...result.headers,
  });
  res.end(result.body ?? "");
}

// Loopback only: nothing else on the network can reach the in-memory accounts and trips.
server.listen(PORT, "127.0.0.1", () => {
  console.log(`Fog Mode local backend listening on http://localhost:${PORT}`);
});
