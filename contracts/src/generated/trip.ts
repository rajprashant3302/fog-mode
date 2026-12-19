/* Generated from contracts/data/trip.schema.json by `npm run generate`. Do not edit. */

export type StationCode = string;
export type AlertState = "ON_TRACK" | "WATCH" | "AT_RISK" | "LIKELY_MISSED" | "MADE" | "MISSED";

/**
 * An item in the Trips table, and the body the trips API returns. Ingest creates the trip and owns every field except verdict, alertState and pushCount, which only the engine writes. A journey has two to four trains: leg i ends where leg i+1 starts, and that station is connection i.
 */
export interface Trip {
  schemaVersion: 2;
  tripId: string;
  createdAt: string;
  /**
   * Epoch seconds. DynamoDB TTL removes the trip a day after the last leg arrives.
   */
  expiresAt: number;
  /**
   * Where alerts go. The trips API masks the email and chat id in its responses (r***@example.com, ***789) and leaves the phone out: callConsent then says whether calls are on.
   */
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
   * The trains in travel order. legs[i].toStation equals legs[i + 1].fromStation.
   *
   * @minItems 2
   * @maxItems 4
   */
  legs: [Leg, Leg, ...Leg[]];
  reference: Reference;
  /**
   * Owned by the engine. Null until the first evaluation.
   */
  verdict: null | Verdict;
  /**
   * Owned by the engine. The state of verdict.connections[verdict.focus]: MISSED once any connection is missed, MADE once all are made.
   */
  alertState: null | AlertState;
  /**
   * Owned by the engine. At most four pushes per trip.
   */
  pushCount: number;
  /**
   * Ingest only, and only in the Trips table: the SHA-256 (base64url) of the owner key POST /trips handed out. Deleting the trip or sending a location for it must present that key. The API never returns this field and the engine never reads it. Missing on trips saved before owner keys, which nobody can change.
   */
  ownerKeyHash?: string;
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
   * One entry per change of trains, in travel order: connections[i] is at legs[i].toStation.
   *
   * @minItems 1
   * @maxItems 3
   */
  connections: [ConnectionReference, ...ConnectionReference[]];
}
export interface ConnectionReference {
  station: StationCode;
  /**
   * Where the arriving train's coach (legs[i]) stops at the station.
   */
  arriving: null | {
    platform: string | null;
    coachIndex: number | null;
    totalCoaches: number | null;
  };
  /**
   * Where the onward train's coach (legs[i + 1]) stops at the station.
   */
  departing: null | {
    platform: string | null;
    coachIndex: number | null;
    totalCoaches: number | null;
  };
  /**
   * Scheduled trains from the station to legs[i + 1].toStation that leave after the planned onward train: what to take if this connection is missed.
   */
  alternatives: {
    trainNumber: string;
    scheduledDeparture: string;
    scheduledArrival: string;
  }[];
  /**
   * Platforms at the station, for the station-size fallback of T.
   */
  platformCount: number | null;
}
export interface Verdict {
  updatedAt: string;
  /**
   * Chance that at least one change still ahead is missed.
   */
  missProbability: number;
  /**
   * Index of the connection the trip's alertState describes: the worst open one, the earliest on a tie.
   */
  focus: number;
  /**
   * @minItems 1
   * @maxItems 3
   */
  connections: [ConnectionVerdict, ...ConnectionVerdict[]];
}
export interface ConnectionVerdict {
  station: StationCode;
  state: AlertState;
  missProbability: number;
  /**
   * When the arriving train is due at the station.
   */
  scheduledArrival: string | null;
  /**
   * When the onward train is due to leave, after any official reschedule.
   */
  scheduledDeparture: string | null;
  arrivalRange: Range;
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
  alternatives: Alternative[];
}
/**
 * The arriving train's expected arrival at the station.
 */
export interface Range {
  p10: string;
  p50: string;
  p90: string;
}
export interface Alternative {
  trainNumber: string;
  departure: string;
  makeProbability: number;
  expectedArrival: string | null;
  /**
   * Whether this train still reaches the next change in time for the train after it (scheduled times). Null for the last change, or when unknown.
   */
  keepsNextConnection: boolean | null;
}
