# 0002. Every RailRadar call goes through ingest's adapter

Status: Accepted (2026-12-18)

## Context

RailRadar's free plan allows 500 requests a month and 30 a minute; the developer plan 30,000 a
month and 120 a minute. Both services would like its data, and one key serves both.

## Decision

Only `services/ingest/src/railradar/` calls RailRadar. Ingest fetches reference data (delay
profiles, coach positions, alternatives) once when a trip is created and stores it in
`trip.reference`. Live data reaches the engine only through events. The engine never calls
RailRadar.

## Consequences

- One place decides how often to poll, so the quota can be planned and watched.
- One place handles RailRadar errors, retries, rate limits and the circuit breaker.
- If the engine needs more data, it is added to `trip.reference` or to the event through a
  contract change, not fetched directly.
