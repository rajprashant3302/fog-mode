import type {
  AlertState,
  ConnectionRiskChanged,
  ConnectionVerdict,
  Trip,
} from "@fogmode/contracts";
import { ALERT_STATES } from "@fogmode/contracts";
import { describe, expect, it } from "vitest";
import { renderCallText, renderMessage } from "../../src/alerts/messages";
import { connectionRef } from "../support/journey";

function makeTrip(
  language?: "en" | "hi",
  overrides: { train1?: string; station?: string } = {},
): Trip {
  const train1 = overrides.train1 ?? "99999";
  const station = overrides.station ?? "ZZZ";
  return {
    schemaVersion: 2,
    tripId: "trip_call_1",
    createdAt: "2026-12-18T17:30:00+05:30",
    expiresAt: 1797716700,
    contact: {
      email: "traveller@example.com",
      telegramChatId: null,
      ...(language ? { language } : {}),
      phone: "+919876543210",
      callConsent: true,
    },
    personFactor: "luggage",
    legs: [
      {
        trainNumber: train1,
        startDate: "2026-12-18",
        runId: `${train1}#2026-12-18`,
        fromStation: "ORG",
        toStation: station,
        coach: "B3",
      },
      {
        trainNumber: "67890",
        startDate: "2026-12-18",
        runId: "67890#2026-12-18",
        fromStation: station,
        toStation: "HOME",
        coach: "S4",
      },
    ],
    reference: {
      fetchedAt: "2026-12-18T17:30:02+05:30",
      delayProfiles: {},
      connections: [connectionRef(station, { platformCount: 6 })],
    },
    verdict: null,
    alertState: "AT_RISK",
    pushCount: 1,
  };
}

function makeVerdict(overrides: Partial<ConnectionVerdict> = {}): ConnectionVerdict {
  return {
    station: "ZZZ",
    state: "AT_RISK",
    missProbability: 0.62,
    scheduledArrival: "2026-12-18T22:30:00+05:30",
    scheduledDeparture: "2026-12-18T22:50:00+05:30",
    arrivalRange: {
      p10: "2026-12-18T22:41:00+05:30",
      p50: "2026-12-18T22:58:00+05:30",
      p90: "2026-12-18T23:25:00+05:30",
    },
    transferMinutes: { p10: 8, p50: 10, p90: 13 },
    sourceLine: "Live, 6 min ago",
    reason: "Train 12345 is 25 min late.",
    decideBy: "2026-12-18T21:45:00+05:30",
    alternatives: [
      {
        trainNumber: "88888",
        departure: "2026-12-18T23:40:00+05:30",
        makeProbability: 0.93,
        expectedArrival: "2026-12-19T03:15:00+05:30",
        keepsNextConnection: null,
      },
    ],
    ...overrides,
  };
}

/** Single digits/letters spaced for PA TTS count roughly like one identifier, not separate words. */
function spokenWordCount(text: string): number {
  const collapsed = text.replace(/\b(?:[A-Z0-9]\s+){1,}[A-Z0-9]\b/g, "ID");
  return collapsed.trim().split(/\s+/).filter(Boolean).length;
}

