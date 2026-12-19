/**
 * Check request bodies of the trips API (contracts/api/trips.openapi.yaml) before any work is
 * done. Each failure names the field, so the form can show the message next to it.
 */
import {
  type CreateTripLeg,
  type CreateTripRequest,
  type LocationFix,
  MAX_LEGS,
  MIN_LEGS,
  type PersonFactor,
} from "@fogmode/contracts";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { isDate, parseIso } from "../lib/clock";
import { DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LENGTH, MAX_SEARCH_LIMIT } from "../stations/catalog";
import { ApiError, ordinal } from "./errors";

const TRAIN_NUMBER = /^[0-9A-Za-z _/-]{1,20}$/;
const STATION_CODE = /^[A-Z0-9]{1,10}$/;
const COACH = /^[A-Z0-9]{1,6}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TELEGRAM_CHAT_ID = /^-?\d{1,20}$/;
const INDIAN_PHONE = /^\+91[0-9]{10}$/;
const TRIP_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PERSON_FACTORS: readonly PersonFactor[] = ["light", "luggage", "elderly", "wheelchair"];
const CONTACT_LANGUAGES = ["en", "hi"] as const;
type ContactLanguage = (typeof CONTACT_LANGUAGES)[number];

const invalid = (field: string, message: string) =>
  new ApiError(400, "VALIDATION_ERROR", message, field);

type Fields = Record<string, unknown>;

function fields(value: unknown, field: string): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid(field, `${field} must be an object`);
  }
  return value as Fields;
}

function text(value: unknown, field: string, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw invalid(field, `Enter the ${label}`);
  return value.trim();
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function stationCode(value: unknown, field: string, label: string): string {
  const station = text(value, field, label).toUpperCase();
  if (!STATION_CODE.test(station))
    throw invalid(field, `Use the station code for the ${label}, such as NDLS`);
  return station;
}

function number(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw invalid(field, `${field} must be a number from ${min} to ${max}`);
  }
  return value;
}

export function parseJsonBody(event: APIGatewayProxyEventV2): unknown {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body ?? "", "base64").toString("utf8")
    : (event.body ?? "");
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, "INVALID_JSON", "The request body must be JSON");
  }
}

/** The query of GET /stations?q=&limit=. */
export function parseStationQuery(event: APIGatewayProxyEventV2): { q: string; limit: number } {
  const params = event.queryStringParameters ?? {};
  const q = (params.q ?? "").trim();
  if (!q) throw invalid("q", "Type part of a station's name or code");
  if (q.length > MAX_SEARCH_LENGTH) {
    throw invalid("q", `Keep the search under ${MAX_SEARCH_LENGTH} characters`);
  }
  if (params.limit === undefined) return { q, limit: DEFAULT_SEARCH_LIMIT };
  const limit = /^\d{1,3}$/.test(params.limit) ? Number(params.limit) : 0;
  if (limit < 1 || limit > MAX_SEARCH_LIMIT) {
    throw invalid("limit", `Ask for 1 to ${MAX_SEARCH_LIMIT} stations`);
  }
  return { q, limit };
}

export function tripIdOf(event: APIGatewayProxyEventV2): string {
  const tripId = event.pathParameters?.tripId ?? "";
  if (!TRIP_ID.test(tripId)) throw new ApiError(404, "TRIP_NOT_FOUND", "No such trip");
  return tripId;
}

function parseLeg(value: unknown, index: number): CreateTripLeg {
  const field = `legs[${index}]`;
  const leg = fields(value, field);
  const which = `${ordinal(index)} train`;

  const trainNumber = text(leg.trainNumber, `${field}.trainNumber`, `${which}'s number`);
  if (!TRAIN_NUMBER.test(trainNumber)) {
    throw invalid(`${field}.trainNumber`, `The ${which}'s number looks wrong`);
  }
  const travelDate = text(leg.travelDate, `${field}.travelDate`, `${which}'s date`);
  if (!isDate(travelDate))
    throw invalid(`${field}.travelDate`, `The ${which}'s date must be YYYY-MM-DD`);

  const coach = optionalText(leg.coach)?.toUpperCase() ?? null;
  if (coach && !COACH.test(coach))
    throw invalid(`${field}.coach`, "Use the coach code from the ticket, such as B3");

  return {
    trainNumber: trainNumber.toUpperCase(),
    fromStation: stationCode(
      leg.fromStation,
      `${field}.fromStation`,
      `${which}'s boarding station`,
    ),
    toStation: stationCode(leg.toStation, `${field}.toStation`, `${which}'s destination`),
    travelDate,
    coach,
  };
}

