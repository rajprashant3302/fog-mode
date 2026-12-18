/**
 * HTTP client for the RailRadar API (https://railradar.in/docs). The only code in the repository
 * that calls RailRadar: both services share one key and one quota (docs/adr/0002).
 *
 * Plans: free is 500 requests a month and 30 a minute; developer is 30,000 a month and 120 a
 * minute. The poller decides how often to call; this client never retries on its own.
 */
import { getParameter } from "@aws-lambda-powertools/parameters/ssm";
import { notImplemented } from "../lib/not-implemented";
import { RailRadarError } from "./errors";

export type JsonObject = Record<string, unknown>;

export interface RailRadarClientOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class RailRadarClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: RailRadarClientOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** Read the key from SSM (SecureString), cached for five minutes per container. */
  static async fromSsm(parameterName: string, baseUrl: string): Promise<RailRadarClient> {
    const apiKey = await getParameter(parameterName, { decrypt: true, maxAge: 300 });
    if (!apiKey) throw new Error(`SSM parameter ${parameterName} is empty`);
    return new RailRadarClient({ apiKey, baseUrl });
  }

  /**
   * GET /trains/{trainNumber}/live with geometry=true: delayMinutes, lastUpdatedAt, trackingMode,
   * per-stop actual times and platforms, and exceptions such as cancellations.
   */
  async getLive(_trainNumber: string, _startDate: string): Promise<JsonObject> {
    // TODO(mrinal): confirm the journey date parameter in the RailRadar docs, then call this.get.
    return notImplemented("RailRadarClient.getLive");
  }

  /** GET /trains/{trainNumber}/delay: average delay at each stop, from history. */
  async getDelayProfile(_trainNumber: string): Promise<JsonObject> {
    return notImplemented("RailRadarClient.getDelayProfile");
  }

  /**
   * GET /trains/{trainNumber}/coaches/{stationCode}: platform and coach order. Platform is null at
   * stations the train passes without stopping, and the order can be reversed at some stations.
   */
  async getCoachPosition(_trainNumber: string, _stationCode: string): Promise<JsonObject> {
    return notImplemented("RailRadarClient.getCoachPosition");
  }

  /** GET /trains/between/{from}/{to}: scheduled trains, for the next-train list. */
  async getTrainsBetween(_fromCode: string, _toCode: string): Promise<JsonObject> {
    return notImplemented("RailRadarClient.getTrainsBetween");
  }

  /** GET a path and return the JSON body, or throw RailRadarError. Never logs the key. */
  async get(path: string, params: Record<string, string> = {}): Promise<JsonObject> {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new RailRadarError({
        code: "TIMEOUT",
        httpStatus: null,
        message: error instanceof Error ? error.name : "fetch failed",
      });
    }

    if (!response.ok) throw await errorFrom(response);

    const body: unknown = await response.json().catch(() => undefined);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new RailRadarError({
        code: "INVALID_RESPONSE",
        httpStatus: response.status,
        message: "body is not a JSON object",
      });
    }
    return body as JsonObject;
  }
}

async function errorFrom(response: Response): Promise<RailRadarError> {
  const payload: unknown = await response.json().catch(() => undefined);
  const error =
    typeof payload === "object" && payload !== null && "error" in payload
      ? (payload.error as Record<string, unknown> | null)
      : null;
  const details = error?.details;
  const retryAfter = response.headers.get("Retry-After") ?? "";

  return new RailRadarError({
    code: typeof error?.code === "string" ? error.code : `HTTP_${response.status}`,
    httpStatus: response.status,
    message: typeof error?.message === "string" ? error.message : "",
    details:
      typeof details === "object" && details !== null ? (details as Record<string, unknown>) : {},
    retryAfterSeconds: /^\d+$/.test(retryAfter) ? Number(retryAfter) : null,
  });
}
