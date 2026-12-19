import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type {
  ApiErrorBody,
  CreatedTrip,
  CreateTripLeg,
  CreateTripRequest,
  Trip,
} from "@fogmode/contracts";
import { assertMatchesContract } from "@fogmode/contracts/testing";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { EventPublisher } from "../../src/events/publisher";
import { createRouter, route as defaultRoute } from "../../src/handlers/trips-api";
import { newRunState } from "../../src/runs/state";
import { RecordingsStore } from "../../src/storage/recordings";
import { RouteStore } from "../../src/storage/routes";
import { TrainRunsRepository } from "../../src/storage/train-runs";
import { TripsRepository } from "../../src/storage/trips";
import { hashOwnerKey, isOwnerKey, newOwnerKey, OWNER_KEY } from "../../src/trips/owner-key";
import { currentLeg, TripsService } from "../../src/trips/service";
import { fail, fakeRailRadar, liveData, noSleep, ok } from "../fixtures/railradar";

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const eventBridge = mockClient(EventBridgeClient);

const NOW = new Date("2026-12-18T14:30:00Z"); // 20:00 IST
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const LEG1 = liveData({
  trainNumber: "12001",
  startDate: "2026-12-18",
  lastUpdatedAt: "2026-12-18T19:58:00+05:30",
  delayMinutes: 5,
  stops: [
    {
      code: "AAA",
      seq: 1,
      dep: "2026-12-18T18:00:00+05:30",
      actualDep: "2026-12-18T18:04:00+05:30",
    },
    { code: "CHG", seq: 2, arr: "2026-12-18T23:00:00+05:30", dep: "2026-12-18T23:05:00+05:30" },
  ],
});
// Starts the day before: the passenger boards at CHG on day 2 of the run.
const LEG2 = liveData({
  trainNumber: "15002",
  startDate: "2026-12-17",
  stops: [
    { code: "SRC", seq: 1, day: 1, dep: "2026-12-17T22:00:00+05:30" },
    {
      code: "CHG",
      seq: 7,
      day: 2,
      arr: "2026-12-18T23:40:00+05:30",
      dep: "2026-12-18T23:50:00+05:30",
    },
    { code: "DST", seq: 9, day: 3, arr: "2026-12-19T06:00:00+05:30" },
  ],
});

// Two more trains for longer journeys: DST -> FIN -> END.
const LEG3 = liveData({
  trainNumber: "16003",
  startDate: "2026-12-19",
  stops: [
    { code: "DST", seq: 1, dep: "2026-12-19T07:30:00+05:30" },
    { code: "FIN", seq: 4, arr: "2026-12-19T12:00:00+05:30", dep: "2026-12-19T12:05:00+05:30" },
  ],
});
const LEG4 = liveData({
  trainNumber: "17004",
  startDate: "2026-12-19",
  stops: [
    { code: "FIN", seq: 3, arr: "2026-12-19T12:55:00+05:30", dep: "2026-12-19T13:00:00+05:30" },
    { code: "END", seq: 6, arr: "2026-12-19T18:00:00+05:30" },
  ],
});

/** A trains-between answer: [number, departs, arrives], arriving the next day if earlier. */
const trainsBetween =
  (...trains: [string, string, string][]) =>
  () =>
    ok({
      trains: trains.map(([number, departure, arrival]) => ({
        train: { number },
        from: { departure, day: 1 },
        to: { arrival, day: 1 },
      })),
    });

const RAILRADAR = {
  "/trains/12001/live?date=2026-12-18": () => ok(LEG1),
  "/trains/15002/live?date=2026-12-18": () => fail(422, "TRAIN_NOT_RUNNING"),
  "/trains/15002/live": () => ok(LEG2),
  "/trains/15002/live?date=2026-12-17": () => ok(LEG2),
  "/trains/16003/live?date=2026-12-19": () => ok(LEG3),
  "/trains/17004/live?date=2026-12-19": () => ok(LEG4),
  "/trains/12001/delay": () =>
    ok({ route: [{ stationCode: "CHG", arrivalDelayMinutes: 18, departureDelayMinutes: 20 }] }),
  "/trains/15002/delay": () => ok({ route: [] }),
  "/trains/16003/delay": () => ok({ route: [{ stationCode: "FIN", arrivalDelayMinutes: 7 }] }),
  "/trains/17004/delay": () => fail(503, "SERVICE_UNAVAILABLE"),
  "/trains/12001/coaches/CHG": () =>
    ok({
      station: { platform: "4" },
      totalCoaches: 2,
      rake: [
        { position: 1, code: "ENG" },
        { position: 2, code: "B3" },
      ],
    }),
  "/trains/15002/coaches/CHG": () => fail(404, "COACH_DATA_UNAVAILABLE"),
  "/trains/15002/coaches/DST": () => ok({ station: { platform: "1" }, totalCoaches: 3 }),
  "/trains/16003/coaches/DST": () =>
    ok({ station: { platform: "5" }, totalCoaches: 4, rake: [{ position: 3, code: "S4" }] }),
  "/trains/16003/coaches/FIN": () => fail(404, "COACH_DATA_UNAVAILABLE"),
  "/trains/17004/coaches/FIN": () => fail(404, "COACH_DATA_UNAVAILABLE"),
  "/trains/between/CHG/DST?date=2026-12-18": trainsBetween(["15002", "23:50", "06:00"]),
  "/trains/between/CHG/DST?date=2026-12-19": trainsBetween(["15010", "04:30", "09:00"]),
  // Neither a train before 16003 nor 16003 itself is an alternative to it.
  "/trains/between/DST/FIN?date=2026-12-19": trainsBetween(
    ["16013", "06:00", "10:00"],
    ["16003", "07:30", "12:00"],
    ["16011", "09:00", "13:30"],
  ),
  "/trains/between/DST/FIN?date=2026-12-20": trainsBetween(),
  "/trains/between/FIN/END?date=2026-12-19": trainsBetween(["17020", "15:00", "20:00"]),
  "/trains/between/FIN/END?date=2026-12-20": trainsBetween(["17022", "08:00", "13:00"]),
};

