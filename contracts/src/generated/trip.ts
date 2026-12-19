/* Generated from contracts/data/trip.schema.json by `npm run generate`. Do not edit. */

export type StationCode = string;
export type AlertState = "ON_TRACK" | "WATCH" | "AT_RISK" | "LIKELY_MISSED" | "MADE" | "MISSED";

/**
 * An item in the Trips table, and the body the trips API returns. Ingest creates the trip and owns every field except verdict, alertState and pushCount, which only the engine writes.
 */
export interface Trip {
  schemaVersion: 1;
  tripId: string;
  createdAt: string;
  /**
   * Epoch seconds. DynamoDB TTL removes the trip a day after the second leg arrives.
   */
  expiresAt: number;
  contact: {
    email: string | null;
    telegramChatId: string | null;
    /**
     * Preferred alert language.
     */
    language?: "en" | "hi";
    /**
     * Indian mobile number in E.164 format (+91 followed by 10 digits).
     */
    phone?: string | null;
    /**
     * True only when the passenger consented to voice calls. Phone without callConsent true means no call.
     */
    callConsent?: boolean;
  };
  /**
   * How quickly the person can change trains. Feeds the T model.
   */
  personFactor: "light" | "luggage" | "elderly" | "wheelchair";
  /**
   * Leg 1 then leg 2.
   *
   * @minItems 2
   * @maxItems 2
   */
  legs: [Leg, Leg];
  changeStation: StationCode;
  reference: Reference;
  /**
   * Owned by the engine. Null until the first evaluation.
   */
  verdict: null | Verdict;
  /**
   * Owned by the engine.
   */
  alertState: null | AlertState;
  /**
   * Owned by the engine. At most four pushes per trip.
   */
  pushCount: number;
}
export interface Leg {
  trainNumber: string;
  startDate: string;
  runId: string;
  fromStation: StationCode;
  toStation: StationCode;
  /**
   * Coach code from the ticket, such as B3. Null if unknown: assume the middle of the train.
   */
  coach: string | null;
}
/**
 * Owned by ingest. Fetched from RailRadar when the trip is created, so the engine never calls RailRadar.
 */
export interface Reference {
  fetchedAt: string | null;
  /**
   * Historical average delay at each stop, keyed by runId.
   */
  delayProfiles: {
    [k: string]:
      | {
          code: StationCode;
          avgArrivalDelayMinutes: number | null;
          avgDepartureDelayMinutes: number | null;
        }[]
      | undefined;
  };
  /**
   * Where each leg's coach stops at the change station, keyed by runId. Null when RailRadar has no coach data.
   */
  coachPositions: {
    [k: string]:
      | null
      | {
          platform: string | null;
          coachIndex: number | null;
          totalCoaches: number | null;
        }
      | undefined;
  };
  /**
   * Scheduled trains from the change station to the destination, for the next-train list.
   */
  alternatives: {
    trainNumber: string;
    scheduledDeparture: string;
    scheduledArrival: string;
  }[];
  /**
   * Platforms at the change station, for the station-size fallback of T.
   */
  stationPlatformCount: number | null;
}
export interface Verdict {
  updatedAt: string;
  missProbability: number;
  /**
   * Leg 1's arrival at the change station.
   */
  arrivalRange: {
    p10: string;
    p50: string;
    p90: string;
  };
  transferMinutes: {
    p10: number;
    p50: number;
    p90: number;
  };
  /**
   * Where the estimate comes from, such as "Live, 3 min ago" or "Estimate from timetable and history".
   */
  sourceLine: string;
  reason: string;
  decideBy: string | null;
  alternatives: {
    trainNumber: string;
    departure: string;
    makeProbability: number;
    expectedArrival: string | null;
  }[];
}
