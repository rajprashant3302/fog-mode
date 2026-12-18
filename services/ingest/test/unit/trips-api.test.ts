import type { ApiErrorBody } from "@fogmode/contracts";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { route } from "../../src/handlers/trips-api";

const request = (routeKey: string) => ({ routeKey }) as APIGatewayProxyEventV2;

function errorOf(result: Awaited<ReturnType<typeof route>>): ApiErrorBody["error"] {
  return (JSON.parse(result.body ?? "{}") as ApiErrorBody).error;
}

describe("trips API router", () => {
  it("answers unknown routes with 404 in the contract's error shape", async () => {
    const result = await route(request("PATCH /trips"));
    expect(result.statusCode).toBe(404);
    expect(errorOf(result).code).toBe("ROUTE_NOT_FOUND");
  });

  it.each([
    "POST /trips",
    "GET /trips/{tripId}",
    "DELETE /trips/{tripId}",
    "POST /trips/{tripId}/location",
  ])("routes %s", async (routeKey) => {
    const result = await route(request(routeKey));
    // Every route exists; until it is built it answers 501. Update this test as you build them.
    expect(result.statusCode).toBe(501);
    expect(errorOf(result).code).toBe("NOT_IMPLEMENTED");
  });
});
