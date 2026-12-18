/**
 * Request and error bodies of the trips API. Mirrors the components in api/trips.openapi.yaml:
 * change both together. Responses that return a trip use the generated Trip type.
 */
import type { Trip } from "./generated/trip";

export interface CreateTripRequest {
  legs: [CreateTripLeg, CreateTripLeg];
  changeStation: string;
  personFactor: Trip["personFactor"];
  contact: {
    email?: string | null;
    telegramChatId?: string | null;
  };
}

export interface CreateTripLeg {
  trainNumber: string;
  fromStation: string;
  toStation: string;
  /** The date the passenger boards (YYYY-MM-DD). Ingest works out the train's start date. */
  travelDate: string;
  coach?: string | null;
}

export interface LocationFix {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  observedAt: string;
}

export interface ApiErrorBody {
  error: {
    /** Such as TRAIN_NOT_FOUND, STATION_NOT_ON_ROUTE, TRAIN_NOT_RUNNING or TRIP_NOT_FOUND. */
    code: string;
    message: string;
  };
}