const REQUEST: CreateTripRequest = {
  legs: [
    {
      trainNumber: "12001",
      fromStation: "AAA",
      toStation: "CHG",
      travelDate: "2026-12-18",
      coach: "b3",
    },
    { trainNumber: "15002", fromStation: "CHG", toStation: "DST", travelDate: "2026-12-18" },
  ],
  personFactor: "luggage",
  contact: { email: "rider@example.com" },
};
const THIRD: CreateTripLeg = {
  trainNumber: "16003",
  fromStation: "DST",
  toStation: "FIN",
  travelDate: "2026-12-19",
  coach: "S4",
};
const FOURTH: CreateTripLeg = {
  trainNumber: "17004",
  fromStation: "FIN",
  toStation: "END",
  travelDate: "2026-12-19",
};
const THREE_TRAINS: CreateTripRequest = { ...REQUEST, legs: [...REQUEST.legs, THIRD] };
const FOUR_TRAINS: CreateTripRequest = { ...REQUEST, legs: [...REQUEST.legs, THIRD, FOURTH] };

function setup(
  responses: Record<string, () => Response> = RAILRADAR,
  { randomIds = false }: { randomIds?: boolean } = {},
) {
  const { client, calls } = fakeRailRadar(responses);
  const service = new TripsService({
    trips: new TripsRepository("trips", db),
    runs: new TrainRunsRepository("runs", db),
    recordings: new RecordingsStore("bucket", new S3Client({})),
    routes: new RouteStore("bucket", new S3Client({})),
    publisher: new EventPublisher("bus", new EventBridgeClient({})),
    railRadar: async () => client,
    clock: () => NOW,
    ...(randomIds ? {} : { newTripId: () => "trip-1" }),
    retry: noSleep,
  });
  return { route: createRouter(() => service), calls };
}

const event = (
  routeKey: string,
  body?: unknown,
  tripId?: string,
  headers: Record<string, string> = {},
) =>
  ({
    routeKey,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    pathParameters: tripId ? { tripId } : undefined,
  }) as unknown as APIGatewayProxyEventV2;

/** trip-1's owner key, its saved hash, and the header that presents it. */
const KEY = newOwnerKey();
const KEY_HASH = hashOwnerKey(KEY);
const AS_OWNER = { authorization: `Bearer ${KEY}` };

/** The trips saved with PutCommand, in order. */
const savedTrips = () =>
  ddb
    .commandCalls(PutCommand)
    .map((c) => c.args[0].input.Item ?? {})
    .filter((item) => item.tripId && item.legs);

const bodyOf = <T>(result: { body?: string }) => JSON.parse(result.body ?? "{}") as T;
const errorOf = (result: { body?: string }) => bodyOf<ApiErrorBody>(result).error;

/** Each run's saved STATE item as [runId, pollStatus, focusTimes], by runId. */
const savedStates = () =>
  ddb
    .commandCalls(PutCommand)
    .map((c) => c.args[0].input.Item ?? {})
    .filter((item) => item.sk === "STATE")
    .map((item) => [item.runId, item.pollStatus, item.focusTimes])
    .sort(([a], [b]) => String(a).localeCompare(String(b)));

const savedWatches = () =>
  ddb
    .commandCalls(PutCommand)
    .map((c) => c.args[0].input.Item ?? {})
    .filter((item) => String(item.sk).startsWith("WATCH#"));

const sentRunUpdates = () =>
  eventBridge
    .commandCalls(PutEventsCommand)
    .flatMap((c) => c.args[0].input.Entries ?? [])
    .filter((entry) => entry.DetailType === "TrainRunUpdated")
    .map((entry) => JSON.parse(entry.Detail ?? "{}"));

/** [station, arriving coach, departing coach, alternative train numbers] per connection. */
const connectionsOf = (trip: Trip) =>
  trip.reference.connections.map((c) => [
    c.station,
    c.arriving,
    c.departing,
    c.alternatives.map((a) => a.trainNumber),
  ]);

/** The values an UpdateCommand SETs, by field name. */
function setValues(
  input:
    | {
        ExpressionAttributeNames?: Record<string, string>;
        ExpressionAttributeValues?: Record<string, unknown>;
      }
    | undefined,
) {
  const names = input?.ExpressionAttributeNames ?? {};
  return Object.fromEntries(
    Object.entries(names)
      .filter(([key]) => key.startsWith("#s"))
      .map(([key, field]) => [field, input?.ExpressionAttributeValues?.[key.replace("#", ":")]]),
  );
}

beforeEach(() => {
  ddb.reset();
  s3.reset();
  eventBridge.reset();
  eventBridge.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [] });
  s3.on(PutObjectCommand).resolves({});
  ddb.on(GetCommand).resolves({});
  ddb.on(PutCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
  ddb.on(DeleteCommand).resolves({ Attributes: { tripId: "trip-1" } });
  ddb.on(QueryCommand).resolves({ Items: [] });
});

describe("router", () => {
  it("answers unknown routes with 404 in the contract's error shape", async () => {
    const result = await defaultRoute(event("PATCH /trips"));
    expect(result.statusCode).toBe(404);
    expect(errorOf(result).code).toBe("ROUTE_NOT_FOUND");
  });
});

