/**
 * The trips HTTP API (contracts/api/trips.openapi.yaml), behind API Gateway HTTP API.
 *
 * Trigger: the routes of TripsApiFunction in template.yaml. Owner: Mrinal.
 * API Gateway already matched the route, so event.routeKey ("POST /trips") picks the function.
 * The work is in trips/service.ts; this file only parses requests and shapes responses.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import type { ApiErrorBody } from "@fogmode/contracts";
import middy from "@middy/core";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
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

const routes: Record<string, Route> = {
  "POST /trips": async (event, trips) =>
    json(201, await trips.create(parseCreateTripRequest(parseJsonBody(event)))),
  "GET /trips/{tripId}": async (event, trips) => json(200, await trips.get(tripIdOf(event))),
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

let trips: TripsService | undefined;
export const route = createRouter(() => {
  trips ??= new TripsService(getServices());
  return trips;
});

export const handler = middy(route)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger, { correlationIdPath: "requestContext.requestId" }))
  .use(logMetrics(metrics));
