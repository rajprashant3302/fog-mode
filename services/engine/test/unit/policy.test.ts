import { describe, expect, it } from "vitest";
import { renderMessage } from "../../src/alerts/messages";
import { MAX_PUSHES_PER_TRIP, shouldPush } from "../../src/alerts/policy";
import { connectionRiskChanged } from "../../src/events/details";
import { parseIso } from "../../src/lib/clock";

describe("shouldPush", () => {
  const now = parseIso("2026-12-18T21:00:00+05:30");
  const farDecideBy = parseIso("2026-12-18T22:00:00+05:30");
  const closeDecideBy = parseIso("2026-12-18T21:20:00+05:30");

  it("pushes when entering AT_RISK or LIKELY_MISSED", () => {
    expect(
      shouldPush({
        previous: "WATCH",
        current: "AT_RISK",
        pushCount: 0,
        now,
        decideBy: farDecideBy,
      }),
    ).toBe(true);

    expect(
      shouldPush({
        previous: "AT_RISK",
        current: "LIKELY_MISSED",
        pushCount: 1,
        now,
        decideBy: farDecideBy,
      }),
    ).toBe(true);
  });

  it("pushes when alternatives[0].trainNumber changes even if alertState stays the same", () => {
    expect(
      shouldPush({
        previous: "AT_RISK",
        current: "AT_RISK",
        previousRecommendedTrain: "54321",
        recommendedTrain: "54329",
        pushCount: 1,
        now,
        decideBy: farDecideBy,
      }),
    ).toBe(true);
  });

  it("doesn't spend a push on a new recommended train while the connection looks fine", () => {
    for (const state of ["ON_TRACK", "WATCH"] as const) {
      expect(
        shouldPush({
          previous: state,
          current: state,
          previousRecommendedTrain: "54321",
          recommendedTrain: "54329",
          pushCount: 0,
          now,
          decideBy: farDecideBy,
        }),
      ).toBe(false);
    }
  });

  it("never pushes for WATCH outside the decision window unless recommended train changed", () => {
    expect(
      shouldPush({
        previous: "ON_TRACK",
        current: "WATCH",
        previousRecommendedTrain: null,
        recommendedTrain: null,
        pushCount: 0,
        now,
        decideBy: farDecideBy,
      }),
    ).toBe(false);

    expect(
      shouldPush({
        previous: "ON_TRACK",
        current: "WATCH",
        previousRecommendedTrain: null,
        recommendedTrain: null,
        pushCount: 0,
        now,
        decideBy: closeDecideBy,
      }),
    ).toBe(true);
  });

  it("pushes once on good news recovery from AT_RISK back to WATCH or ON_TRACK", () => {
    expect(
      shouldPush({
        previous: "AT_RISK",
        current: "WATCH",
        pushCount: 1,
        now,
        decideBy: farDecideBy,
      }),
    ).toBe(true);
  });

  it("caps pushes at MAX_PUSHES_PER_TRIP and never pushes twice for the same moment", () => {
    expect(
      shouldPush({
        previous: "WATCH",
        current: "AT_RISK",
        pushCount: MAX_PUSHES_PER_TRIP,
        now,
        decideBy: farDecideBy,
      }),
    ).toBe(false);

    expect(
      shouldPush({
        previous: "WATCH",
        current: "AT_RISK",
        pushCount: 0,
        now,
        decideBy: farDecideBy,
        alreadyEvaluatedSameMoment: true,
      }),
    ).toBe(false);
  });
});

describe("connectionRiskChanged and renderMessage", () => {
  it("sets previousRecommendedTrain and recommendedTrain and renders concise text", () => {
    const detail = connectionRiskChanged({
      tripId: "trip_1",
      now: parseIso("2026-12-18T21:04:00+05:30"),
      station: "CNB",
      connectionIndex: 0,
      connectionCount: 1,
      previousState: "AT_RISK",
      state: "AT_RISK",
      previousRecommendedTrain: "54321",
      recommendedTrain: "54329",
      missProbability: 0.64,
      reason: "Earlier backup train is now too tight.",
      decideBy: parseIso("2026-12-18T21:45:00+05:30"),
      alternatives: [
        {
          trainNumber: "54329",
          departure: "2026-12-18T23:55:00+05:30",
          makeProbability: 0.91,
          expectedArrival: "2026-12-19T03:30:00+05:30",
          keepsNextConnection: null,
        },
      ],
      push: true,
    });

    expect(detail.previousRecommendedTrain).toBe("54321");
    expect(detail.recommendedTrain).toBe("54329");

    const message = renderMessage(detail);
    expect(message.subject.length).toBeLessThan(60);
    expect(message.text.length).toBeLessThan(400);
    expect(message.text).toContain("54329");
    expect(message.text).toContain("scheduled, live delay unknown");
  });
});