describe("privacy: a trip is reachable only through its own link", () => {
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it("gives every trip its own random, unguessable id", async () => {
    const { route } = setup(RAILRADAR, { randomIds: true });
    const first = bodyOf<CreatedTrip>(await route(event("POST /trips", REQUEST))).trip;
    const second = bodyOf<CreatedTrip>(await route(event("POST /trips", REQUEST))).trip;
    expect(first.tripId).toMatch(UUID_V4);
    expect(second.tripId).toMatch(UUID_V4);
    expect(first.tripId).not.toBe(second.tripId);
  });

  it("hands out a new owner key with every trip, and saves only its hash", async () => {
    const { route } = setup(RAILRADAR, { randomIds: true });
    const first = bodyOf<CreatedTrip>(await route(event("POST /trips", REQUEST)));
    const second = bodyOf<CreatedTrip>(await route(event("POST /trips", REQUEST)));

    expect(first.ownerKey).toMatch(OWNER_KEY);
    expect(second.ownerKey).toMatch(OWNER_KEY);
    expect(first.ownerKey).not.toBe(second.ownerKey);
    const saved = savedTrips();
    expect(saved.map((item) => item.ownerKeyHash)).toEqual([
      hashOwnerKey(first.ownerKey),
      hashOwnerKey(second.ownerKey),
    ]);
    expect(JSON.stringify(saved)).not.toContain(first.ownerKey);
    expect(first.trip).not.toHaveProperty("ownerKeyHash");
  });

  it("has no route that lists or searches trips", async () => {
    for (const routeKey of ["GET /trips", "GET /trips/", "GET /"]) {
      const result = await defaultRoute(event(routeKey));
      expect(result.statusCode).toBe(404);
      expect(errorOf(result).code).toBe("ROUTE_NOT_FOUND");
    }
  });

  it("answers a guessed id with the same 404 as a missing trip", async () => {
    const { route } = setup();
    for (const guess of ["1", "trip-2", "00000000-0000-4000-8000-000000000000", "../trips"]) {
      const result = await route(event("GET /trips/{tripId}", undefined, guess));
      expect(result.statusCode).toBe(404);
      expect(errorOf(result).code).toBe("TRIP_NOT_FOUND");
    }
  });

  it("masks contact details and forbids caching when someone opens the link", async () => {
    const { route } = setup();
    const created = bodyOf<CreatedTrip>(await route(event("POST /trips", REQUEST))).trip;
    const [stored] = savedTrips();
    expect(stored?.contact.email).toBe(REQUEST.contact.email);
    expect(stored?.ownerKeyHash).toMatch(OWNER_KEY);
    ddb.on(GetCommand).resolves({ Item: stored });

    const result = await route(event("GET /trips/{tripId}", undefined, created.tripId));
    expect(result.statusCode).toBe(200);
    expect(result.headers?.["cache-control"]).toBe("no-store");
    expect(result.body).not.toContain(String(REQUEST.contact.email));
    expect(result.body).not.toContain("ownerKeyHash");
    expect(result.body).not.toContain(String(stored?.ownerKeyHash));
    expect(bodyOf<Trip>(result).contact.email).toMatch(/^.\*\*\*@/);
  });
});

describe("publicTrip", () => {
  it("masks the email and the Telegram chat id", async () => {
    const { publicTrip } = await import("../../src/handlers/trips-api");
    const trip = { contact: { email: "rider@example.com", telegramChatId: "123456789" } } as Trip;
    expect(publicTrip(trip).contact).toEqual({
      email: "r***@example.com",
      telegramChatId: "***789",
      phone: null,
      callConsent: false,
    });
  });

  it("says calls are on, without the number, so a calls-only trip doesn't read as no alerts", async () => {
    const { publicTrip } = await import("../../src/handlers/trips-api");
    const trip = {
      contact: {
        email: null,
        telegramChatId: null,
        phone: "+919876543210",
        callConsent: true,
        language: "hi",
      },
    } as Trip;
    const { contact } = publicTrip(trip);
    expect(contact).toEqual({
      email: null,
      telegramChatId: null,
      phone: null,
      callConsent: true,
      language: "hi",
    });
    expect(JSON.stringify(contact)).not.toContain("210");
  });
});

