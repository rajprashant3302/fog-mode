/**
 * Test helpers: validate anything against the contracts, and load the examples as fixtures.
 * For tests only. Lambda code imports "@fogmode/contracts", never this file.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

export const SCHEMA_FILES = {
  "train-run-updated": "events/train-run-updated.schema.json",
  "trip-tick": "events/trip-tick.schema.json",
  "connection-risk-changed": "events/connection-risk-changed.schema.json",
  trip: "data/trip.schema.json",
} as const;

export type SchemaName = keyof typeof SCHEMA_FILES;
export const SCHEMA_NAMES = Object.keys(SCHEMA_FILES) as SchemaName[];

const contractsDir = fileURLToPath(new URL("../", import.meta.url));
const examplesDir = `${contractsDir}examples/`;

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);

function readJson(relativePath: string): unknown {
  return JSON.parse(readFileSync(`${contractsDir}${relativePath}`, "utf8"));
}

export function loadSchema(name: SchemaName): Record<string, unknown> {
  return readJson(SCHEMA_FILES[name]) as Record<string, unknown>;
}

const validators = new Map<SchemaName, ReturnType<typeof ajv.compile>>();

function validatorFor(name: SchemaName) {
  let validate = validators.get(name);
  if (!validate) {
    validate = ajv.compile(loadSchema(name));
    validators.set(name, validate);
  }
  return validate;
}

/** Every way value breaks the schema, one line each. Empty when it matches. */
export function contractErrors(value: unknown, schema: SchemaName): string[] {
  const validate = validatorFor(schema);
  if (validate(value)) return [];
  return (validate.errors ?? []).map(
    (e) => `${e.instancePath || "/"} ${e.message ?? "is invalid"}`,
  );
}

/** Throws with every error if value does not match the schema. */
export function assertMatchesContract(value: unknown, schema: SchemaName): void {
  const errors = contractErrors(value, schema);
  if (errors.length > 0) {
    throw new Error(`Does not match ${schema}:\n${errors.join("\n")}`);
  }
}

/** Example names, such as "train-run-updated.live". */
export function listExamples(): string[] {
  return readdirSync(examplesDir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.replace(/\.json$/, ""))
    .sort();
}

/** Load contracts/examples/<name>.json, for example loadExample("train-run-updated.live"). */
export function loadExample<T = unknown>(name: string): T {
  return readJson(`examples/${name}.json`) as T;
}

/** The schema an example belongs to: "train-run-updated.live" -> "train-run-updated". */
export function schemaOfExample(name: string): SchemaName {
  const schema = name.split(".")[0] as SchemaName;
  if (!(schema in SCHEMA_FILES)) throw new Error(`No schema for example ${name}`);
  return schema;
}
