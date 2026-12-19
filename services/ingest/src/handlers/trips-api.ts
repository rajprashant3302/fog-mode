/**
 * The trips HTTP API (contracts/api/trips.openapi.yaml), behind API Gateway HTTP API.
 *
 * Trigger: the routes of the trips API in infra/terraform/modules/ingest/api.tf. Owner: Mrinal.
 * API Gateway already matched the route, so event.routeKey ("POST /trips") picks the function.
 * The work is in trips/service.ts; this file only parses requests and shapes responses.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import type { ApiErrorBody, Trip } from "@fogmode/contracts";
import middy from "@middy/core";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
  Context,
} from "aws-lambda";
import { logger, metrics, tracer } from "../lib/observability";
import { getServices } from "../lib/services";
import { ApiError } from "../trips/errors";
import { TripsService } from "../trips/service";
import {
  parseCreateTripRequest,
  parseJsonBody,
  parseLocationFix,
  tripIdOf,
} from "../trips/validation";

export { ApiError };

type Result = APIGatewayProxyStructuredResultV2;
type Route = (event: APIGatewayProxyEventV2, trips: TripsService) => Promise<Result>;

const json = (statusCode: number, body: unknown): Result => ({
  statusCode,
  headers: { "content-type": "application/json", "cache-control": "no-store" },
  body: JSON.stringify(body),
});

const errorBody = (code: string, message: string, field?: string): ApiErrorBody => ({
  error: { code, message, ...(field ? { field } : {}) },
});

/**
 * Anyone with a trip's link can read it, so contact details go out masked: enough for the
 * passenger to recognise, not enough to reuse. The engine reads the real ones from DynamoDB.
 */
export function publicTrip(trip: Trip): Trip {
  const { email, telegramChatId } = trip.contact;
  return {
    ...trip,
    contact: {
      email: email ? email.replace(/^(.)[^@]*@/, "$1***@") : null,
      telegramChatId: telegramChatId ? `***${telegramChatId.slice(-3)}` : null,
    },
  };
}

const routes: Record<string, Route> = {
  "POST /trips": async (event, trips) =>
    json(201, publicTrip(await trips.create(parseCreateTripRequest(parseJsonBody(event))))),
  "GET /trips/{tripId}": async (event, trips) =>
    json(200, publicTrip(await trips.get(tripIdOf(event)))),
  "DELETE /trips/{tripId}": async (event, trips) => {
    await trips.delete(tripIdOf(event));
    return { statusCode: 204 };
  },
  "POST /trips/{tripId}/location": async (event, trips) =>
    json(202, await trips.shareLocation(tripIdOf(event), parseLocationFix(parseJsonBody(event)))),
};

/** The handler without middleware, with the service injected: tests pass their own. */
export function createRouter(getTrips: () => TripsService) {
  return async function route(event: APIGatewayProxyEventV2): Promise<Result> {
    const handle = routes[event.routeKey];
    if (!handle) return json(404, errorBody("ROUTE_NOT_FOUND", `No route ${event.routeKey}`));
    try {
      return await handle(event, getTrips());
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