describe("POST /trips", () => {
  it("checks both legs, works out start dates, and watches both runs", async () => {
    const { route } = setup();
    const result = await route(event("POST /trips", REQUEST));

    expect(result.statusCode).toBe(201);
    const { trip } = bodyOf<CreatedTrip>(result);
    assertMatchesContract(trip, "trip");
    expect(trip.legs.map((leg) => leg.runId)).toEqual(["12001#2026-12-18", "15002#2026-12-17"]);
    expect(trip.legs[0].coach).toBe("B3");
    expect(connectionsOf(trip)).toEqual([
      ["CHG", { platform: "4", coachIndex: 2, totalCoaches: 2 }, null, ["15010"]],
    ]);
    expect(trip.reference.connections[0].platformCount).toBeNull();
    expect(trip.reference.delayProfiles).toEqual({
      "12001#2026-12-18": [
        { code: "CHG", avgArrivalDelayMinutes: 18, avgDepartureDelayMinutes: 20 },
      ],
      "15002#2026-12-17": [],
    });
    expect(trip.expiresAt).toBe(Date.parse("2026-12-20T06:00:00+05:30") / 1000);
    // The response masks contact details; the saved trip keeps them for the engine.
    expect(trip.contact).toEqual({
      email: "r***@example.com",
      telegramChatId: null,
      phone: null,
      callConsent: false,
      language: "en",
    });
    const saved = ddb
      .commandCalls(PutCommand)
      .map((c) => c.args[0].input.Item ?? {})
      .find((item) => item.tripId === "trip-1" && item.legs);
    expect(saved?.contact).toEqual({
      email: "rider@example.com",
      telegramChatId: null,
      language: "en",
      phone: null,
      callConsent: false,
    });

    // The first train matters as it reaches CHG, the second as it leaves.
    expect(savedStates()).toEqual([
      ["12001#2026-12-18", "ACTIVE", ["2026-12-18T23:00:00+05:30"]],
      ["15002#2026-12-17", "ACTIVE", ["2026-12-18T23:50:00+05:30"]],
    ]);
    expect(savedWatches()).toHaveLength(2);

    const sent = sentRunUpdates();
    expect(sent.map((e) => e.runId)).toEqual(["12001#2026-12-18", "15002#2026-12-17"]);
    for (const detail of sent) assertMatchesContract(detail, "train-run-updated");
  });

  it("watches a three-train journey, with one reference connection per change", async () => {
    const { route } = setup();
    const result = await route(event("POST /trips", THREE_TRAINS));

    expect(result.statusCode).toBe(201);
    const { trip } = bodyOf<CreatedTrip>(result);
    assertMatchesContract(trip, "trip");
    expect(trip.schemaVersion).toBe(2);
    expect(trip).not.toHaveProperty("changeStation");
    expect(trip.legs.map((leg) => [leg.runId, leg.fromStation, leg.toStation])).toEqual([
      ["12001#2026-12-18", "AAA", "CHG"],
      ["15002#2026-12-17", "CHG", "DST"],
      ["16003#2026-12-19", "DST", "FIN"],
    ]);
    // At DST the second train arrives (coach unknown) and the third leaves (coach S4).
    expect(connectionsOf(trip)).toEqual([
      ["CHG", { platform: "4", coachIndex: 2, totalCoaches: 2 }, null, ["15010"]],
      [
        "DST",
        { platform: "1", coachIndex: null, totalCoaches: 3 },
        { platform: "5", coachIndex: 3, totalCoaches: 4 },
        ["16011"],
      ],
    ]);
    expect(Object.keys(trip.reference.delayProfiles)).toEqual([
      "12001#2026-12-18",
      "15002#2026-12-17",
      "16003#2026-12-19",
    ]);
    expect(trip.expiresAt).toBe(Date.parse("2026-12-20T12:00:00+05:30") / 1000);

    // The middle train matters twice: as it leaves CHG and as it reaches DST.
    expect(savedStates()).toEqual([
      ["12001#2026-12-18", "ACTIVE", ["2026-12-18T23:00:00+05:30"]],
      ["15002#2026-12-17", "ACTIVE", ["2026-12-18T23:50:00+05:30", "2026-12-19T06:00:00+05:30"]],
      ["16003#2026-12-19", "ACTIVE", ["2026-12-19T07:30:00+05:30"]],
    ]);
    expect(savedWatches()).toHaveLength(3);
    expect(sentRunUpdates()).toHaveLength(3);
  });

  it("watches a four-train journey, even when some reference data is missing", async () => {
    const { route, calls } = setup();
    const result = await route(event("POST /trips", FOUR_TRAINS));

    expect(result.statusCode).toBe(201);
    const { trip } = bodyOf<CreatedTrip>(result);
    assertMatchesContract(trip, "trip");
    expect(trip.legs.map((leg) => leg.trainNumber)).toEqual(["12001", "15002", "16003", "17004"]);
    expect(connectionsOf(trip)).toEqual([
      ["CHG", { platform: "4", coachIndex: 2, totalCoaches: 2 }, null, ["15010"]],
      [
        "DST",
        { platform: "1", coachIndex: null, totalCoaches: 3 },
        { platform: "5", coachIndex: 3, totalCoaches: 4 },
        ["16011"],
      ],
      ["FIN", null, null, ["17020", "17022"]],
    ]);
    expect(trip.reference.delayProfiles["17004#2026-12-19"]).toEqual([]);
    expect(trip.expiresAt).toBe(Date.parse("2026-12-20T18:00:00+05:30") / 1000);
    expect(savedStates()).toEqual([
      ["12001#2026-12-18", "ACTIVE", ["2026-12-18T23:00:00+05:30"]],
      ["15002#2026-12-17", "ACTIVE", ["2026-12-18T23:50:00+05:30", "2026-12-19T06:00:00+05:30"]],
      ["16003#2026-12-19", "ACTIVE", ["2026-12-19T07:30:00+05:30", "2026-12-19T12:00:00+05:30"]],
      ["17004#2026-12-19", "ACTIVE", ["2026-12-19T13:00:00+05:30"]],
    ]);
    expect(sentRunUpdates()).toHaveLength(4);
    // Every train's delay profile is asked for once; 17004's failed, with retries.
    expect(calls.filter((call) => call.endsWith("/delay"))).toEqual([
      "/trains/12001/delay",
      "/trains/15002/delay",
      "/trains/16003/delay",
      "/trains/17004/delay",
      "/trains/17004/delay",
      "/trains/17004/delay",
      "/trains/17004/delay",
    ]);
  });

  it("asks once about a train that comes back later in the journey, and watches its run once", async () => {
    // Off 12001 at CHG, a faster 15002 to DST, then back onto the same 12001.
    const slowTrain = liveData({
      trainNumber: "12001",
      startDate: "2026-12-18",
      stops: [
        { code: "AAA", seq: 1, dep: "2026-12-18T18:00:00+05:30" },
        { code: "CHG", seq: 2, arr: "2026-12-18T23:00:00+05:30", dep: "2026-12-18T23:05:00+05:30" },
        {
          code: "DST",
          seq: 3,
          day: 2,
          arr: "2026-12-19T07:00:00+05:30",
          dep: "2026-12-19T07:10:00+05:30",
        },
        { code: "FIN", seq: 4, day: 2, arr: "2026-12-19T11:00:00+05:30" },
      ],
    });
    const { route, calls } = setup({
      ...RAILRADAR,
      "/trains/12001/live?date=2026-12-18": () => ok(slowTrain),
      "/trains/12001/live?date=2026-12-19": () => fail(422, "TRAIN_NOT_RUNNING"),
      "/trains/12001/live": () => ok(slowTrain),
      "/trains/12001/coaches/DST": () => fail(404, "COACH_DATA_UNAVAILABLE"),
    });
    const result = await route(
      event("POST /trips", {
        ...REQUEST,
        legs: [...REQUEST.legs, { ...THIRD, trainNumber: "12001", coach: null }],
      }),
    );

    expect(result.statusCode).toBe(201);
    const { trip } = bodyOf<CreatedTrip>(result);
    assertMatchesContract(trip, "trip");
    expect(trip.legs.map((leg) => leg.runId)).toEqual([
      "12001#2026-12-18",
      "15002#2026-12-17",
      "12001#2026-12-18",
    ]);
    expect(calls.filter((call) => call === "/trains/12001/delay")).toHaveLength(1);
    // 16003 is an alternative now that the planned train at DST is 12001.
    expect(trip.reference.connections[1]?.alternatives.map((a) => a.trainNumber)).toEqual([
      "16003",
      "16011",
    ]);
    expect(savedStates()).toEqual([
      ["12001#2026-12-18", "ACTIVE", ["2026-12-18T23:00:00+05:30", "2026-12-19T07:10:00+05:30"]],
      ["15002#2026-12-17", "ACTIVE", ["2026-12-18T23:50:00+05:30", "2026-12-19T06:00:00+05:30"]],
    ]);
    expect(savedWatches()).toHaveLength(2);
    expect(sentRunUpdates()).toHaveLength(2);
  });

  it("adds its focus times to a run already watched, even one saved with a single focusAt", async () => {
    const { focusTimes: _, ...older } = newRunState("15002", "2026-12-17", 1_900_000_000);
    ddb
      .on(GetCommand, { TableName: "runs", Key: { pk: "RUN#15002#2026-12-17", sk: "STATE" } })
      .resolves({
        Item: {
          ...older,
          pk: "RUN#15002#2026-12-17",
          sk: "STATE",
          pollStatus: "ACTIVE",
          focusAt: "2026-12-19T06:00:00+05:30",
        },
      });
    const { route } = setup();
    expect((await route(event("POST /trips", REQUEST))).statusCode).toBe(201);

    const update = ddb
      .commandCalls(UpdateCommand)
      .map((c) => c.args[0].input)
      .find((input) => input.Key?.pk === "RUN#15002#2026-12-17");
    expect(setValues(update)).toMatchObject({ expiresAt: 1_900_000_000, pollStatus: "ACTIVE" });
    // Appended in place, so a trip created at the same moment keeps its own focus times; the old
    // focusAt stays and is merged on every read. Its 06:00 still counts for this poll plan.
    expect(update?.UpdateExpression).toContain(
      "#focus = list_append(if_not_exists(#focus, :empty), :focus)",
    );
    expect(update?.ExpressionAttributeValues?.[":focus"]).toEqual(["2026-12-18T23:50:00+05:30"]);
    expect(update?.UpdateExpression).toContain("ADD #version :one");
    expect(setValues(update)).toMatchObject({ nextPollAt: expect.any(String) });
  });

  it("watches the run before it marks it ACTIVE, and creates a new run only if it is new", async () => {
    const { route } = setup();
    expect((await route(event("POST /trips", REQUEST))).statusCode).toBe(201);
    const inputs = ddb
      .calls()
      .map(
        (call) => call.args[0].input as { Item?: { sk?: string }; ConditionExpression?: string },
      );
    const watch = inputs.findIndex((input) => input.Item?.sk?.startsWith("WATCH#"));
    const create = inputs.findIndex(
      (input) =>
        input.Item?.sk === "STATE" && input.ConditionExpression === "attribute_not_exists(pk)",
    );
    expect(watch).toBeGreaterThanOrEqual(0);
    expect(create).toBeGreaterThan(watch);
  });

  it("points at the field when RailRadar doesn't know the train", async () => {
    const { route } = setup({
      ...RAILRADAR,
      "/trains/12001/live?date=2026-12-18": () => fail(404, "TRAIN_NOT_FOUND"),
    });
    const result = await route(event("POST /trips", REQUEST));
    expect(result.statusCode).toBe(422);
    expect(errorOf(result)).toMatchObject({
      code: "TRAIN_NOT_FOUND",
      field: "legs[0].trainNumber",
    });
  });

  it("points at the third train when RailRadar doesn't know it", async () => {
    const { route } = setup({
      ...RAILRADAR,
      "/trains/16003/live?date=2026-12-19": () => fail(404, "TRAIN_NOT_FOUND"),
    });
    const result = await route(event("POST /trips", THREE_TRAINS));
    expect(errorOf(result)).toEqual({
      code: "TRAIN_NOT_FOUND",
      message: "We couldn't find the third train. Check the number.",
      field: "legs[2].trainNumber",
    });
  });

  it("rejects a second train that leaves before the first arrives", async () => {
    const early = {
      ...REQUEST,
      legs: [REQUEST.legs[0], { ...REQUEST.legs[1], travelDate: "2026-12-17" }],
    } as CreateTripRequest;
    const dayEarlier = liveData({
      trainNumber: "15002",
      startDate: "2026-12-16",
      stops: [
        { code: "SRC", seq: 1, day: 1, dep: "2026-12-16T22:00:00+05:30" },
        { code: "CHG", seq: 7, day: 2, dep: "2026-12-17T23:50:00+05:30" },
        { code: "DST", seq: 9, day: 3, arr: "2026-12-18T06:00:00+05:30" },
      ],
    });
    const { route } = setup({
      ...RAILRADAR,
      "/trains/15002/live?date=2026-12-16": () => ok(dayEarlier),
    });
    const result = await route(event("POST /trips", early));
    expect(errorOf(result)).toEqual({
      code: "CONNECTION_IMPOSSIBLE",
      message: "Train 2 leaves before train 1 arrives. Check the dates.",
      field: "legs[1].travelDate",
    });
  });

  it.each([
    [
      "2026-12-19T05:30:00+05:30",
      "CONNECTION_IMPOSSIBLE",
      "Train 3 leaves before train 2 arrives. Check the dates.",
    ],
    [
      "2026-12-20T07:30:00+05:30",
      "CONNECTION_TOO_LONG",
      "Train 3 leaves more than a day after train 2 arrives. Check the dates.",
    ],
  ])("points at the third train when it leaves DST at %s", async (departs, code, message) => {
    const third = liveData({
      trainNumber: "16003",
      startDate: "2026-12-19",
      stops: [
        { code: "DST", seq: 1, dep: departs },
        { code: "FIN", seq: 4, arr: "2026-12-20T12:00:00+05:30" },
      ],
    });
    const { route } = setup({
      ...RAILRADAR,
      "/trains/16003/live?date=2026-12-19": () => ok(third),
    });
    const result = await route(event("POST /trips", THREE_TRAINS));
    expect(result.statusCode).toBe(422);
    expect(errorOf(result)).toEqual({ code, message, field: "legs[2].travelDate" });
  });

  it("validates before calling RailRadar", async () => {
    const { route, calls } = setup();
    const broken = { ...THREE_TRAINS, legs: [...REQUEST.legs, { ...THIRD, fromStation: "XYZ" }] };
    const result = await route(event("POST /trips", broken));
    expect(result.statusCode).toBe(400);
    expect(errorOf(result)).toEqual({
      code: "VALIDATION_ERROR",
      message: "The third train must start where the second train ends",
      field: "legs[2].fromStation",
    });
    expect(calls).toEqual([]);
  });

  it("says when RailRadar is down", async () => {
    const { route } = setup({
      ...RAILRADAR,
      "/trains/12001/live?date=2026-12-18": () => fail(503, "SERVICE_UNAVAILABLE"),
    });
    const result = await route(event("POST /trips", REQUEST));
    expect(result.statusCode).toBe(503);
    expect(errorOf(result).code).toBe("UPSTREAM_UNAVAILABLE");
  });

  it("refuses a body that isn't JSON", async () => {
    const { route } = setup();
    const result = await route({
      routeKey: "POST /trips",
      body: "{nope",
    } as APIGatewayProxyEventV2);
    expect(errorOf(result).code).toBe("INVALID_JSON");
  });

  describe("contact validation", () => {
    const savedContact = () =>
      ddb
        .commandCalls(PutCommand)
        .map((c) => c.args[0].input.Item ?? {})
        .find((item) => item.legs)?.contact;

    it("accepts telegramChatId alone without email or phone", async () => {
      const { route } = setup();
      const result = await route(
        event("POST /trips", { ...REQUEST, contact: { telegramChatId: "123456" } }),
      );
      expect(result.statusCode).toBe(201);
      expect(bodyOf<CreatedTrip>(result).trip.contact).toEqual({
        email: null,
        telegramChatId: "***456",
        phone: null,
        callConsent: false,
        language: "en",
      });
      expect(savedContact()).toEqual({
        email: null,
        telegramChatId: "123456",
        language: "en",
        phone: null,
        callConsent: false,
      });
    });

    it("accepts a +91 phone alone with language hi and callConsent true", async () => {
      const { route } = setup();
      const result = await route(
        event("POST /trips", {
          ...REQUEST,
          contact: { phone: "+919876543210", language: "hi", callConsent: true },
        }),
      );
      expect(result.statusCode).toBe(201);
      const { trip } = bodyOf<CreatedTrip>(result);
      assertMatchesContract(trip, "trip");
      expect(savedContact()).toEqual({
        email: null,
        telegramChatId: null,
        language: "hi",
        phone: "+919876543210",
        callConsent: true,
      });
    });

    it("rejects a phone without call consent when nothing else can reach the passenger", async () => {
      const { route, calls } = setup();
      const result = await route(
        event("POST /trips", { ...REQUEST, contact: { phone: "+919876543210" } }),
      );
      expect(result.statusCode).toBe(400);
      expect(errorOf(result)).toMatchObject({ code: "VALIDATION_ERROR", field: "contact" });
      expect(calls).toEqual([]);
    });

    it("keeps a phone without callConsent next to an email, with calls off", async () => {
      const { route } = setup();
      const result = await route(
        event("POST /trips", {
          ...REQUEST,
          contact: { email: "rider@example.com", phone: "+919876543210" },
        }),
      );
      expect(result.statusCode).toBe(201);
      expect(savedContact()).toEqual({
        email: "rider@example.com",
        telegramChatId: null,
        language: "en",
        phone: "+919876543210",
        callConsent: false,
      });
    });

    it.each([
      { label: "omitted contact", contact: undefined },
      { label: "empty contact", contact: {} },
      {
        label: "all contact methods null or blank",
        contact: {
          email: "  ",
          telegramChatId: null,
          phone: "",
          language: "hi",
          callConsent: true,
        },
      },
    ])("rejects $label because at least one contact method is required", async ({ contact }) => {
      const { route, calls } = setup();
      const payload =
        contact === undefined
          ? (({ contact: _c, ...rest }) => rest)(REQUEST)
          : { ...REQUEST, contact };
      const result = await route(event("POST /trips", payload));
      expect(result.statusCode).toBe(400);
      expect(errorOf(result)).toMatchObject({ code: "VALIDATION_ERROR", field: "contact" });
      expect(calls).toEqual([]);
    });

    it.each([
      "9876543210",
      "+12065550142",
      "+91987654321",
      "+9198765432100",
      "+91-9876543210",
      "+91 9876543210",
      919876543210,
    ])("rejects invalid phone %j", async (phone) => {
      const { route, calls } = setup();
      const result = await route(
        event("POST /trips", { ...REQUEST, contact: { email: "rider@example.com", phone } }),
      );
      expect(result.statusCode).toBe(400);
      expect(errorOf(result)).toMatchObject({ code: "VALIDATION_ERROR", field: "contact.phone" });
      expect(calls).toEqual([]);
    });

    it.each(["fr", "", 42])("rejects invalid language %j", async (language) => {
      const { route, calls } = setup();
      const result = await route(
        event("POST /trips", { ...REQUEST, contact: { email: "rider@example.com", language } }),
      );
      expect(result.statusCode).toBe(400);
      expect(errorOf(result)).toMatchObject({
        code: "VALIDATION_ERROR",
        field: "contact.language",
      });
      expect(calls).toEqual([]);
    });

    it.each(["true", 1, "no"])("rejects non-boolean callConsent %j", async (callConsent) => {
      const { route, calls } = setup();
      const result = await route(
        event("POST /trips", {
          ...REQUEST,
          contact: { email: "rider@example.com", callConsent },
        }),
      );
      expect(result.statusCode).toBe(400);
      expect(errorOf(result)).toMatchObject({
        code: "VALIDATION_ERROR",
        field: "contact.callConsent",
      });
      expect(calls).toEqual([]);
    });
  });
});

