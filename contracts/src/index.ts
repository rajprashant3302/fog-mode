/**
 * The contracts between ingest, engine and web.
 *
 * Event and data types are generated from the JSON Schemas (npm run generate), so the schemas
 * stay the single source of truth. Change a schema, regenerate, and both services' type checks
 * show what the change breaks.
 */
import type { AlertState } from "./generated/connection-risk-changed";
import type { Trip } from "./generated/trip";

export type {
  ApiErrorBody,
  AuthResponse,
  ContactLanguage,
  CreatedTrip,
  CreateTripLeg,
  CreateTripRequest,
  LocationAccepted,
  LocationFix,
  LoginRequest,
  PublicTrip,
  PublicUser,
  SignupRequest,
  StationSearchResponse,
  StationSuggestion,
} from "./api";
export type {
  AlertState,
  Alternative,
  ConnectionRiskChanged,
} from "./generated/connection-risk-changed";
export type {
  Exception as RunException,
  StationCode,
  Stop,
  TrainRunUpdated,
} from "./generated/train-run-updated";
export type {
  ConnectionReference,
  ConnectionVerdict,
  Leg,
  Reference,
  Trip,
  Verdict,
} from "./generated/trip";
export type { TripTick } from "./generated/trip-tick";
export { type Connection, connectionsOf, INSUFFICIENT_DATA_PREFIX } from "./journey";

export const SCHEMA_VERSION = 2;

export const EVENT_SOURCE = {
  ingest: "fogmode.ingest",
  engine: "fogmode.engine",
} as const;

export const DETAIL_TYPE = {
  trainRunUpdated: "TrainRunUpdated",
  tripTick: "TripTick",
  connectionRiskChanged: "ConnectionRiskChanged",
} as const;

export const ALERT_STATES = [
  "ON_TRACK",
  "WATCH",
  "AT_RISK",
  "LIKELY_MISSED",
  "MADE",
  "MISSED",
] as const satisfies readonly AlertState[];

export type PersonFactor = Trip["personFactor"];

/** Most trains a journey can have; one fewer than this is the most changes. */
export const MAX_LEGS = 4;
export const MIN_LEGS = 2;

/** The only trip fields the engine writes. IAM enforces the same list (infra/terraform/modules/engine). */
export const ENGINE_OWNED_TRIP_FIELDS = [
  "verdict",
  "alertState",
  "pushCount",
] as const satisfies readonly (keyof Trip)[];
