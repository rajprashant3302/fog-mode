# Ingest service (`@fogmode/ingest`)

Owner: Mrinal. Gets train data in, keeps it honest when RailRadar fails, and serves the trips API.

```text
src/
├── handlers/                 One file per Lambda, thin: wire dependencies, call a module
│   ├── poller.ts             Scheduler, every minute -> runs/poll.ts
│   ├── ticker.ts             Scheduler, every minute -> runs/tick.ts
│   ├── replayer.ts           Invoked by hand -> runs/replay.ts
│   └── trips-api.ts          HTTP API routes -> trips/service.ts
├── runs/
│   ├── state.ts              Run state, applyPoll, and the TrainRunUpdated built from it
│   ├── schedule.ts           How often to poll a run, and when to stop
│   ├── poll.ts               One poller round: fetch, record, update state, emit
│   ├── tick.ts               TripTick for trips with an open risk and a polled run
│   └── replay.ts             Replay recordings with a simulated clock and outages
├── trips/
│   ├── validation.ts         Request bodies, with the field at fault in every error
│   ├── planner.ts            Boarding date -> run start date; connection check; reference data
│   ├── service.ts            Create, read, delete trips; phone location fixes
│   └── errors.ts             ApiError, and what each RailRadar error means for a leg
├── railradar/
│   ├── client.ts             The only RailRadar caller in the repository
│   ├── mappers.ts            RailRadar responses -> Fog Mode shapes, read defensively
│   └── errors.ts             Error code -> action (retry, back off, no data, bad input, ...)
├── resilience/               Retry (1, 2, 4 s) and the circuit breaker
├── location/                 Snap a phone fix to the route; estimate the delay from it
├── events/                   Source labels (live, stale, phone, schedule), builders, publisher
├── storage/                  Trips, TrainRuns (DynamoDB); recordings and route shapes (S3)
└── lib/                      Settings, IST clock, Powertools, AWS clients (services.ts)
test/
├── fixtures/railradar.ts     A fake RailRadar that answers by URL
└── unit/                     Vitest, with AWS mocked by aws-sdk-client-mock
```

## How a trip is created

1. Validate the body. Errors name the field, such as `legs[1].travelDate`.
2. For each leg, find the run: the passenger gives the date they board, RailRadar keys runs by
   the date the train leaves its source. Check both stations are halts, in order.
3. Check the second train leaves after the first arrives, within a day.
4. Fetch delay profiles, coach positions and later trains in parallel. Each is optional.
5. Seed both runs' state and start polling them, save the trip, and emit a first
   `TrainRunUpdated` per run so the engine gives a verdict within seconds.

About ten RailRadar calls per trip; then each run costs one call per poll. Calls time out after
5 s and retry only while the Lambda still has time: creation answers 503 `UPSTREAM_UNAVAILABLE`
before API Gateway's 30 s limit, and a poll round always saves and publishes what it has.

## Develop

```powershell
npm test -w @fogmode/ingest
```

```powershell
npm run typecheck -w @fogmode/ingest
```

## Deploy

Every push to `main` deploys dev, then prod after approval. The resources are in
[infra/terraform/modules/ingest](../../infra/terraform/modules/ingest). The poller and ticker
schedules start off (`schedules_enabled = false` in `infra/terraform/envs/*.tfvars`); see
[docs/runbook.md](../../docs/runbook.md) to turn them on.
