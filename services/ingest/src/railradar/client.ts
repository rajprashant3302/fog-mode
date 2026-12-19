/**
 * HTTP client for the RailRadar API (https://railradar.in/docs). The only code in the repository
 * that calls RailRadar: both services share one key and one quota (docs/adr/0002).
 *
 * Plans: free is 500 requests a month and 30 a minute; developer is 30,000 a month and 120 a
 * minute. The poller decides how often to call; this client never retries on its own.
 */
import { getParameter } from "@aws-lambda-powertools/parameters/ssm";
import { RailRadarError } from "./errors";

export type JsonObject = Record<string, unknown>;

/** A healthy RailRadar answers in well under a second; past this, give up and maybe retry. */
export const REQUEST_TIMEOUT_MS = 5000;

// Train numbers can contain spaces and "/", such as "7-SPL 1".
const enc = encodeURIComponent;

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
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** Read the key from SSM (SecureString), cached for five minutes per container. */
  static async fromSsm(parameterName: string, baseUrl: string): Promise<RailRadarClient> {
    const apiKey = await getParameter(parameterName, { decrypt: true, maxAge: 300 });
    if (!apiKey) throw new Error(`SSM parameter ${parameterName} is empty`);
    return new RailRadarClient({ apiKey, baseUrl });
  }

  /**
   * GET /trains/{n}/live: delay, lastUpdatedAt, per-stop times and platforms, exceptions.
   * `startDate` is the day the train leaves its source; omit it to get the current run.
   */
  getLive(trainNumber: string, startDate?: string): Promise<JsonObject> {
    return this.get(`/trains/${enc(trainNumber)}/live`, startDate ? { date: startDate } : {});
  }

  /** GET /trains/{n}/delay: average delay at each stop, from history. No date parameter. */
  getDelayProfile(trainNumber: string): Promise<JsonObject> {
    return this.get(`/trains/${enc(trainNumber)}/delay`);
  }

  /**
   * GET /trains/{n}/coaches/{station}: platform and coach order at that station, already turned
   * round where the engine reverses. Platform is null where the train doesn't stop.
   */
  getCoachPosition(trainNumber: string, stationCode: string): Promise<JsonObject> {
    return this.get(`/trains/${enc(trainNumber)}/coaches/${enc(stationCode)}`);
  }

  /** GET /trains/between/{from}/{to}: direct trains, on the date they leave `from`. */
  getTrainsBetween(fromCode: string, toCode: string, date: string): Promise<JsonObject> {
    return this.get(`/trains/between/${enc(fromCode)}/${enc(toCode)}`, { date });
  }

  /** GET /trains/{n}/route: track geometry (GeoJSON, [lng, lat]) and station coordinates. */
  getRoute(trainNumber: string): Promise<JsonObject> {
    return this.get(`/trains/${enc(trainNumber)}/route`, { format: "geojson", stops: "true" });
  }

  /**
   * GET /lookup/stations/compressed: every station as "CODE|Name" lines, stations in use first
   * (meta.activeStationCount of them). One call a week at most: the trips Lambda caches it in S3.
   */
  getStationList(): Promise<JsonObject> {
    return this.get("/lookup/stations/compressed", { lang: "en" });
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
