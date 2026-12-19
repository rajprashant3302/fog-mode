# Architecture

Fog Mode watches a two-train journey and estimates the chance of missing the connection, honestly,
even when the data is patchy.

## Flow

```text
EventBridge Scheduler (1 min)
   ├─> ingest: poller ──> RailRadar API ──> S3 (every response, for replays)
   │        │
   │        └─ TrainRunUpdated ─┐
   └─> ingest: ticker           │
            └─ TripTick ────────┤
ingest: replayer (manual) ──────┤   same events, simulated clock, optional outage
ingest: trips API (phone fix) ──┤   TrainRunUpdated with source "phone"
                                v
                   EventBridge bus  fogmode-<stage>
                                │  rule: source fogmode.ingest
                                v
                   engine: risk engine ──> Trips table (verdict, alertState, pushCount)
                                │      ──> ConnectionRiskChanged on the bus
                                └─ push ─> SNS user alerts ──> email
                                                         └──> engine: telegram notifier

web (HTTP API + Lambda + S3) ──> API Gateway HTTP API ──> ingest: trips API ──> Trips, TrainRuns tables
```

## Infrastructure

One Terraform root per environment (`dev`, `prod`), in [`infra/terraform`](../infra/terraform),
built from four modules ([ADR 0005](adr/0005-terraform-and-github-actions.md)):

| Module       | Owner    | Resources                                                                               |
| ------------ | -------- | --------------------------------------------------------------------------------------- |
| `foundation` | Mrinal   | Event bus, Trips and TrainRuns tables, recordings bucket, ops alerts topic, budget      |
| `ingest`     | Mrinal   | Poller, ticker, replayer, trips API Lambdas; schedules; HTTP API; alarms                |
| `engine`     | Prashant | Risk engine and Telegram notifier Lambdas; user alerts topic; dead-letter queue; alarms |
| `web`        | Prashant | Site bucket; site-server Lambda and HTTP API with security headers and SPA routing      |

The modules take each other's names and ARNs as inputs. Every resource is named
`fogmode-<stage>-…`, which the deploy roles and the workloads' permissions boundary rely on.

## Data

**Trips** (`tripId`): one item per watched journey, shaped by
[`contracts/data/trip.schema.json`](../contracts/data/trip.schema.json). Ingest writes everything
except `verdict`, `alertState` and `pushCount`, which only the engine writes. IAM enforces the
engine's side. TTL removes trips a day after the journey.

**TrainRuns** (`pk`, `sk`): per run (`<trainNumber>#<startDate>`), a `STATE` item with the latest
data and polling schedule, and one `WATCH#<tripId>` item per trip watching it. The sparse
`due-polls` index (`pollStatus`, `nextPollAt`) lets the poller find due runs in one query.
`STATE.lastUpdate` is the last `TrainRunUpdated` sent for the run, exactly as sent: the engine
reads it when a `TripTick` arrives, so it parses one shape for both events. The shape of the rest
of the item belongs to ingest (`services/ingest/src/runs/state.ts`).

**Recordings** (S3): `raw/<trainNumber>/<startDate>/<fetchedAt>.json`, every response and error,
including polls skipped while RailRadar was down, kept 90 days. Replays read from here.
`routes/<trainNumber>.json` caches each train's route shape for snapping phone fixes.

## Polling

A run is polled while a trip watches it, more often as it nears the change station: hourly when
more than six hours away, then every 20 and 10 minutes, and every 3 minutes in the last 45. It
stops 90 minutes after the connection time (delay included) or when the run ends. The ticker
ticks a trip only while one of its runs is still polled, so a replayed night never gets real-time
ticks.

## Model

```text
slack S = D2 - A1 - T
P_miss  = share of 2,000 samples where S < 0
```

- **A1**, leg 1's arrival: last observed delay, the train's history over the remaining stretch,
  and a late tail that widens as data ages. A train that hasn't reported a station it was due at
  is treated as late.
- **D2**, leg 2's departure: its own delay if it comes from far away, linked to leg 1 by a shared
  fog factor.
- **T**, the change time: walking distance from coach to coach, stairs, and how fast this person
  moves; a station-size fallback when platforms are unknown.

Alert states (`ON_TRACK`, `WATCH`, `AT_RISK`, `LIKELY_MISSED`) use hysteresis and escalate only on
fresh reports. At most four pushes per trip; the bar drops near the decision deadline.

## When RailRadar fails

| Situation                  | What ingest emits                                     | What the engine does                           |
| -------------------------- | ----------------------------------------------------- | ---------------------------------------------- |
| Fresh data                 | `source: live`                                        | Normal estimate                                |
| Data older than 10 min     | `source: stale`                                       | Widens the late tail with age                  |
| Poll failed (5xx, timeout) | `source: stale`, `error` set                          | Same, and says so in the verdict's source line |
| Repeated failures          | Circuit breaker opens; still emits `stale` each round | Keeps ageing the estimate on each `TripTick`   |
| Phone location shared      | `source: phone`                                       | Uses the snapped position as a fresh report    |
| Nothing ever observed      | `source: schedule`                                    | Timetable and history only, widest spread      |

Errors are never shown to passengers as errors. The team hears about them through CloudWatch
alarms on the ops alerts topic.

## Security

- Secrets (RailRadar key, Telegram bot token) live in GitHub environment secrets; each deploy
  copies them to SSM Parameter Store as SecureStrings. They never enter Terraform state.
- GitHub Actions reaches AWS through OIDC roles, never stored keys. Pull requests get a read-only
  role; each environment's deploy role is usable only from that GitHub environment, and can only
  create roles that carry the environment's permissions boundary.
- Each Lambda has its own role with only the actions it needs. The engine can update only the
  three trip fields it owns.
- The site is served over HTTPS only, with a strict Content-Security-Policy, HSTS and no framing.
  The trips API masks contact details in what it returns, and is rate limited.
- The recordings bucket blocks public access and refuses plain HTTP. Tables and queues are
  encrypted at rest.
- Raw phone coordinates are never stored: only the position snapped to the route.
