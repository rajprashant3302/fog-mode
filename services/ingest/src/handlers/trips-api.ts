/**
 * The trips HTTP API (contracts/api/trips.openapi.yaml), behind API Gateway HTTP API: trips, and
 * the station search the trip form uses while the passenger types. Also the Telegram bot's
 * webhook (telegram/webhook.ts), which only Telegram calls.
 *
 * Trigger: the routes of the trips API in infra/terraform/modules/ingest/api.tf. Owner: Mrinal.
 * API Gateway already matched the route, so event.routeKey ("POST /trips") picks the function.
 * The work is in trips/service.ts; this file only parses requests and shapes responses.
 * Changing a trip needs its owner key (trips/owner-key.ts); reading needs only the link.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import type {
  ApiErrorBody,
  CreatedTrip,
  PublicTrip,
  StationSearchResponse,
  Trip,
} from "@fogmode/contracts";
import middy from "@middy/core";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
  Context,
} from "aws-lambda";
import { bearerTokenOf } from "../auth/jwt";
import { AuthService } from "../auth/service";
import { logger, metrics, tracer } from "../lib/observability";
import { getServices } from "../lib/services";
import { StationDirectory } from "../stations/directory";
import { chatIdOf, isFromTelegram, replyWithChatId, SECRET_HEADER } from "../telegram/webhook";
import { ApiError } from "../trips/errors";
import { ownerKeyOf } from "../trips/owner-key";
import { TripsService } from "../trips/service";
import {
  parseCreateTripRequest,
  parseJsonBody,
  parseLocationFix,
  parseLoginRequest,
  parseSignupRequest,
  parseStationQuery,
  tripIdOf,
} from "../trips/validation";

export { ApiError };

type Result = APIGatewayProxyStructuredResultV2;

/** The bot, as the webhook uses it; tests pass their own. */
export interface TelegramBot {
  /** Null when this environment has no bot set up. */
  token: () => Promise<string | null>;
  replyWithChatId: (chatId: string) => Promise<void>;
}

/** What a route may use; each is built on first use, so a station search never builds TripsService. */
interface RouteContext {
  trips: () => TripsService;
  stations: () => StationDirectory;
  auth: () => AuthService;
  telegram: () => TelegramBot;
}
type Route = (event: APIGatewayProxyEventV2, context: RouteContext) => Promise<Result>;

/** Trips are personal: never cached. Station suggestions are public and may be. */
const json = (statusCode: number, body: unknown, cacheControl = "no-store"): Result => ({
  statusCode,
  headers: {
    "content-type": "application/json",
    "cache-control": cacheControl,
    // A 401 says which credential it wants: the owner key, as a bearer token.
    ...(statusCode === 401 ? { "www-authenticate": "Bearer" } : {}),
  },
  body: JSON.stringify(body),
});

const errorBody = (code: string, message: string, field?: string): ApiErrorBody => ({
  error: { code, message, ...(field ? { field } : {}) },
});

/**
 * Anyone with a trip's link can read it, so contact details go out masked: enough for the
 * passenger to recognise, not enough to reuse. The engine reads the real ones from DynamoDB.
 * The owner key's hash never goes out.
 */
export function publicTrip({ ownerKeyHash: _hash, ...trip }: Trip): PublicTrip {
  const { email, telegramChatId, phone, callConsent, language } = trip.contact;
  return {
    ...trip,
    contact: {
      email: email ? email.replace(/^(.)[^@]*@/, "$1***@") : null,
      telegramChatId: telegramChatId ? `***${telegramChatId.slice(-3)}` : null,
      // The number never goes out; the page only needs to know calls are on.
      phone: null,
      callConsent: Boolean(phone) && callConsent === true,
      ...(language ? { language } : {}),
    },
  };
}

