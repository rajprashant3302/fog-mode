/**
 * Request and error bodies of the trips API. Mirrors the components in api/trips.openapi.yaml:
 * change both together. Responses that return a trip use the generated Trip type.
 */
import type { TrainRunUpdated } from "./generated/train-run-updated";
import type { Trip } from "./generated/trip";

export interface CreateTripRequest {
  legs: [CreateTripLeg, CreateTripLeg];
  changeStation: string;
  personFactor: Trip["personFactor"];
  contact: {
    email?: string | null;
    telegramChatId?: string | null;
    language?: "en" | "hi" | null;
    phone?: string | null;
    callConsent?: boolean | null;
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

/** The 202 body of POST /trips/{tripId}/location: what the engine was told. */
export interface LocationAccepted {
  source: TrainRunUpdated["source"];
  lastStation: TrainRunUpdated["lastStation"];
  delayMinutes: number | null;
}

export interface ApiErrorBody {
  error: {
    /** Such as TRAIN_NOT_FOUND, STATION_NOT_ON_ROUTE, TRAIN_NOT_RUNNING or TRIP_NOT_FOUND. */
    code: string;
    message: string;
    /** The request field at fault, such as "legs[1].travelDate". */
    field?: string;
  };
}
