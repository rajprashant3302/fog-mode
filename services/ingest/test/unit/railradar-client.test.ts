import { describe, expect, it, vi } from "vitest";
import { RailRadarClient } from "../../src/railradar/client";
import { RailRadarError } from "../../src/railradar/errors";

const API_KEY = "test-key";

function clientReturning(response: Response | Error) {
  const fetch = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  const client = new RailRadarClient({
    apiKey: API_KEY,
    baseUrl: "https://api.example.test/v1/",
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  return { client, fetch };
}

const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

async function failure(promise: Promise<unknown>): Promise<RailRadarError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RailRadarError);
  return error as RailRadarError;
}

describe("RailRadarClient.get", () => {
  it("returns the body and sends the key as a bearer token", async () => {
    const { client, fetch } = clientReturning(
      jsonResponse(200, { success: true, data: { delayMinutes: 12 } }),
    );
    const body = await client.get("/trains/12345/live", { geometry: "true" });

    expect(body).toEqual({ success: true, data: { delayMinutes: 12 } });
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe("https://api.example.test/v1/trains/12345/live?geometry=true");
    expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${API_KEY}`);
  });

  it("turns the error envelope into a RailRadarError", async () => {
    const { client } = clientReturning(
      jsonResponse(404, {
        success: false,
        error: { code: "LIVE_DATA_UNAVAILABLE", message: "no fix" },
      }),
    );
    const error = await failure(client.get("/trains/12345/live"));
    expect(error.code).toBe("LIVE_DATA_UNAVAILABLE");
    expect(error.action).toBe("no_data");
  });

  it("keeps Retry-After on a rate limit", async () => {
    const { client } = clientReturning(
      jsonResponse(
        429,
        { success: false, error: { code: "TOO_MANY_REQUESTS" } },
        { "Retry-After": "30" },
      ),
    );
    const error = await failure(client.get("/trains/12345/live"));
    expect(error.action).toBe("back_off");
    expect(error.retryAfterSeconds).toBe(30);
  });

  it("treats a non-JSON gateway error as retryable", async () => {
    const { client } = clientReturning(new Response("<html>Bad Gateway</html>", { status: 502 }));
    const error = await failure(client.get("/trains/12345/live"));
    expect(error.code).toBe("HTTP_502");
    expect(error.action).toBe("retry");
  });

  it("reports a transport failure as TIMEOUT without leaking the key", async () => {
    const { client } = clientReturning(new TypeError("fetch failed"));
    const error = await failure(client.get("/trains/12345/live"));
    expect(error.code).toBe("TIMEOUT");
    expect(error.httpStatus).toBeNull();
    expect(error.message).not.toContain(API_KEY);
  });
});
