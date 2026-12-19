import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { connectionsOf, type Trip } from "../src/index";
import {
  contractErrors,
  listExamples,
  loadExample,
  SCHEMA_NAMES,
  schemaOfExample,
} from "../src/testing";

describe("examples", () => {
  it.each(listExamples())("%s matches its schema", (name) => {
    expect(contractErrors(loadExample(name), schemaOfExample(name))).toEqual([]);
  });

  it("cover every schema", () => {
    const covered = new Set(listExamples().map(schemaOfExample));
    expect([...covered].sort()).toEqual([...SCHEMA_NAMES].sort());
  });
});

describe("schemas", () => {
  it("reject an event with a missing field", () => {
    const { now: _dropped, ...withoutNow } =
      loadExample<Record<string, unknown>>("trip-tick.basic");
    expect(contractErrors(withoutNow, "trip-tick")).not.toEqual([]);
  });

  it("reject fields nobody agreed on", () => {
    const tick = { ...loadExample<object>("trip-tick.basic"), surprise: true };
    expect(contractErrors(tick, "trip-tick")).not.toEqual([]);
  });

  it("validates trip.contact language, phone, and callConsent", () => {
    const trip = loadExample<Record<string, unknown> & { contact: Record<string, unknown> }>(
      "trip.with-verdict",
    );

    expect(
      contractErrors(
        {
          ...trip,
          contact: {
            email: null,
            telegramChatId: null,
            language: "hi",
            phone: "+919876543210",
            callConsent: true,
          },
        },
        "trip",
      ),
    ).toEqual([]);

    // Older stored trips without the new optional contact fields remain valid.
    expect(
      contractErrors(
        {
          ...trip,
          contact: { email: "traveller@example.com", telegramChatId: null },
        },
        "trip",
      ),
    ).toEqual([]);

    expect(
      contractErrors({ ...trip, contact: { ...trip.contact, language: "fr" } }, "trip"),
    ).not.toEqual([]);

    for (const badPhone of ["9876543210", "+12065550142", "+91987654321", "+9198765432101"]) {
      expect(
        contractErrors({ ...trip, contact: { ...trip.contact, phone: badPhone } }, "trip"),
      ).not.toEqual([]);
    }

    expect(
      contractErrors({ ...trip, contact: { ...trip.contact, callConsent: "true" } }, "trip"),
    ).not.toEqual([]);
  });
});

describe("trips API", () => {
  it("parses and has every route", () => {
    const spec = parse(
      readFileSync(new URL("../api/trips.openapi.yaml", import.meta.url), "utf8"),
    ) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toMatch(/^3\.1/);
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining([
        "/auth/signup",
        "/auth/login",
        "/auth/me",
        "/stations",
        "/trips",
        "/trips/{tripId}",
        "/trips/{tripId}/location",
      ]),
    );
  });
});

describe("connectionsOf", () => {
  it("pairs each leg with the next, at the station between them", () => {
    const trip = loadExample<Trip>("trip.with-verdict");
    const connections = connectionsOf(trip.legs);
    expect(
      connections.map((c) => [c.index, c.station, c.arriving.trainNumber, c.departing.trainNumber]),
    ).toEqual([
      [0, "CHG", "12345", "67890"],
      [1, "MID", "67890", "24680"],
    ]);
    expect(connections).toHaveLength(trip.reference.connections.length);
  });

  it("has no connection for a single leg", () => {
    const trip = loadExample<Trip>("trip.with-verdict");
    expect(connectionsOf(trip.legs.slice(0, 1))).toEqual([]);
  });
});
