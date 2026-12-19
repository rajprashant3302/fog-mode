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
import type { ApiErrorBody, CreateTripRequest, Trip } from "@fogmode/contracts";
import { assertMatchesContract } from "@fogmode/contracts/testing";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { EventPublisher } from "../../src/events/publisher";
import { createRouter, route as defaultRoute } from "../../src/handlers/trips-api";
import { RecordingsStore } from "../../src/storage/recordings";
import { RouteStore } from "../../src/storage/routes";
import { TrainRunsRepository } from "../../src/storage/train-runs";
import { TripsRepository } from "../../src/storage/trips";
import { TripsService } from "../../src/trips/service";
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

const RAILRADAR = {
  "/trains/12001/live?date=2026-12-18": () => ok(LEG1),
  "/trains/15002/live?date=2026-12-18": () => fail(422, "TRAIN_NOT_RUNNING"),
  "/trains/15002/live": () => ok(LEG2),
  "/trains/15002/live?date=2026-12-17": () => ok(LEG2),
  "/trains/12001/delay": () =>
    ok({ route: [{ stationCode: "CHG", arrivalDelayMinutes: 18, departureDelayMinutes: 20 }] }),
  "/trains/15002/delay": () => ok({ route: [] }),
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
  "/trains/between/CHG/DST?date=2026-12-18": () =>
    ok({
      trains: [
        {
          train: { number: "15002" },
          from: { departure: "23:50", day: 1 },
          to: { arrival: "06:00", day: 2 },
        },
      ],
    }),
  "/trains/between/CHG/DST?date=2026-12-19": () =>
    ok({
      trains: [
        {
          train: { number: "15010" },
          from: { departure: "04:30", day: 1 },
          to: { arrival: "09:00", day: 1 },
        },
      ],
    }),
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
  changeStation: "CHG",
  personFactor: "luggage",
  contact: { email: "rider@example.com" },
};

function setup(responses: Record<string, () => Response> = RAILRADAR) {
  const { client, calls } = fakeRailRadar(responses);
  const service = new TripsService({
    trips: new TripsRepository("trips", db),
    runs: new TrainRunsRepository("runs", db),
    recordings: new RecordingsStore("bucket", new S3Client({})),
    routes: new RouteStore("bucket", new S3Client({})),
    publisher: new EventPublisher("bus", new EventBridgeClient({})),
    railRadar: async () => client,
    clock: () => NOW,
    newTripId: () => "trip-1",
    retry: noSleep,
  });
  return { route: createRouter(() => service), calls };
}

const event = (routeKey: string, body?: unknown, tripId?: string) =>
  ({
    routeKey,
    body: body === undefined ? undefined : JSON.stringify(body),
    pathParameters: tripId ? { tripId } : undefined,
  }) as unknown as APIGatewayProxyEventV2;

const bodyOf = <T>(result: { body?: string }) => JSON.parse(result.body ?? "{}") as T;
const errorOf = (result: { body?: string }) => bodyOf<ApiErrorBody>(result).error;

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

