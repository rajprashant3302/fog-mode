# 0001. Split the system, and the team, at the event bus

Status: Accepted (2026-12-18)

## Context

Two people have four days. They need to build in parallel without waiting on or breaking each
other, and each needs a fair, visible share of the work.

## Decision

The EventBridge bus is the boundary. Ingest (Mrinal) gets data in and emits `TrainRunUpdated` and
`TripTick`. The engine (Prashant) consumes them and emits `ConnectionRiskChanged`. The two halves
share only the files in `contracts/`: JSON Schemas for the events and the trip, the OpenAPI spec,
and examples. TypeScript types are generated from the schemas into `@fogmode/contracts`.

Each half has its own folder, CloudFormation stack, tests and Lambda functions. Neither imports
the other's code.

## Consequences

- Each person can build and test against `contracts/examples` before the other side exists.
- A contract change needs both people and must be additive; CI checks examples against schemas
  and that the generated types are current.
- The replayer can drive the engine with a recorded night, because the engine only sees events.
- Small helpers (clock, event publisher) exist once per service. That duplication is cheaper than
  a shared runtime library both people would have to change together.