const routes: Record<string, Route> = {
  "POST /auth/signup": async (event, { auth }) =>
    json(201, await auth().signup(parseSignupRequest(parseJsonBody(event)))),
  "POST /auth/login": async (event, { auth }) =>
    json(200, await auth().login(parseLoginRequest(parseJsonBody(event)))),
  "GET /auth/me": async (event, { auth }) =>
    json(200, { user: await auth().me(bearerTokenOf(event)) }),
  "POST /trips": async (event, { trips, auth }) => {
    const token = bearerTokenOf(event);
    const body = parseJsonBody(event);
    if (token) {
      const user = await auth().requireUser(token);
      const parsed = parseCreateTripRequest(body, { authenticated: true });
      const callConsent = Boolean(parsed.contact.callConsent);
      if (callConsent && !user.phone) {
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "Your account has no +91 mobile number saved for voice calls",
          "contact.callConsent",
        );
      }
      const { trip, ownerKey } = await trips().create({
        legs: parsed.legs,
        personFactor: parsed.personFactor,
        contact: {
          email: user.email,
          telegramChatId: parsed.contact.telegramChatId ?? null,
          language: user.language,
          phone: user.phone,
          callConsent,
        },
      });
      const response: CreatedTrip = { trip: publicTrip(trip), ownerKey };
      return json(201, response);
    }
    const { trip, ownerKey } = await trips().create(parseCreateTripRequest(body));
    const response: CreatedTrip = { trip: publicTrip(trip), ownerKey };
    return json(201, response);
  },
  "GET /trips/{tripId}": async (event, { trips }) =>
    json(200, publicTrip(await trips().get(tripIdOf(event)))),
  "DELETE /trips/{tripId}": async (event, { trips }) => {
    await trips().delete(tripIdOf(event), ownerKeyOf(event));
    return { statusCode: 204, headers: { "cache-control": "no-store" } };
  },
  "POST /trips/{tripId}/location": async (event, { trips }) => {
    const [tripId, ownerKey] = [tripIdOf(event), ownerKeyOf(event)];
    const fix = parseLocationFix(parseJsonBody(event));
    return json(202, await trips().shareLocation(tripId, ownerKey, fix));
  },
  "GET /stations": async (event, { stations }) => {
    const { q, limit } = parseStationQuery(event);
    const body: StationSearchResponse = { stations: await stations().search(q, limit) };
    return json(200, body, "public, max-age=3600");
  },
  "POST /telegram/webhook": async (event, { telegram }) => {
    const bot = telegram();
    const token = await bot.token();
    if (!token) return json(404, errorBody("ROUTE_NOT_FOUND", "No Telegram bot is set up"));
    if (!isFromTelegram(event.headers?.[SECRET_HEADER], token)) {
      return json(401, errorBody("UNAUTHORIZED", "Not from Telegram"));
    }
    const chatId = chatIdOf(parseJsonBody(event));
    // Always 200 once it is Telegram: any other answer makes it send the same update again.
    if (chatId) {
      await bot.replyWithChatId(chatId).catch((error: unknown) => {
        logger.warn("Could not send the chat ID", { error: String(error) });
      });
    }
    return { statusCode: 200, headers: { "cache-control": "no-store" } };
  },
};

/** The handler without middleware, with the services injected: tests pass their own. */
export function createRouter(
  getTrips: () => TripsService,
  getStations: () => StationDirectory = defaultStations,
  getAuth: () => AuthService = defaultAuth,
  getTelegram: () => TelegramBot = defaultTelegram,
) {
  const context: RouteContext = {
    trips: getTrips,
    stations: getStations,
    auth: getAuth,
    telegram: getTelegram,
  };
  return async function route(event: APIGatewayProxyEventV2): Promise<Result> {
    const handle = routes[event.routeKey];
    if (!handle) return json(404, errorBody("ROUTE_NOT_FOUND", `No route ${event.routeKey}`));
    try {
      return await handle(event, context);
    } catch (error) {
      if (error instanceof ApiError) {
        return json(error.status, errorBody(error.code, error.message, error.field));
      }
      logger.error("Unhandled error", { error });
      return json(500, errorBody("INTERNAL_ERROR", "Something went wrong"));
    }
  };
}

/** Time kept after the last RailRadar call to save the trip and answer. */
const RESERVED_MS = 5000;

// One request at a time per Lambda container, so the current request's deadline can live here.
let deadline = Number.POSITIVE_INFINITY;
let trips: TripsService | undefined;
let stations: StationDirectory | undefined;
let auth: AuthService | undefined;

function defaultStations(): StationDirectory {
  const { stationLists, railRadar } = getServices();
  stations ??= new StationDirectory({ store: stationLists, railRadar });
  return stations;
}

function defaultAuth(): AuthService {
  if (auth) return auth;
  const { users, jwtSecret } = getServices();
  if (!users || !jwtSecret) {
    throw new Error(
      "Missing USERS_TABLE_NAME or JWT_SECRET_PARAMETER configuration for auth routes",
    );
  }
  auth = new AuthService({ users, jwtSecret });
  return auth;
}

function defaultTelegram(): TelegramBot {
  const read = getServices().telegramBotToken;
  return {
    token: async () => (read ? read() : null),
    replyWithChatId: async (chatId) => {
      if (!read) return;
      await replyWithChatId(await read(), chatId);
    },
  };
}

export const route = createRouter(() => {
  trips ??= new TripsService({
    ...getServices(),
    retry: { timeLeftMs: () => deadline - Date.now() },
  });
  return trips;
});

/**
 * RailRadar calls stop in time to answer with our own 503 before the Lambda times out and API
 * Gateway answers with its own body instead.
 */
async function handle(event: APIGatewayProxyEventV2, context: Context): Promise<Result> {
  deadline = Date.now() + context.getRemainingTimeInMillis() - RESERVED_MS;
  return route(event);
}

export const handler = middy(handle)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger, { correlationIdPath: "requestContext.requestId" }))
  .use(logMetrics(metrics));