describe("GET and DELETE /trips/{tripId}", () => {
  const stored = {
    tripId: "trip-1",
    legs: [{ runId: "12001#2026-12-18" }, { runId: "15002#2026-12-17" }],
    ownerKeyHash: KEY_HASH,
  };

  it("returns 404 for an unknown trip", async () => {
    const { route } = setup();
    const result = await route(event("GET /trips/{tripId}", undefined, "nope"));
    expect(result.statusCode).toBe(404);
    expect(errorOf(result).code).toBe("TRIP_NOT_FOUND");
  });

  it("deletes the trip and stops polling runs nobody else watches", async () => {
    ddb.on(GetCommand, { TableName: "trips" }).resolves({ Item: stored });
    const { route } = setup();
    const result = await route(event("DELETE /trips/{tripId}", undefined, "trip-1", AS_OWNER));

    expect(result.statusCode).toBe(204);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(3); // the trip and two watches
    const updates = ddb
      .commandCalls(UpdateCommand)
      .map((c) => c.args[0].input.UpdateExpression?.trim());
    expect(updates).toEqual(["REMOVE #r0, #r1", "REMOVE #r0, #r1"]);
  });
});

describe("POST /trips/{tripId}/location", () => {
  const route2 = [
    { latitude: 28.0, longitude: 77.0, stationCode: "AAA", sequence: 1 },
    { latitude: 28.0, longitude: 78.0, stationCode: "CHG", sequence: 2 },
  ];
  const runState = {
    runId: "12001#2026-12-18",
    trainNumber: "12001",
    startDate: "2026-12-18",
    pk: "RUN#12001#2026-12-18",
    sk: "STATE",
    focusTimes: [],
    observedAt: "2026-12-18T19:00:00+05:30",
    delayMinutes: 5,
    lastStation: null,
    stops: [
      { code: "AAA", sequence: 1, scheduledDeparture: "2026-12-18T18:00:00+05:30" },
      { code: "CHG", sequence: 2, scheduledArrival: "2026-12-18T22:00:00+05:30" },
    ],
    exceptions: [],
    runStatus: "running",
    consecutiveFailures: 2,
    lastError: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 },
    lastPolledAt: null,
    phoneFix: null,
    lastUpdate: null,
    expiresAt: 1,
  };
  const fix = {
    latitude: 28.0005,
    longitude: 77.5,
    accuracyMeters: 30,
    observedAt: "2026-12-18T19:59:00+05:30",
  };

  beforeEach(() => {
    ddb.on(GetCommand, { TableName: "trips" }).resolves({
      Item: {
        tripId: "trip-1",
        legs: [{ runId: "12001#2026-12-18", trainNumber: "12001" }],
        ownerKeyHash: KEY_HASH,
      },
    });
    ddb.on(GetCommand, { TableName: "runs" }).resolves({ Item: runState });
    s3.on(GetObjectCommand).resolves({
      Body: { transformToString: async () => JSON.stringify(route2) } as never,
    });
  });

  it("snaps the fix, estimates the delay and tells the engine", async () => {
    const { route } = setup();
    const result = await route(event("POST /trips/{tripId}/location", fix, "trip-1", AS_OWNER));

    expect(result.statusCode).toBe(202);
    // Halfway along at 19:59, when the timetable says 20:00.
    expect(bodyOf(result)).toEqual({
      source: "phone",
      lastStation: { code: "AAA", sequence: 1 },
      delayMinutes: -1,
    });
    const update = ddb.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(JSON.stringify(update)).not.toContain("28.0005");
    const [entry] = eventBridge.commandCalls(PutEventsCommand)[0]?.args[0].input.Entries ?? [];
    assertMatchesContract(JSON.parse(entry?.Detail ?? ""), "train-run-updated");
  });

  it("applies the fix to the train the passenger is on now", async () => {
    ddb.on(GetCommand, { TableName: "trips" }).resolves({
      Item: {
        tripId: "trip-1",
        legs: [
          { runId: "12001#2026-12-18", trainNumber: "12001" },
          { runId: "15002#2026-12-17", trainNumber: "15002" },
          { runId: "16003#2026-12-19", trainNumber: "16003" },
        ],
        verdict: { connections: [{ state: "MADE" }, { state: "AT_RISK" }] },
        ownerKeyHash: KEY_HASH,
      },
    });
    const { route } = setup();
    const result = await route(event("POST /trips/{tripId}/location", fix, "trip-1", AS_OWNER));

    expect(result.statusCode).toBe(202);
    const runReads = ddb
      .commandCalls(GetCommand)
      .map((c) => c.args[0].input)
      .filter((input) => input.TableName === "runs");
    // The next train is checked too, but it has no stop at the change, so it can't have left.
    expect(runReads.map((input) => input.Key?.pk)).toEqual([
      "RUN#16003#2026-12-19",
      "RUN#15002#2026-12-17",
    ]);
    expect(s3.commandCalls(GetObjectCommand)[0]?.args[0].input.Key).toBe("routes/15002.json");
    expect(ddb.commandCalls(UpdateCommand)[0]?.args[0].input.Key?.pk).toBe("RUN#15002#2026-12-17");
  });

  it("moves to the next train once it is due to have left the change station", async () => {
    // RailRadar is down, so the change isn't MADE yet, but the onward train left AAA at 19:00.
    ddb.on(GetCommand, { TableName: "trips" }).resolves({
      Item: {
        tripId: "trip-1",
        legs: [
          { runId: "11111#2026-12-18", trainNumber: "11111", fromStation: "XXX" },
          { runId: "12001#2026-12-18", trainNumber: "12001", fromStation: "AAA" },
        ],
        verdict: { connections: [{ state: "AT_RISK" }] },
        ownerKeyHash: KEY_HASH,
      },
    });
    const { route } = setup();
    const result = await route(event("POST /trips/{tripId}/location", fix, "trip-1", AS_OWNER));

    expect(result.statusCode).toBe(202);
    expect(ddb.commandCalls(UpdateCommand)[0]?.args[0].input.Key?.pk).toBe("RUN#12001#2026-12-18");
  });

  it("refuses a fix whose delay the train couldn't have reached", async () => {
    // RailRadar saw the train 5 min late at 19:00; an hour later it can't be 2 hours late.
    s3.on(GetObjectCommand).resolves({
      Body: {
        transformToString: async () =>
          JSON.stringify([
            { latitude: 28.0, longitude: 77.0, stationCode: "AAA", sequence: 1 },
            { latitude: 28.0, longitude: 77.6, stationCode: "CHG", sequence: 2 },
          ]),
      } as never,
    });
    // Just past AAA at 19:59, when the timetable had the train there at 18:00.
    const early = { ...fix, latitude: 28.0, longitude: 77.01 };
    const { route } = setup();
    const result = await route(event("POST /trips/{tripId}/location", early, "trip-1", AS_OWNER));

    expect(result.statusCode).toBe(422);
    expect(errorOf(result)).toMatchObject({ code: "FIX_IMPLAUSIBLE" });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(eventBridge.commandCalls(PutEventsCommand)).toHaveLength(0);
  });

  it("says when the current train's run isn't watched", async () => {
    ddb.on(GetCommand, { TableName: "runs" }).resolves({});
    const { route } = setup();
    const result = await route(event("POST /trips/{tripId}/location", fix, "trip-1", AS_OWNER));
    expect(result.statusCode).toBe(409);
    expect(errorOf(result)).toEqual({
      code: "RUN_NOT_WATCHED",
      message: "This trip's current train isn't being watched",
    });
  });

  it("rejects a fix far from the route", async () => {
    const { route } = setup();
    const result = await route(
      event("POST /trips/{tripId}/location", { ...fix, latitude: 28.2 }, "trip-1", AS_OWNER),
    );
    expect(errorOf(result)).toEqual({
      code: "NOT_ON_ROUTE",
      message: "You don't seem to be on your current train's route",
    });
  });

  it("rejects an old fix", async () => {
    const { route } = setup();
    const result = await route(
      event(
        "POST /trips/{tripId}/location",
        { ...fix, observedAt: "2026-12-18T19:00:00+05:30" },
        "trip-1",
        AS_OWNER,
      ),
    );
    expect(errorOf(result)).toMatchObject({ code: "FIX_TOO_OLD", field: "observedAt" });
  });
});

