/**
 * Behaviour still to build, written down as tests. it.fails() passes while the code throws
 * NotImplementedError. Once the code works the test passes, it.fails() reports a failure, and
 * you change it.fails to it.
 */
import type { AlertState } from "@fogmode/contracts";
import { describe, expect, it } from "vitest";
import { nextState } from "../../src/alerts/states";
import { missProbability } from "../../src/model/simulate";
import { baseTransferMinutes, fallbackTransferMinutes } from "../../src/model/transfer";

describe("transfer time T", () => {
  // 216 m at 1.2 m/s is 3 min, plus 2 flights of 30 s is 4 min, plus 2 min fixed.
  it.fails("follows the formula for a light traveller", () => {
    expect(baseTransferMinutes(216, 2, "light")).toBeCloseTo(6, 5);
  });

  it.fails("scales the moving part for luggage", () => {
    expect(baseTransferMinutes(216, 2, "luggage")).toBeCloseTo(4 * 1.3 + 2, 5);
  });

  it.fails.each([
    [3, 8],
    [6, 12],
    [12, 20],
  ])("falls back by station size: %s platforms -> %s min", (platforms, minutes) => {
    expect(fallbackTransferMinutes(platforms)).toBe(minutes);
  });
});

describe("alert states", () => {
  it.fails.each<[AlertState, number, boolean, AlertState]>([
    ["ON_TRACK", 0.25, false, "WATCH"],
    ["WATCH", 0.55, false, "WATCH"],
    ["WATCH", 0.55, true, "AT_RISK"],
    ["AT_RISK", 0.4, true, "AT_RISK"],
    ["AT_RISK", 0.3, true, "WATCH"],
    ["MADE", 0.99, true, "MADE"],
  ])("%s at P_miss %s (fresh report: %s) -> %s", (current, p, freshReport, expected) => {
    expect(nextState(current, p, { freshReport })).toBe(expected);
  });
});

describe("P_miss", () => {
  it.fails("is the share of negative slack", () => {
    expect(missProbability([-3, -1, 0, 2, 5])).toBeCloseTo(0.4, 10);
  });
});