/**
 * The trains must form one journey: each starts where the one before it ends, and no station
 * comes up twice, so every change of trains is at a different station.
 */
function checkChain(legs: readonly CreateTripLeg[]): void {
  const passed = new Set<string>();
  legs.forEach((leg, index) => {
    const previous = legs[index - 1];
    if (previous && leg.fromStation !== previous.toStation) {
      throw invalid(
        `legs[${index}].fromStation`,
        `The ${ordinal(index)} train must start where the ${ordinal(index - 1)} train ends`,
      );
    }
    if (leg.toStation === leg.fromStation) {
      throw invalid(
        `legs[${index}].toStation`,
        `The ${ordinal(index)} train must end somewhere other than where it starts`,
      );
    }
    passed.add(leg.fromStation);
    if (passed.has(leg.toStation)) {
      throw invalid(`legs[${index}].toStation`, `Your journey passes ${leg.toStation} twice`);
    }
  });
}

export function parseCreateTripRequest(body: unknown): CreateTripRequest {
  const request = fields(body, "body");
  if (
    !Array.isArray(request.legs) ||
    request.legs.length < MIN_LEGS ||
    request.legs.length > MAX_LEGS
  ) {
    throw invalid("legs", "Enter two to four trains");
  }
  // Older clients also send changeStation. The legs already say where each change is.
  const legs = request.legs.map((leg: unknown, index) => parseLeg(leg, index));
  checkChain(legs);

  const personFactor = request.personFactor as PersonFactor;
  if (!PERSON_FACTORS.includes(personFactor)) {
    throw invalid("personFactor", "Choose how quickly you can change trains");
  }

  const contact = parseContact(request.contact);

  return { legs, personFactor, contact };
}

function parseContact(raw: unknown): CreateTripRequest["contact"] {
  const contact = raw === undefined ? {} : fields(raw, "contact");

  const email = optionalText(contact.email);
  if (email && (email.length > 254 || !EMAIL.test(email))) {
    throw invalid("contact.email", "Check the email address");
  }

  const telegramChatId = optionalText(contact.telegramChatId);
  if (telegramChatId && !TELEGRAM_CHAT_ID.test(telegramChatId)) {
    throw invalid("contact.telegramChatId", "A Telegram chat ID is a number");
  }

  if (contact.phone !== undefined && contact.phone !== null && typeof contact.phone !== "string") {
    throw invalid("contact.phone", "Enter an Indian phone number as +91 followed by 10 digits");
  }
  const phone = optionalText(contact.phone);
  if (phone && !INDIAN_PHONE.test(phone)) {
    throw invalid("contact.phone", "Enter an Indian phone number as +91 followed by 10 digits");
  }

  let language: ContactLanguage = "en";
  if (contact.language !== undefined && contact.language !== null) {
    if (
      typeof contact.language !== "string" ||
      !CONTACT_LANGUAGES.includes(contact.language as ContactLanguage)
    ) {
      throw invalid("contact.language", "Language must be en or hi");
    }
    language = contact.language as ContactLanguage;
  }

  let callConsent = false;
  if (contact.callConsent !== undefined && contact.callConsent !== null) {
    if (typeof contact.callConsent !== "boolean") {
      throw invalid("contact.callConsent", "callConsent must be true or false");
    }
    callConsent = contact.callConsent;
  }

  if (!email && !telegramChatId && !phone) {
    throw invalid(
      "contact",
      "Enter at least one contact method: email, Telegram chat ID, or phone",
    );
  }

  return { email, telegramChatId, language, phone, callConsent };
}

export function parseLocationFix(body: unknown): LocationFix {
  const fix = fields(body, "body");
  const observedAt = text(fix.observedAt, "observedAt", "time of the fix");
  try {
    parseIso(observedAt);
  } catch {
    throw invalid("observedAt", "observedAt must be an ISO 8601 time with an offset");
  }
  return {
    latitude: number(fix.latitude, "latitude", -90, 90),
    longitude: number(fix.longitude, "longitude", -180, 180),
    accuracyMeters: number(fix.accuracyMeters, "accuracyMeters", 0, 100_000),
    observedAt,
  };
}
