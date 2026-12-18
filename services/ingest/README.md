# Ingest service (`@fogmode/ingest`)

Owner: Mrinal. Gets train data in, keeps it honest when RailRadar fails, and serves the trips API.

```text
src/
├── handlers/                 One file per Lambda (bundled to dist/<name>/index.js)
│   ├── poller.ts             Scheduler, every minute: poll due runs, record, emit TrainRunUpdated
│   ├── ticker.ts             Scheduler, every minute: emit TripTick for trips at risk
│   ├── replayer.ts           Manual: replay a recorded night with a simulated clock and outages
│   └── trips-api.ts          HTTP API: create, read, delete trips; phone location fixes
├── railradar/
│   ├── client.ts             The only RailRadar caller in the repository
│   └── errors.ts             Error code -> action (retry, back off, no data, bad input, ...)
├── resilience/
│   ├── retry.ts              1, 2, 4 s backoff for transient errors
│   └── circuit-breaker.ts    Stop calling RailRadar while it is down
├── events/
│   ├── freshness.ts          live / stale / phone / schedule label for each event
│   ├── details.ts            Event builders, typed by @fogmode/contracts
│   └── publisher.ts          EventBridge PutEvents in batches of ten
├── location/snap.ts          Phone fix -> position along leg 1's route
├── storage/                  Trips, TrainRuns (DynamoDB) and recordings (S3)
└── lib/                      Settings, IST clock, Powertools instances, notImplemented
test/unit/                    Vitest; specs.test.ts lists behaviour still to build
template.yaml                 SAM stack
```

## Develop

```powershell
npm test -w @fogmode/ingest
```

```powershell
npm run typecheck -w @fogmode/ingest
```

Tests written with `it.fails(...)` describe behaviour still to build. Once the code works, the
test passes, `it.fails` reports it, and you change it to `it`.

## Deploy

```powershell
./scripts/deploy.ps1 -Stack ingest
```

The shared stack must be deployed first. The poller and ticker schedules start `DISABLED`; see
[docs/runbook.md](../../docs/runbook.md) to turn them on.
