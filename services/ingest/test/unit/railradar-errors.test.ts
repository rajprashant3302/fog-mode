import { describe, expect, it } from "vitest";
import { type Action, actionFor, RailRadarError } from "../../src/railradar/errors";

describe("actionFor", () => {
  it.each<[string, number | null, Action]>([
    ["SERVICE_UNAVAILABLE", 503, "retry"],
    ["INTERNAL_ERROR", 500, "retry"],
    ["DB_SCHEMA_ERROR", 500, "fatal"],
    ["TOO_MANY_REQUESTS", 429, "back_off"],
    ["LIVE_DATA_UNAVAILABLE", 404, "no_data"],
    ["COACH_DATA_UNAVAILABLE", 404, "no_data"],
    ["TRAIN_NOT_FOUND", 404, "bad_input"],
    ["TRAIN_NOT_RUNNING", 422, "bad_input"],
    ["UNAUTHORIZED", 401, "config"],
    ["TIMEOUT", null, "retry"],
  ])("%s (HTTP %s) -> %s", (code, status, expected) => {
    expect(actionFor(code, status)).toBe(expected);
  });

  it.each<[number, Action]>([
    [502, "retry"],
    [404, "no_data"],
    [429, "back_off"],
    [418, "fatal"],
  ])("falls back to the status for unknown codes: HTTP %s -> %s", (status, expected) => {
    expect(actionFor("SOMETHING_NEW", status)).toBe(expected);
  });
});

describe("RailRadarError", () => {
  it("carries its action and code", () => {
    const error = new RailRadarError({
      code: "SERVICE_UNAVAILABLE",
      httpStatus: 503,
      message: "down",
    });
    expect(error.action).toBe("retry");
    expect(error.message).toContain("SERVICE_UNAVAILABLE");
  });
});
