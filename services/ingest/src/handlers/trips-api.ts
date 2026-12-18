/**
 * The trips HTTP API (contracts/api/trips.openapi.yaml), behind API Gateway HTTP API.
 *
 * Trigger: the routes of TripsApiFunction in template.yaml. Owner: Mrinal.
 * API Gateway already matched the route, so event.routeKey ("POST /trips") picks the function.
 */
import { injectLambdaContext } from "@aws-lambda-powertools/logger/middleware";
import { logMetrics } from "@aws-lambda-powertools/metrics/middleware";
import { captureLambdaHandler } from "@aws-lambda-powertools/tracer/middleware";
import type { ApiErrorBody } from "@fogmode/contracts";
import middy from "@middy/core";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { logger, metrics, tracer } from "../lib/observability";

type Result = APIGatewayProxyStructuredResultV2;
type Route = (event: APIGatewayProxyEventV2) => Promise<Result>;

/** An error the API returns as {"error": {"code", "message"}}, as the contract says. */
export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const json = (statusCode: number, body: unknown): Result => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const errorBody = (code: string, message: string): ApiErrorBody => ({ error: { code, message } });

const notImplemented = () => new ApiError(501, "NOT_IMPLEMENTED", "Not implemented yet");

/**
 * Validate both legs, fetch reference data, save the trip and start watching both runs.
 *
 * Validation, in this order, each with its own error code for the form to show:
 *   - each train number exists (TRAIN_NOT_FOUND)
 *   - each leg runs on its date; on TRAIN_NOT_RUNNING offer details.candidates
 *   - the change station is on both routes, and leg 1 arrives before leg 2 leaves
 * Then fetch the delay profiles, coach positions and alternatives into trip.reference, write the
 * trip, add a WATCH item and an ACTIVE STATE item for each run, and return 201.
 */
async function createTrip(_event: APIGatewayProxyEventV2): Promise<Result> {
  throw notImplemented(); // TODO(mrinal)
}

async function getTrip(_event: APIGatewayProxyEventV2): Promise<Result> {
  throw notImplemented(); // TODO(mrinal): TripsRepository.get, 404 TRIP_NOT_FOUND if missing.
}

async function deleteTrip(_event: APIGatewayProxyEventV2): Promise<Result> {
  // TODO(mrinal): delete the trip and its WATCH items; stop polling runs nobody watches.
  throw notImplemented();
}

async function postLocation(_event: APIGatewayProxyEventV2): Promise<Result> {
  // TODO(mrinal): validate the fix, snapToRoute, and emit TrainRunUpdated with source "phone".
  // Store only the snapped position, never the raw coordinates.
  throw notImplemented();
}

const routes: Record<string, Route> = {
  "POST /trips": createTrip,
  "GET /trips/{tripId}": getTrip,
  "DELETE /trips/{tripId}": deleteTrip,
  "POST /trips/{tripId}/location": postLocation,
};

/** Exported for tests: the handler without middleware. */
export async function route(event: APIGatewayProxyEventV2): Promise<Result> {
  const handle = routes[event.routeKey];
  if (!handle) return json(404, errorBody("ROUTE_NOT_FOUND", `No route ${event.routeKey}`));
  try {
    return await handle(event);
  } catch (error) {
    if (error instanceof ApiError) return json(error.status, errorBody(error.code, error.message));
    logger.error("Unhandled error", { error });
    return json(500, errorBody("INTERNAL_ERROR", "Something went wrong"));
  }
}

export const handler = middy(route)
  .use(captureLambdaHandler(tracer))
  .use(injectLambdaContext(logger, { correlationIdPath: "requestContext.requestId" }))
  .use(logMetrics(metrics));
