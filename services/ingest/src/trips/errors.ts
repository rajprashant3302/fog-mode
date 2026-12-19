/** Errors the trips API returns as {"error": {"code", "message", "field"?}}. */
import { RailRadarError } from "../railradar/errors";

export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** The request field at fault, such as "legs[1].travelDate", so the form can point at it. */
    readonly field?: string,
  ) {
    super(message);
  }
}

export const upstreamUnavailable = () =>
  new ApiError(
    503,
    "UPSTREAM_UNAVAILABLE",
    "Live train data is unavailable right now. Try again in a minute.",
  );

const ORDINALS = ["first", "second", "third", "fourth"] as const;

/** How messages name legs[index]: "first", "second", ... as the form lists the trains. */
export const ordinal = (index: number): string => ORDINALS[index] ?? `${index + 1}th`;

/** What a RailRadar failure means for one leg of a trip the passenger is entering. */
export function legError(error: unknown, index: number): unknown {
  if (!(error instanceof RailRadarError)) return error;
  const which = ordinal(index);
  const field = `legs[${index}]`;
  switch (error.code) {
    case "TRAIN_NOT_FOUND":
      return new ApiError(
        422,
        "TRAIN_NOT_FOUND",
        `We couldn't find the ${which} train. Check the number.`,
        `${field}.trainNumber`,
      );
    case "TRAIN_NOT_RUNNING":
      return new ApiError(
        422,
        "TRAIN_NOT_RUNNING",
        `The ${which} train doesn't run on that date.`,
        `${field}.travelDate`,
      );
    case "HISTORICAL_NOT_INCLUDED":
      return new ApiError(
        422,
        "DATE_OUT_OF_RANGE",
        `The ${which} train's date is too far in the past.`,
        `${field}.travelDate`,
      );
    case "VALIDATION_ERROR":
    case "INVALID_DATE":
      return new ApiError(
        400,
        "VALIDATION_ERROR",
        `Check the ${which} train's number and date.`,
        `${field}.trainNumber`,
      );
  }
  if (error.action === "no_data") {
    return new ApiError(
      422,
      "NO_TIMETABLE",
      `There's no timetable for the ${which} train on that date yet.`,
      `${field}.travelDate`,
    );
  }
  return upstreamUnavailable();
}
