# Ingest service (`@fogmode/ingest`)

Owner: Mrinal. Gets train data in, keeps it honest when RailRadar fails, and serves the trips API.

```text
src/
├── handlers/                 One file per Lambda, thin: wire dependencies, call a module
│   ├── poller.ts             Scheduler, every minute -> runs/poll.ts
│   ├── ticker.ts             Scheduler, every minute -> runs/tick.ts
│   ├── replayer.ts           Invoked by hand -> runs/replay.ts
│   └── trips-api.ts          HTTP API routes -> trips/service.ts, stations/directory.ts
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
│   ├── owner-key.ts          Who may change a trip: the key handed out once, kept as a hash
│   └── errors.ts             ApiError, and what each RailRadar error means for a leg
├── stations/
│   ├── catalog.ts            Station list parsing and search: ranking, typos, older names
│   ├── directory.ts          Where the list comes from: memory, S3, RailRadar, built-in
│   └── major.ts              The busiest stations, and names such as Bombay or Madras
├── railradar/
│   ├── client.ts             The only RailRadar caller in the repository
│   ├── mappers.ts            RailRadar responses -> Fog Mode shapes, read defensively
│   └── errors.ts             Error code -> action (retry, back off, no data, bad input, ...)
├── resilience/               Retry (1, 2, 4 s) and the circuit breaker
├── location/                 Snap a phone fix to the route; estimate the delay from it
├── events/                   Source labels (live, stale, phone, schedule), builders, publisher
├── storage/                  Trips, TrainRuns (DynamoDB); recordings, route shapes, stations (S3)
└── lib/                      Settings, IST clock, Powertools, AWS clients (services.ts)
test/
├── fixtures/railradar.ts     A fake RailRadar that answers by URL
└── unit/                     Vitest, with AWS mocked by aws-sdk-client-mock
```

## How a trip is created

1. Validate the body: two to four trains, each starting where the one before ends, no station
   twice. Errors name the field, such as `legs[1].travelDate`.
2. For each leg, in parallel, find the run: the passenger gives the date they board, RailRadar
   keys runs by the date the train leaves its source. Check both stations are halts, in order.
3. At each change of trains, check the onward train leaves after the arriving one gets in,
   within a day.
4. Fetch reference data in parallel, each part optional: a delay profile per train, and per
   change both trains' coach positions and the later trains to where the onward leg ends.
5. Seed every run's state and start polling it, save the trip, and emit a first
   `TrainRunUpdated` per run so the engine gives a verdict within seconds.

A run polls fastest near its focus times: when it reaches or leaves a station where a watching
trip changes trains. A train in the middle of a journey has two, and a run several trips watch
has theirs too. Polling stops once every focus time is 90 minutes behind, delay included.

About ten RailRadar calls for a two-train trip, up to about 25 for four; then each run costs one
call per poll. Calls time out after 5 s and retry only while the Lambda still has time: creation
answers 503 `UPSTREAM_UNAVAILABLE` before API Gateway's 30 s limit, and a poll round always
saves and publishes what it has.

## Station search

`GET /stations?q=kanp&limit=8` suggests stations for the trip form; the browser asks as the
passenger types (debounced), so the full list never leaves AWS. RailRadar's terms forbid passing
the list on in bulk, so it is not in the repository either.

- **The list.** The trips Lambda fetches RailRadar's `/lookup/stations/compressed` (about 8,700
  stations, the same codes trips are checked against) with the key it already reads from SSM. It
  keeps a copy at `stations/en.json` in the recordings bucket, refreshed weekly, and in memory
  for six hours. If RailRadar fails it uses the old copy, or failing that the built-in list of
  major stations, and tries again after 15 minutes.
- **Ranking.** Exact code, exact name, code prefix, then names whose words start with each word
  typed, then names containing it. Major stations rank higher, open ones before closed.
- **Typos.** When the exact matches leave room, names a typo or two away fill it ("kanpru",
  "dehli", "varansi", "new dlehi"), flagged `closeMatch` and shown under "Did you mean". Words up
  to four letters are not forgiven; five to seven allow one typo, longer ones two.
- **Older names.** "Bombay", "Madras", "Calcutta", "Bangalore", "Allahabad" and a few more find
  today's stations (`STATION_ALIASES` in `stations/major.ts`).
- Answers are cached by browsers for an hour (`public, max-age=3600`); nothing in them is personal.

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
