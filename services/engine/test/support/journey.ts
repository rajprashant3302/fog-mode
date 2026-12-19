/** Test helpers: the two-train call shape most model tests use, mapped onto one connection. */
import {
  type Connection,
  type ConnectionReference,
  connectionsOf,
  type TrainRunUpdated,
  type Trip,
} from "@fogmode/contracts";
import type { ExceptionInput } from "../../src/model/exceptions";
import type { SimulationInput } from "../../src/model/simulate";

export function firstConnection(trip: Trip): Connection {
  const [connection] = connectionsOf(trip.legs);
  if (!connection) throw new Error("A trip needs at least two legs");
  return connection;
}

interface TwoLeg {
  trip: Trip;
  leg1Update: TrainRunUpdated | null;
  leg2Update: TrainRunUpdated | null;
}

/** simulateConnection's input for a trip's first change: leg 1 arriving, leg 2 departing. */
export function firstInput(
  input: TwoLeg & Omit<SimulationInput, "connection" | "arrivingUpdate" | "departingUpdate">,
): SimulationInput {
  const { leg1Update, leg2Update, ...rest } = input;
  return {
    ...rest,
    connection: firstConnection(input.trip),
    arrivingUpdate: leg1Update,
    departingUpdate: leg2Update,
  };
}

export function firstExceptionInput({ trip, leg1Update, leg2Update }: TwoLeg): ExceptionInput {
  const connection = firstConnection(trip);
  return {
    station: connection.station,
    arriving: { leg: connection.arriving, update: leg1Update },
    departing: { leg: connection.departing, update: leg2Update },
  };
}

/** One change's reference data, with nothing known unless given. */
export function connectionRef(
  station: string,
  overrides: Partial<ConnectionReference> = {},
): ConnectionReference {
  return {
    station,
    arriving: null,
    departing: null,
    alternatives: [],
    platformCount: null,
    ...overrides,
  };
}