describe("changing a trip needs its owner key", () => {
  const fix = {
    latitude: 28.0005,
    longitude: 77.5,
    accuracyMeters: 30,
    observedAt: "2026-12-18T19:59:00+05:30",
  };
  const WRITES = [
    ["DELETE /trips/{tripId}", undefined],
    ["POST /trips/{tripId}/location", fix],
  ] as const;
  const trip = {
    tripId: "trip-1",
    legs: [{ runId: "12001#2026-12-18", trainNumber: "12001" }],
    ownerKeyHash: KEY_HASH,
  };

  /** Nothing was deleted, updated, sent to the engine, or looked up beyond the trip itself. */
  const expectNothingChanged = () => {
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(eventBridge.commandCalls(PutEventsCommand)).toHaveLength(0);
    expect(s3.commandCalls(GetObjectCommand)).toHaveLength(0);
    const tables = ddb.commandCalls(GetCommand).map((c) => c.args[0].input.TableName);
    expect(tables.filter((table) => table !== "trips")).toEqual([]);
  };

  beforeEach(() => {
    ddb.on(GetCommand, { TableName: "trips" }).resolves({ Item: trip });
  });

  it.each(WRITES)(
    "%s without a key answers 401 before reading anything",
    async (routeKey, body) => {
      const { route } = setup();
      const attempts: Record<string, string>[] = [
        {},
        { authorization: "Basic dXNlcjpwYXNz" },
        { authorization: "Bearer" },
      ];
      for (const headers of attempts) {
        const result = await route(event(routeKey, body, "trip-1", headers));
        expect(result.statusCode).toBe(401);
        expect(result.headers?.["www-authenticate"]).toBe("Bearer");
        expect(errorOf(result).code).toBe("OWNER_KEY_REQUIRED");
      }
      expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
      expectNothingChanged();
    },
  );

  it.each(WRITES)(
    "%s with another trip's key answers 403 and changes nothing",
    async (routeKey, body) => {
      const { route } = setup();
      const result = await route(
        event(routeKey, body, "trip-1", { authorization: `Bearer ${newOwnerKey()}` }),
      );
      expect(result.statusCode).toBe(403);
      expect(errorOf(result).code).toBe("NOT_TRIP_OWNER");
      expectNothingChanged();
    },
  );

  it.each(WRITES)("%s on a trip saved before owner keys answers 403", async (routeKey, body) => {
    ddb
      .on(GetCommand, { TableName: "trips" })
      .resolves({ Item: { ...trip, ownerKeyHash: undefined } });
    const { route } = setup();
    const result = await route(event(routeKey, body, "trip-1", AS_OWNER));
    expect(result.statusCode).toBe(403);
    expectNothingChanged();
  });

  it.each(WRITES)("%s on a missing trip answers 404, key or not", async (routeKey, body) => {
    ddb.on(GetCommand, { TableName: "trips" }).resolves({});
    const { route } = setup();
    const result = await route(event(routeKey, body, "trip-1", AS_OWNER));
    expect(result.statusCode).toBe(404);
    expect(errorOf(result).code).toBe("TRIP_NOT_FOUND");
  });

  it("accepts only the key whose hash was saved", () => {
    expect(isOwnerKey(KEY, KEY_HASH)).toBe(true);
    expect(isOwnerKey(newOwnerKey(), KEY_HASH)).toBe(false);
    expect(isOwnerKey(KEY_HASH, KEY_HASH)).toBe(false); // the hash itself is not a key
    expect(isOwnerKey(`${KEY}x`, KEY_HASH)).toBe(false);
    expect(isOwnerKey(KEY, null)).toBe(false);
    expect(isOwnerKey("", "")).toBe(false);
  });
});

describe("currentLeg", () => {
  const legs = [{ runId: "a" }, { runId: "b" }, { runId: "c" }] as unknown as Trip["legs"];
  const verdict = (...states: string[]) =>
    ({ connections: states.map((state) => ({ state })) }) as unknown as Trip["verdict"];

  it.each([
    ["the first train before any verdict", null, "a"],
    ["the first train while the first change is open", verdict("AT_RISK", "ON_TRACK"), "a"],
    ["the second train once the first change is made", verdict("MADE", "WATCH"), "b"],
    ["the last train once every change is made", verdict("MADE", "MADE"), "c"],
  ])("is %s", (_, tripVerdict, runId) => {
    expect(currentLeg({ legs, verdict: tripVerdict }).runId).toBe(runId);
  });
});
