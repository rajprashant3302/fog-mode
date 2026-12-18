# Contracts (`@fogmode/contracts`)

The agreement between the ingest service (Mrinal), the engine service (Prashant) and the web app.
Each side builds and tests against these files, so neither waits for the other.

| File                                         | What it describes                          | Producer                                                            | Consumer                 |
| -------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------- | ------------------------ |
| `events/train-run-updated.schema.json`       | `TrainRunUpdated` event detail             | ingest                                                              | engine                   |
| `events/trip-tick.schema.json`               | `TripTick` event detail                    | ingest                                                              | engine                   |
| `events/connection-risk-changed.schema.json` | `ConnectionRiskChanged` event detail       | engine                                                              | anything that subscribes |
| `data/trip.schema.json`                      | A Trips table item and the API's trip body | ingest (most fields), engine (`verdict`, `alertState`, `pushCount`) | engine, web              |
| `api/trips.openapi.yaml`                     | The trips HTTP API                         | ingest                                                              | web                      |

## In TypeScript

```ts
import { DETAIL_TYPE, type TrainRunUpdated, type Trip } from "@fogmode/contracts";
```

The types in `src/generated/` are generated from the JSON Schemas. After changing a schema, run
`npm run generate` and commit the result; CI fails if they differ. The trips API request types
are written by hand in `src/api.ts`: keep them in step with the OpenAPI file.

Tests can validate anything against a schema and load the examples:

```ts
import { assertMatchesContract, loadExample } from "@fogmode/contracts/testing";
```

## Event envelope

All events go to the `fogmode-<stage>` bus.

| detail-type             | source           |
| ----------------------- | ---------------- |
| `TrainRunUpdated`       | `fogmode.ingest` |
| `TripTick`              | `fogmode.ingest` |
| `ConnectionRiskChanged` | `fogmode.engine` |

## Examples

`examples/<schema-name>.<variant>.json` must validate against `<schema-name>.schema.json`;
`test/contracts.test.ts` checks every one. The engine uses them as fixtures until real
recordings exist.

## Rules

- Times are ISO 8601 strings with the `+05:30` offset. Train start dates are IST dates.
- Every event carries `now`. During a replay it is the simulated clock, so the engine must never
  read the system clock.
- Changes are additive only. See [CONTRIBUTING.md](../CONTRIBUTING.md#changing-a-contract).
- Train numbers and station codes in the examples are placeholders, not real services.
