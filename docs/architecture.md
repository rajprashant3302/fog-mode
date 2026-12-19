# Architecture

Fog Mode watches a journey of two to four trains and estimates the chance of missing each
connection, honestly, even when the data is patchy.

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
                                                                        └──> station list: memory,
                                                                             S3 (weekly), RailRadar
```

The trip form suggests stations as the passenger types (`GET /stations`, debounced in the
browser). The trips Lambda keeps RailRadar's station list itself, so the list is never sent to
browsers in bulk; search forgives typos and knows older names such as Bombay
([ingest README](../services/ingest/README.md#station-search)).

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

A run is polled while a trip watches it, more often as it nears a change of trains: hourly when
more than six hours away, then every 20 and 10 minutes, and every 3 minutes in the last 45. Each
run keeps a list of focus times, one per change it is part of (a middle train has two: its arrival
at one change and its departure from the one before). The nearest open focus sets the pace, and
polling stops 90 minutes after the last one (delay included) or when the run ends. The ticker
ticks a trip only while one of its runs is still polled, so a replayed night never gets real-time
ticks.

## Model

A trip has two to four legs; each leg ends where the next begins, and that station is a change
(connection) `i`. For every change:

```text
slack S_i = D_(i+1) - A_i - T_i
P_miss_i  = share of 2,000 samples where S_i < 0
```

- **A_i**, the arriving train's arrival at the change: last observed delay, the train's history
  over the remaining stretch, and a late tail that widens as data ages. A train that hasn't
  reported a station it was due at is treated as late.
- **D_(i+1)**, the onward train's departure: its own delay if it comes from far away.
- **T_i**, the change time: walking distance from coach to coach, stairs, and how fast this person
  moves; a station-size fallback when platforms are unknown.

All changes are simulated on the same sampled nights: one fog factor per sample is shared by every
train, so a foggy night makes every change worse at once. The journey's miss probability is the
share of nights on which at least one open change is missed. A change is decided once its onward
train has left: made if the passenger had time to get across, missed otherwise; decided changes
keep their verdict and are not simulated again.

Each change has its own alert state (`ON_TRACK`, `WATCH`, `AT_RISK`, `LIKELY_MISSED`, then `MADE`
or `MISSED`), with hysteresis, escalating only on a fresh report from one of its own trains. The
trip's state is the worst open change, which becomes the focus of alerts; a backup train for one
change says whether it still keeps the next change. At most four pushes per trip; the bar drops
near the decision deadline, and a move of the focus to a risky change counts as news.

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

### One passenger's trip stays theirs

Accounts are optional. Whether or not the passenger signed in, a trip's link is its key:

- Every trip id is a random UUID (122 random bits), made on the server. Ids can't be guessed or
  counted, and two people creating trips at the same moment always get different ones.
- There is no route that lists trips, and the API never scans the table for a caller. A wrong or
  guessed id answers 404, the same as a deleted trip.
- Answers carry `cache-control: no-store`, and contact details come back masked
  (`r***@example.com`); a phone number never comes back, only whether calls are on. Trip pages
  are sent with `x-robots-tag: noindex, nofollow`.
- A guest's browser stores nothing: no cookies, local storage or account. A signed-in
  passenger's browser keeps one thing, the session (a JWT valid for 7 days, and their profile)
  in local storage under `fogmode.auth`; signing out deletes it. The JWT is signed with a key
  the deploy generates into SSM, which only the trips Lambda can read. Passwords are stored as
  scrypt hashes, never as text.
- Seeing a trip needs only its link; changing it needs its owner key. Creating a trip returns
  a random 256-bit key, once. Stopping the trip or sending a phone location must present it as
  `Authorization: Bearer <key>`, or the API answers 401 (no key) or 403 (wrong key) before
  touching anything. The Trips table keeps only the key's SHA-256, never the key, and the API
  never returns that hash.
- The web app puts the key in the creator's link after `#key=`. Browsers never send that part
  of a link to a server, not even in the Referer header, and the site never stores it, so the key
  stays with whoever holds that link. The trip page offers the creator a view-only link to share
  instead, and a Stop alerts button that deletes the trip once they confirm. A trip saved before
  owner keys existed can't be changed by anyone.