describe("POST /trips", () => {
  it("checks both legs, works out start dates, and watches both runs", async () => {
    const { route } = setup();
    const result = await route(event("POST /trips", REQUEST));

    expect(result.statusCode).toBe(201);
    const trip = bodyOf<Trip>(result);
    assertMatchesContract(trip, "trip");
    expect(trip.legs.map((leg) => leg.runId)).toEqual(["12001#2026-12-18", "15002#2026-12-17"]);
    expect(trip.legs[0].coach).toBe("B3");
    expect(trip.contact).toEqual({
      email: "rider@example.com",
      telegramChatId: null,
      language: "en",
      phone: null,
      callConsent: false,
    });
    expect(trip.reference.coachPositions).toEqual({
      "12001#2026-12-18": { platform: "4", coachIndex: 2, totalCoaches: 2 },
      "15002#2026-12-17": null,
    });
    expect(trip.reference.alternatives.map((a) => a.trainNumber)).toEqual(["15010"]);
    expect(trip.expiresAt).toBe(Date.parse("2026-12-20T06:00:00+05:30") / 1000);

    const states = ddb.commandCalls(PutCommand).map((c) => c.args[0].input.Item ?? {});
    expect(
      states
        .filter((item) => item.sk === "STATE")
        .map((item) => [item.runId, item.pollStatus, item.focusAt]),
    ).toEqual([
      ["12001#2026-12-18", "ACTIVE", "2026-12-18T23:00:00+05:30"],
      ["15002#2026-12-17", "ACTIVE", "2026-12-18T23:50:00+05:30"],
    ]);
    expect(states.filter((item) => String(item.sk).startsWith("WATCH#"))).toHaveLength(2);

    const sent = eventBridge
      .commandCalls(PutEventsCommand)
      .flatMap((c) => c.args[0].input.Entries ?? []);
    expect(sent.map((e) => e.DetailType)).toEqual(["TrainRunUpdated", "TrainRunUpdated"]);
    for (const entry of sent)
      assertMatchesContract(JSON.parse(entry.Detail ?? ""), "train-run-updated");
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
    expect(errorOf(result).code).toBe("CONNECTION_IMPOSSIBLE");
  });

  it("validates before calling RailRadar", async () => {
    const { route, calls } = setup();
    const result = await route(event("POST /trips", { ...REQUEST, changeStation: "XYZ" }));
    expect(result.statusCode).toBe(400);
    expect(errorOf(result)).toMatchObject({ code: "VALIDATION_ERROR", field: "legs[0].toStation" });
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
    it("accepts telegramChatId alone without email or phone", async () => {
      const { route } = setup();
      const result = await route(
        event("POST /trips", { ...REQUEST, contact: { telegramChatId: "123456" } }),
      );
      expect(result.statusCode).toBe(201);
      expect(bodyOf<Trip>(result).contact).toEqual({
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
      const trip = bodyOf<Trip>(result);
      assertMatchesContract(trip, "trip");
      expect(trip.contact).toEqual({
        email: null,
        telegramChatId: null,
        language: "hi",
        phone: "+919876543210",
        callConsent: true,
      });
    });

    it("accepts a phone without callConsent and defaults callConsent to false", async () => {
      const { route } = setup();
      const result = await route(
        event("POST /trips", {
          ...REQUEST,
          contact: { phone: "+919876543210" },
        }),
      );
      expect(result.statusCode).toBe(201);
      expect(bodyOf<Trip>(result).contact).toEqual({
        email: null,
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
    const result = await route(event("DELETE /trips/{tripId}", undefined, "trip-1"));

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
    focusAt: null,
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
      Item: { tripId: "trip-1", legs: [{ runId: "12001#2026-12-18", trainNumber: "12001" }] },
    });
    ddb.on(GetCommand, { TableName: "runs" }).resolves({ Item: runState });
    s3.on(GetObjectCommand).resolves({
      Body: { transformToString: async () => JSON.stringify(route2) } as never,
    });
  });

  it("snaps the fix, estimates the delay and tells the engine", async () => {
    const { route } = setup();
    const result = await route(event("POST /trips/{tripId}/location", fix, "trip-1"));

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

  it("rejects a fix far from the route", async () => {
    const { route } = setup();
    const result = await route(
      event("POST /trips/{tripId}/location", { ...fix, latitude: 28.2 }, "trip-1"),
    );
    expect(errorOf(result).code).toBe("NOT_ON_ROUTE");
  });

  it("rejects an old fix", async () => {
    const { route } = setup();
    const result = await route(
      event(
        "POST /trips/{tripId}/location",
        { ...fix, observedAt: "2026-12-18T19:00:00+05:30" },
        "trip-1",
      ),
    );
    expect(errorOf(result)).toMatchObject({ code: "FIX_TOO_OLD", field: "observedAt" });
  });
});
