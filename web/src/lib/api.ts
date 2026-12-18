/** Client for the trips API (contracts/api/trips.openapi.yaml). Every page calls the API through here. */
import type {
  ApiErrorBody,
  CreateTripRequest,
  LocationAccepted,
  LocationFix,
  Trip,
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
      headers: { "content-type": "application/json", ...init.headers },
    });
  } catch {
    throw new ApiRequestError(0, "NETWORK_ERROR", "Can't reach Fog Mode. Check your connection.");
  }
  if (response.status === 204) return undefined as T;

  const body: unknown = await response.json().catch(() => undefined);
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

export const api = {
  createTrip: (trip: CreateTripRequest) =>
    request<Trip>("/trips", { method: "POST", body: JSON.stringify(trip) }),
  getTrip: (tripId: string) => request<Trip>(tripPath(tripId)),
  deleteTrip: (tripId: string) => request<void>(tripPath(tripId), { method: "DELETE" }),
  postLocation: (tripId: string, fix: LocationFix) =>
    request<LocationAccepted>(`${tripPath(tripId)}/location`, {
      method: "POST",
      body: JSON.stringify(fix),
    }),
};
