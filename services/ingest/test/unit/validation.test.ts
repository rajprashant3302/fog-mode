import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/trips/errors";
import { parseCreateTripRequest } from "../../src/trips/validation";

const leg = (fromStation: string, toStation: string, trainNumber = "12001") => ({
  trainNumber,
  fromStation,
  toStation,
  travelDate: "2026-12-18",
});
const body = (...legs: unknown[]) => ({
  legs,
  personFactor: "light",
  contact: { email: "rider@example.com" },
});

function errorOf(input: unknown) {
  try {
    parseCreateTripRequest(input);
  } catch (error) {
    if (error instanceof ApiError) return { field: error.field, message: error.message };
    throw error;
  }
  throw new Error("Expected a validation error");
}

describe("parseCreateTripRequest", () => {
  it("accepts two to four trains that form one journey", () => {
    const four = parseCreateTripRequest(
      body(leg("aaa", "chg"), leg("CHG", "DST"), leg("DST", "FIN"), leg("FIN", "END")),
    );
    expect(four.legs.map((l) => `${l.fromStation}-${l.toStation}`)).toEqual([
      "AAA-CHG",
      "CHG-DST",
      "DST-FIN",
      "FIN-END",
    ]);
    expect(parseCreateTripRequest(body(leg("AAA", "CHG"), leg("CHG", "DST"))).legs).toHaveLength(2);
  });

  it("ignores the changeStation older clients still send", () => {
    const request = parseCreateTripRequest({
      ...body(leg("AAA", "CHG"), leg("CHG", "DST")),
      changeStation: "XYZ",
    });
    expect(request).not.toHaveProperty("changeStation");
  });

  it.each([
    ["one train", body(leg("AAA", "CHG"))],
    [
      "five trains",
      body(leg("A", "B"), leg("B", "C"), leg("C", "D"), leg("D", "E"), leg("E", "F")),
    ],
    ["no list", { ...body(), legs: "AAA-CHG" }],
  ])("rejects %s", (_, input) => {
    expect(errorOf(input)).toEqual({ field: "legs", message: "Enter two to four trains" });
  });

  it("names each train by its place in the journey", () => {
    expect(
      errorOf(
        body(leg("A", "B"), leg("B", "C"), leg("C", "D"), {
          ...leg("D", "E"),
          travelDate: "2026-13-01",
        }),
      ),
    ).toEqual({
      field: "legs[3].travelDate",
      message: "The fourth train's date must be YYYY-MM-DD",
    });
    expect(
      errorOf(body(leg("A", "B"), leg("B", "C"), { ...leg("C", "D"), trainNumber: "" })),
    ).toEqual({
      field: "legs[2].trainNumber",
      message: "Enter the third train's number",
    });
  });

  it.each([
    [
      "a train that doesn't start where the one before ends",
      body(leg("AAA", "CHG"), leg("CHG", "DST"), leg("XYZ", "FIN")),
      "legs[2].fromStation",
      "The third train must start where the second train ends",
    ],
    [
      "a break at the first change",
      body(leg("AAA", "CHG"), leg("DST", "FIN")),
      "legs[1].fromStation",
      "The second train must start where the first train ends",
    ],
    [
      "a train that ends where it starts",
      body(leg("AAA", "CHG"), leg("CHG", "CHG")),
      "legs[1].toStation",
      "The second train must end somewhere other than where it starts",
    ],
    [
      "a journey back to where it began",
      body(leg("AAA", "CHG"), leg("CHG", "DST"), leg("DST", "AAA")),
      "legs[2].toStation",
      "Your journey passes AAA twice",
    ],
    [
      "a journey through a change station twice",
      body(leg("AAA", "CHG"), leg("CHG", "DST"), leg("DST", "FIN"), leg("FIN", "CHG")),
      "legs[3].toStation",
      "Your journey passes CHG twice",
    ],
  ])("rejects %s", (_, input, field, message) => {
    expect(errorOf(input)).toEqual({ field, message });
  });
});