describe("renderCallText", () => {
  it("defaults to English (en-IN) when trip.contact.language is omitted", () => {
    const trip = makeTrip();
    const res = renderCallText(makeVerdict(), trip);
    expect(res.language).toBe("en");
    expect(res.pollyLanguageCode).toBe("en-IN");
  });

  describe.each(["en", "hi"] as const)("language %s", (language) => {
    it.each(ALERT_STATES)("renders a short, PA-style call script for state %s", (state) => {
      const trip = { ...makeTrip(language), alertState: state };
      const verdict = makeVerdict({ state });
      const res = renderCallText(verdict, trip);

      expect(res.language).toBe(language);
      expect(res.pollyLanguageCode).toBe(language === "hi" ? "hi-IN" : "en-IN");
      expect(res.text).toContain("Z Z Z");
      expect(res.text).toContain("9 9 9 9 9");
      // Keep under ~20 seconds of speech (~48 words when identifiers are counted normally).
      expect(spokenWordCount(res.text)).toBeLessThanOrEqual(48);

      if (state !== "MADE") {
        expect(res.text).toContain("8 8 8 8 8");
        expect(res.text).toContain("23:40");
      }

      if (language === "hi") {
        expect(res.text).toMatch(/[\u0900-\u097F]/);
        const withoutCodes = res.text.replaceAll("Z Z Z", "");
        expect(withoutCodes).not.toMatch(/[A-Za-z]/);
      } else {
        expect(res.text).toContain("Fog Mode");
        expect(res.text.toLowerCase()).toContain("message");
      }
    });
  });

  it("announces known station name + code and train name + digit-by-digit number in both languages", () => {
    const tripEn = makeTrip("en", { train1: "12001", station: "CNB" });
    const tripHi = makeTrip("hi", { train1: "12001", station: "CNB" });
    const verdict = makeVerdict({
      station: "CNB",
      state: "LIKELY_MISSED",
      alternatives: [
        {
          trainNumber: "12301",
          departure: "2026-12-18T22:26:00+05:30",
          makeProbability: 0.96,
          expectedArrival: "2026-12-19T01:26:00+05:30",
          keepsNextConnection: null,
        },
      ],
    });

    const en = renderCallText(verdict, tripEn);
    const hi = renderCallText(verdict, tripHi);

    expect(en.text).toContain("train number 1 2 0 0 1, Bhopal-New Delhi Shatabdi Express");
    expect(en.text).toContain("Kanpur Central, station code C N B");
    expect(en.text).toContain("train number 1 2 3 0 1, Howrah-New Delhi Rajdhani Express");

    expect(hi.text).toContain("ट्रेन संख्या 1 2 0 0 1, Bhopal-New Delhi Shatabdi Express");
    expect(hi.text).toContain("Kanpur Central, स्टेशन कोड C N B");
    expect(hi.text).toContain("ट्रेन संख्या 1 2 3 0 1, Howrah-New Delhi Rajdhani Express");
  });

  it("matches the email message state and recommended train", () => {
    const trip = makeTrip("en");
    const change: ConnectionRiskChanged = {
      schemaVersion: 2,
      tripId: trip.tripId,
      now: "2026-12-18T21:04:00+05:30",
      station: "ZZZ",
      connectionIndex: 0,
      connectionCount: 1,
      previousState: "AT_RISK",
      state: "LIKELY_MISSED",
      previousRecommendedTrain: "88888",
      recommendedTrain: "77777",
      missProbability: 0.91,
      reason: "Train 99999 is 55 min late.",
      decideBy: "2026-12-18T21:45:00+05:30",
      alternatives: [
        {
          trainNumber: "77777",
          departure: "2026-12-19T00:15:00+05:30",
          makeProbability: 0.88,
          expectedArrival: "2026-12-19T04:00:00+05:30",
          keepsNextConnection: null,
        },
      ],
      push: true,
    };

    const email = renderMessage(change);
    const call = renderCallText(change, trip);

    expect(email.text).toContain("77777");
    expect(email.text).toContain("00:15");
    expect(call.text).toContain("7 7 7 7 7");
    expect(call.text).toContain("00:15");
    expect(call.text.toLowerCase()).toContain("likely to be missed");
  });

  it("returns a sensible message when there are no backup trains", () => {
    const en = renderCallText(makeVerdict({ alternatives: [] }), makeTrip("en"));
    const hi = renderCallText(makeVerdict({ alternatives: [] }), makeTrip("hi"));

    expect(en.text.toLowerCase()).toContain("no safe next train");
    expect(en.text.toLowerCase()).toContain("message");
    expect(hi.text).toContain("सुरक्षित");
    expect(hi.text.replaceAll("Z Z Z", "")).not.toMatch(/[A-Za-z]/);
  });

  it("flags when the only available next train is risky (below 80% make probability)", () => {
    const riskyOnly = makeVerdict({
      alternatives: [
        {
          trainNumber: "66666",
          departure: "2026-12-18T23:55:00+05:30",
          makeProbability: 0.45,
          expectedArrival: "2026-12-19T03:30:00+05:30",
          keepsNextConnection: null,
        },
      ],
    });
    const en = renderCallText(riskyOnly, makeTrip("en"));
    const hi = renderCallText(riskyOnly, makeTrip("hi"));

    expect(en.text.toLowerCase()).toContain("no safe next train");
    expect(en.text).toContain("6 6 6 6 6");
    expect(en.text).toContain("23:55");
    expect(hi.text).toContain("सुरक्षित");
    expect(hi.text).toContain("6 6 6 6 6");
    expect(hi.text).toContain("23:55");
  });

  it("formats AT_RISK and LIKELY_MISSED clearly in Hindi", () => {
    const atRisk = renderCallText(
      { ...makeVerdict(), state: "AT_RISK" as AlertState },
      makeTrip("hi"),
    );
    const likelyMissed = renderCallText(
      { ...makeVerdict(), state: "LIKELY_MISSED" as AlertState },
      makeTrip("hi"),
    );

    expect(atRisk.text).toContain("फ़ॉग मोड");
    expect(atRisk.text).toContain("जोखिम");
    expect(atRisk.text).toContain("8 8 8 8 8");
    expect(atRisk.text).toContain("23:40");
    expect(atRisk.text).toContain("संदेश");

    expect(likelyMissed.text).toContain("फ़ॉग मोड");
    expect(likelyMissed.text).toContain("छूटने");
    expect(likelyMissed.text).toContain("8 8 8 8 8");
    expect(likelyMissed.text).toContain("23:40");
    expect(likelyMissed.text).toContain("संदेश");
  });
});
