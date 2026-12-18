# Engine service (`@fogmode/engine`)

Owner: Prashant. Turns train updates into a verdict: the chance of missing the connection, an
alert state that doesn't flap, the next trains, and a message only when it matters.

```text
src/
├── handlers/                   One file per Lambda (bundled to dist/<name>/index.js)
│   ├── risk-engine.ts          EventBridge: TrainRunUpdated, TripTick -> verdict, alerts
│   └── telegram-notifier.ts    SNS -> Telegram
├── model/
│   ├── arrival.ts              A1: leg 1 arrival samples (staleness widens the late tail)
│   ├── departure.ts            D2: leg 2 departure samples
│   ├── transfer.ts             T: change time from walking distance, stairs and the person
│   ├── fog.ts                  Shared fog factor linking both legs
│   ├── simulate.ts             Monte Carlo: P_miss = share of samples with D2 - A1 - T < 0
│   └── random.ts               Seeded random numbers, so replays repeat exactly
├── alerts/
│   ├── states.ts               ON_TRACK, WATCH, AT_RISK, LIKELY_MISSED with hysteresis
│   ├── policy.ts               When to push: fresh news, at most four, deadline-aware
│   └── messages.ts             The words the passenger reads
├── alternatives/ranking.ts     Next trains, ranked by chance of making them
├── stations/                   Station-size fallbacks and per-station profiles (JSON)
├── storage/                    Trips (verdict fields only) and TrainRuns (read-only)
├── notify/                     SNS user alerts and the Telegram Bot API
├── events/                     ConnectionRiskChanged builder and EventBridge publisher
└── lib/                        Settings, IST clock, Powertools instances, notImplemented
test/unit/                      Vitest; specs.test.ts lists behaviour still to build
template.yaml                   SAM stack
```

## Develop

```powershell
npm test -w @fogmode/engine
```

```powershell
npm run typecheck -w @fogmode/engine
```

Until ingest emits real events, test against `contracts/examples/*.json` with `loadExample` from
`@fogmode/contracts/testing`. Tests written with `it.fails(...)` describe behaviour still to
build: change them to `it` once the code works.

## Deploy

```powershell
./scripts/deploy.ps1 -Stack engine
```

The shared stack must be deployed first. The engine can write only `verdict`, `alertState` and
`pushCount` on a trip: IAM enforces it (`WriteVerdictFieldsOnly` in `template.yaml`).
