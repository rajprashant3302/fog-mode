import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { S3Client } from "@aws-sdk/client-s3";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
} from "@aws-sdk/lib-dynamodb";
import type { ApiErrorBody, AuthResponse, CreatedTrip, PublicUser } from "@fogmode/contracts";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { signJwt, verifyJwt } from "../../src/auth/jwt";
import { hashPassword, verifyPassword } from "../../src/auth/password";
import { AuthService } from "../../src/auth/service";
import { EventPublisher } from "../../src/events/publisher";
import { createRouter } from "../../src/handlers/trips-api";
import type { StationDirectory } from "../../src/stations/directory";
import { RecordingsStore } from "../../src/storage/recordings";
import { RouteStore } from "../../src/storage/routes";
import { TrainRunsRepository } from "../../src/storage/train-runs";
import { TripsRepository } from "../../src/storage/trips";
import { type UserRecord, UsersRepository } from "../../src/storage/users";
import { TripsService } from "../../src/trips/service";
import { fail, fakeRailRadar, liveData, noSleep, ok } from "../fixtures/railradar";

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const eventBridge = mockClient(EventBridgeClient);
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const JWT_SECRET = "test-jwt-signing-secret-of-32-chars-or-more";
const NOW = new Date("2026-12-19T14:00:00Z");

const LEG1 = liveData({
  trainNumber: "12001",
  startDate: "2026-12-19",
  stops: [
    { code: "NDLS", seq: 1, dep: "2026-12-19T18:00:00+05:30" },
    { code: "CNB", seq: 2, arr: "2026-12-19T22:00:00+05:30" },
  ],
});
const LEG2 = liveData({
  trainNumber: "15002",
  startDate: "2026-12-19",
  stops: [
    { code: "CNB", seq: 1, dep: "2026-12-19T22:45:00+05:30" },
    { code: "GKP", seq: 2, arr: "2026-12-20T05:00:00+05:30" },
  ],
});

function setup() {
  const usersById = new Map<string, UserRecord>();
  const savedTrips: Record<string, unknown>[] = [];

  ddb.on(QueryCommand).callsFake(async (input) => {
    const email = input.ExpressionAttributeValues?.[":email"];
    if (typeof email === "string") {
      const match = [...usersById.values()].find((u) => u.email === email);
      return { Items: match ? [match] : [] };
    }
    return { Items: [] };
  });

  // Email claim items live beside the users, keyed "EMAIL#<email>".
  const claims = new Map<string, Record<string, unknown>>();

  ddb.on(GetCommand).callsFake(async (input) => {
    const userId = input.Key?.userId;
    if (typeof userId === "string") {
      return { Item: claims.get(userId) ?? usersById.get(userId) };
    }
    return { Item: undefined };
  });

  // All-or-nothing, failing the way DynamoDB does when a condition on a claim fails.
  ddb.on(TransactWriteCommand).callsFake(async (input: TransactWriteCommandInput) => {
    const puts = (input.TransactItems ?? []).map(
      (entry) => (entry.Put?.Item ?? {}) as Record<string, unknown>,
    );
    const reasons = puts.map((item) =>
      claims.has(String(item.userId)) || usersById.has(String(item.userId))
        ? { Code: "ConditionalCheckFailed" }
        : { Code: "None" },
    );
    if (reasons.some((reason) => reason.Code !== "None")) {
      throw new TransactionCanceledException({
        message: "Transaction cancelled",
        $metadata: {},
        CancellationReasons: reasons,
      });
    }
    for (const item of puts) {
      const key = String(item.userId);
      if (key.startsWith("EMAIL#")) claims.set(key, item);
      else usersById.set(key, item as unknown as UserRecord);
    }
    return {};
  });

  ddb.on(PutCommand).callsFake(async (input) => {
    const item = input.Item as Record<string, unknown> | undefined;
    if (input.TableName === "users" && item && typeof item.userId === "string") {
      usersById.set(item.userId, item as unknown as UserRecord);
    } else if (input.TableName === "trips" && item && typeof item.tripId === "string") {
      savedTrips.push(item);
    }
    return {};
  });

  s3.resolves({});
  eventBridge.resolves({});

  const { client } = fakeRailRadar({
    "/trains/12001/live?date=2026-12-19": () => ok(LEG1),
    "/trains/15002/live?date=2026-12-19": () => ok(LEG2),
    "/trains/12001/delay-profile": () => fail(404, "NOT_FOUND"),
    "/trains/15002/delay-profile": () => fail(404, "NOT_FOUND"),
    "/trains/12001/coach-position": () => fail(404, "NOT_FOUND"),
    "/trains/15002/coach-position": () => fail(404, "NOT_FOUND"),
    "/trains/between/CNB/GKP?date=2026-12-19": () => ok({ trains: [], date: "2026-12-19" }),
  });

  const tripsService = new TripsService({
    trips: new TripsRepository("trips", db),
    runs: new TrainRunsRepository("runs", db),
    recordings: new RecordingsStore("bucket", new S3Client({})),
    routes: new RouteStore("bucket", new S3Client({})),
    publisher: new EventPublisher("bus", new EventBridgeClient({})),
    railRadar: async () => client,
    clock: () => NOW,
    newTripId: () => "trip-auth-1",
    retry: noSleep,
  });

  const usersRepo = new UsersRepository("users", db);
  const authService = new AuthService({
    users: usersRepo,
    jwtSecret: JWT_SECRET,
    clock: () => NOW,
    newUserId: () => `user-${usersById.size + 1}`,
  });

  const route = createRouter(
    () => tripsService,
    () => ({ search: async () => [] }) as unknown as StationDirectory,
    () => authService,
  );

  return { route, usersById, savedTrips };
}

