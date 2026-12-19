/** Client for the trips API (contracts/api/trips.openapi.yaml). Every page calls the API through here. */
import type {
  ApiErrorBody,
  AuthResponse,
  CreatedTrip,
  CreateTripRequest,
  LocationAccepted,
  LocationFix,
  LoginRequest,
  PublicTrip,
  PublicUser,
  SignupRequest,
  StationSearchResponse,
} from "@fogmode/contracts";

const BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

export class ApiRequestError extends Error {
  override name = "ApiRequestError";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** The request field at fault, such as "legs[1].travelDate", when the API names one. */
    readonly field?: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      ...init,
      // Only requests with a body say so: a GET without it needs no CORS preflight.
      headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
    });
  } catch (error) {
    // A request the caller cancelled is not a network failure: let it surface as an AbortError.
    if (init.signal?.aborted) throw error;
    throw new ApiRequestError(0, "NETWORK_ERROR", "Can't reach Fog Mode. Check your connection.");
  }
  if (response.status === 204) return undefined as T;

  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok && body === undefined) {
    throw new ApiRequestError(
      response.status,
      "BAD_RESPONSE",
      "Fog Mode sent an unexpected answer",
    );
  }
  if (!response.ok) {
    const error = (body as Partial<ApiErrorBody> | undefined)?.error;
    throw new ApiRequestError(
      response.status,
      error?.code ?? `HTTP_${response.status}`,
      error?.message ?? "Something went wrong",
      error?.field,
    );
  }
  return body as T;
}

const tripPath = (tripId: string) => `/trips/${encodeURIComponent(tripId)}`;

/** Changing a trip needs the owner key POST /trips returned (lib/owner-key.ts). */
const asOwner = (ownerKey: string) => ({ authorization: `Bearer ${ownerKey}` });

export const api = {
  /** Create an account and receive a signed JWT session token. */
  signup: (payload: SignupRequest) =>
    request<AuthResponse>("/auth/signup", { method: "POST", body: JSON.stringify(payload) }),
  /** Sign in with email and password and receive a JWT session token. */
  login: (payload: LoginRequest) =>
    request<AuthResponse>("/auth/login", { method: "POST", body: JSON.stringify(payload) }),
  /** Verify the active JWT token and load the signed-in passenger profile. */
  me: (token: string, signal?: AbortSignal) =>
    request<{ user: PublicUser }>("/auth/me", {
      signal,
      headers: asOwner(token),
    }),
  /** The new trip and its owner key, which the API never sends again. */
  createTrip: (trip: CreateTripRequest, token?: string | null) =>
    request<CreatedTrip>("/trips", {
      method: "POST",
      body: JSON.stringify(trip),
      headers: token ? asOwner(token) : undefined,
    }),
  getTrip: (tripId: string, signal?: AbortSignal) =>
    request<PublicTrip>(tripPath(tripId), { signal }),
  deleteTrip: (tripId: string, ownerKey: string) =>
    request<void>(tripPath(tripId), { method: "DELETE", headers: asOwner(ownerKey) }),
  /** Stations matching what the passenger typed, best first (at most `limit`). */
  searchStations: (query: string, signal?: AbortSignal, limit = 8) =>
    request<StationSearchResponse>(
      `/stations?${new URLSearchParams({ q: query, limit: String(limit) })}`,
      { signal },
    ),
  postLocation: (tripId: string, ownerKey: string, fix: LocationFix) =>
    request<LocationAccepted>(`${tripPath(tripId)}/location`, {
      method: "POST",
      body: JSON.stringify(fix),
      headers: asOwner(ownerKey),
    }),
};
