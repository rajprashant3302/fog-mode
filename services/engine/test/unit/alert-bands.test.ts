import { describe, expect, it } from "vitest";
import { MAX_PUSHES_PER_TRIP } from "../../src/alerts/policy";
import { BANDS } from "../../src/alerts/states";

describe("alert bands", () => {
  it.each(BANDS)("$state drops out below where it was entered", (band) => {
    expect(band.leaveBelow).toBeLessThan(band.enterAt);
  });

  it("escalate in order", () => {
    const enterAt = BANDS.map((band) => band.enterAt);
    expect(enterAt).toEqual([...enterAt].sort((a, b) => a - b));
  });

  it("need fresh news for every pushing state", () => {
    const pushing = BANDS.filter(
      (band) => band.state === "AT_RISK" || band.state === "LIKELY_MISSED",
    );
    expect(pushing.every((band) => band.needsFreshReport)).toBe(true);
  });

  it("cap pushes at four per trip", () => {
    expect(MAX_PUSHES_PER_TRIP).toBe(4);
  });
});