function event(
  routeKey: string,
  body?: unknown,
  headers: Record<string, string> = {},
): APIGatewayProxyEventV2 {
  return {
    routeKey,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
  } as APIGatewayProxyEventV2;
}

const bodyOf = <T>(res: APIGatewayProxyStructuredResultV2): T => JSON.parse(res.body ?? "{}") as T;

beforeEach(() => {
  ddb.reset();
  s3.reset();
  eventBridge.reset();
});

describe("password and JWT helpers", () => {
  it("hashes and verifies passwords with scrypt", () => {
    const hash = hashPassword("fog-secret-123");
    expect(hash.startsWith("scrypt:")).toBe(true);
    expect(verifyPassword("fog-secret-123", hash)).toBe(true);
    expect(verifyPassword("wrong-password", hash)).toBe(false);
  });

  it("signs, verifies, and rejects tampered or expired JWTs", () => {
    const token = signJwt({ sub: "u-1", email: "a@b.com", name: "Prashant" }, JWT_SECRET, {
      nowSeconds: 1000,
      ttlSeconds: 60,
    });
    expect(verifyJwt(token, JWT_SECRET, 1020)).toMatchObject({
      sub: "u-1",
      email: "a@b.com",
      name: "Prashant",
    });
    expect(verifyJwt(`${token}x`, JWT_SECRET, 1020)).toBeNull();
    expect(verifyJwt(token, "wrong-secret", 1020)).toBeNull();
    expect(verifyJwt(token, JWT_SECRET, 1060)).toBeNull();
  });

  it("rejects tokens that start in the future or outlive a session", () => {
    const subject = { sub: "u-1", email: "a@b.com", name: "Ravi" };
    const tooLong = signJwt(subject, JWT_SECRET, { nowSeconds: 1000, ttlSeconds: 400 * 86_400 });
    expect(verifyJwt(tooLong, JWT_SECRET, 1020)).toBeNull();
    const future = signJwt(subject, JWT_SECRET, { nowSeconds: 5000, ttlSeconds: 60 });
    expect(verifyJwt(future, JWT_SECRET, 1000)).toBeNull();
  });

  it("refuses to sign with a short secret", async () => {
    const users = {
      create: async () => {},
      get: async () => undefined,
      getByEmail: async () => undefined,
    };
    const auth = new AuthService({ users, jwtSecret: async () => "short" });
    await expect(
      auth.signup({ name: "Ravi", email: "ravi@example.com", password: "fog-secret-123" }),
    ).rejects.toThrow(/at least 32 characters/);
  });
});

