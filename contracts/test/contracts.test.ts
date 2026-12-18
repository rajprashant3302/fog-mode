import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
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
});

describe("trips API", () => {
  it("parses and has every route", () => {
    const spec = parse(
      readFileSync(new URL("../api/trips.openapi.yaml", import.meta.url), "utf8"),
    ) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toMatch(/^3\.1/);
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(["/trips", "/trips/{tripId}", "/trips/{tripId}/location"]),
    );
  });
});
