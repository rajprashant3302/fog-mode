/**
 * Request and error bodies of the trips API. Mirrors the components in api/trips.openapi.yaml:
 * change both together. Responses that return a trip use PublicTrip.
 */
import type { TrainRunUpdated } from "./generated/train-run-updated";
import type { Trip } from "./generated/trip";

/** Two to four trains. Each leg starts where the one before it ends: that station is a change. */
export interface CreateTripRequest {
  legs: CreateTripLeg[];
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

/** A trip as the API returns it: contact details masked, never the owner key's hash. */
export type PublicTrip = Omit<Trip, "ownerKeyHash">;

/**
 * The 201 body of POST /trips. `ownerKey` is sent this once and never again: deleting the trip
 * or sending a location for it needs it, as "Authorization: Bearer <ownerKey>".
 */
export interface CreatedTrip {
  trip: PublicTrip;
  /** 43 characters of base64url. */
  ownerKey: string;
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

/** One suggestion of GET /stations. */
export interface StationSuggestion {
  /** Such as "CNB": what a trip's legs carry. */
  code: string;
  /** Such as "Kanpur Central". */
  name: string;
  /** Set when the name is a typo or two from what was typed ("kanpru"), not a match for it. */
  closeMatch?: boolean;
}

/** The 200 body of GET /stations?q=: best matches first, empty when nothing matches. */
export interface StationSearchResponse {
  stations: StationSuggestion[];
}

export type ContactLanguage = "en" | "hi";

export interface PublicUser {
  userId: string;
  name: string;
  email: string;
  telegramUsername: string | null;
  phone: string | null;
  language: ContactLanguage;
  createdAt: string;
}

export interface SignupRequest {
  name: string;
  email: string;
  password: string;
  telegramUsername?: string | null;
  phone?: string | null;
  language?: ContactLanguage | null;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface AuthResponse {
  token: string;
  user: PublicUser;
}

export interface ApiErrorBody {
  error: {
    /**
     * Such as TRAIN_NOT_FOUND, STATION_NOT_ON_ROUTE, TRAIN_NOT_RUNNING, TRIP_NOT_FOUND, or
     * OWNER_KEY_REQUIRED (401) and NOT_TRIP_OWNER (403) when a change lacks the owner key.
     */
    code: string;
    message: string;
    /** The request field at fault, such as "legs[1].travelDate". */
    field?: string;
  };
}