describe("auth API and JWT-authenticated trip creation", () => {
  it("lets only one of two simultaneous signups have an email", async () => {
    const { route, usersById } = setup();
    // The by-email index lags, so neither signup sees the other one there.
    ddb.on(QueryCommand).resolves({ Items: [] });
    const signup = (name: string) =>
      route(
        event("POST /auth/signup", { name, email: "Same@Example.com", password: "fog-secret-123" }),
      );

    const statuses = (await Promise.all([signup("Ravi"), signup("Asha")])).map((r) => r.statusCode);

    expect(statuses.sort()).toEqual([201, 409]);
    expect(usersById.size).toBe(1);
  });

  it("signs up a user in the Users table, logs in with JWT, and checks /auth/me", async () => {
    const { route, usersById } = setup();

    const signup = await route(
      event("POST /auth/signup", {
        name: "Prashant Raj",
        email: "Prashant@Example.com",
        password: "password123",
        telegramUsername: "prashant_tg",
        phone: "+916203975552",
        language: "hi",
      }),
    );

    expect(signup.statusCode).toBe(201);
    const created = bodyOf<AuthResponse>(signup);
    expect(created.token.split(".")).toHaveLength(3);
    expect(created.user).toMatchObject({
      userId: "user-1",
      name: "Prashant Raj",
      email: "prashant@example.com",
      telegramUsername: "@prashant_tg",
      phone: "+916203975552",
      language: "hi",
    });
    expect(created.user).not.toHaveProperty("passwordHash");
    expect(usersById.get("user-1")?.passwordHash.startsWith("scrypt:")).toBe(true);

    // Duplicate email rejected cleanly.
    const dup = await route(
      event("POST /auth/signup", {
        name: "Other",
        email: "prashant@example.com",
        password: "password123",
      }),
    );
    expect(dup.statusCode).toBe(409);
    expect(bodyOf<ApiErrorBody>(dup).error).toMatchObject({ code: "EMAIL_IN_USE", field: "email" });

    // Login fails on bad password.
    const badLogin = await route(
      event("POST /auth/login", { email: "prashant@example.com", password: "nope" }),
    );
    expect(badLogin.statusCode).toBe(401);

    // Login succeeds and issues a JWT token accepted by /auth/me.
    const login = await route(
      event("POST /auth/login", { email: "prashant@example.com", password: "password123" }),
    );
    expect(login.statusCode).toBe(200);
    const loggedIn = bodyOf<AuthResponse>(login);

    const me = await route(
      event("GET /auth/me", undefined, { authorization: `Bearer ${loggedIn.token}` }),
    );
    expect(me.statusCode).toBe(200);
    expect(bodyOf<{ user: PublicUser }>(me).user.email).toBe("prashant@example.com");
  });

  it("lets a logged-in user create a trip with only train info and phone-alert boolean checkbox", async () => {
    const { route, savedTrips } = setup();

    const signup = await route(
      event("POST /auth/signup", {
        name: "Prashant",
        email: "prashant@example.com",
        password: "password123",
        phone: "+916203975552",
        language: "hi",
      }),
    );
    const { token } = bodyOf<AuthResponse>(signup);

    const res = await route(
      event(
        "POST /trips",
        {
          legs: [
            {
              trainNumber: "12001",
              fromStation: "NDLS",
              toStation: "CNB",
              travelDate: "2026-12-19",
              coach: null,
            },
            {
              trainNumber: "15002",
              fromStation: "CNB",
              toStation: "GKP",
              travelDate: "2026-12-19",
              coach: null,
            },
          ],
          personFactor: "light",
          contact: { callConsent: true },
        },
        { authorization: `Bearer ${token}` },
      ),
    );

    expect(res.statusCode).toBe(201);
    expect(bodyOf<CreatedTrip>(res).trip.tripId).toBe("trip-auth-1");
    expect(savedTrips[0]?.contact).toEqual({
      email: "prashant@example.com",
      telegramChatId: null,
      language: "hi",
      phone: "+916203975552",
      callConsent: true,
    });
  });

  it("rejects callConsent true when the logged-in user has no phone saved", async () => {
    const { route } = setup();

    const signup = await route(
      event("POST /auth/signup", {
        name: "No Phone User",
        email: "nophone@example.com",
        password: "password123",
      }),
    );
    const { token } = bodyOf<AuthResponse>(signup);

    const res = await route(
      event(
        "POST /trips",
        {
          legs: [
            {
              trainNumber: "12001",
              fromStation: "NDLS",
              toStation: "CNB",
              travelDate: "2026-12-19",
            },
            {
              trainNumber: "15002",
              fromStation: "CNB",
              toStation: "GKP",
              travelDate: "2026-12-19",
            },
          ],
          personFactor: "light",
          contact: { callConsent: true },
        },
        { authorization: `Bearer ${token}` },
      ),
    );

    expect(res.statusCode).toBe(400);
    expect(bodyOf<ApiErrorBody>(res).error.field).toBe("contact.callConsent");
  });
});
