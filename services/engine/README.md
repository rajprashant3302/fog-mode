# Engine service (`@fogmode/engine`)

Owner: Prashant. Turns train updates into a verdict for a journey of two to four trains: the
chance of missing each change, an alert state per change that doesn't flap, the next trains (and
whether each keeps the change after it), and a message only when it matters.

```text
src/
├── handlers/                   One file per Lambda (bundled to dist/<name>/index.js)
│   ├── risk-engine.ts          EventBridge: TrainRunUpdated, TripTick -> verdict, alerts
│   └── telegram-notifier.ts    SNS -> Telegram
├── model/
│   ├── arrival.ts              A_i: arriving train's samples (staleness widens the late tail)
│   ├── departure.ts            D_i+1: onward train's departure samples
│   ├── transfer.ts             T_i: change time from walking distance, stairs and the person
│   ├── fog.ts                  Fog factor shared by every train on a sampled night
│   ├── exceptions.ts           Cancellations, reschedules, diversions that override the odds
│   ├── simulate.ts             Monte Carlo per change and for the whole journey
│   └── random.ts               Seeded random numbers, so replays repeat exactly
├── journey/evaluate.ts         Every change: resolve made/missed, simulate, focus, reasons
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
test/unit/                      Vitest
```

## Develop

```powershell
npm test -w @fogmode/engine
```

```powershell
npm run typecheck -w @fogmode/engine
```

Test against `contracts/examples/*.json` with `loadExample` from `@fogmode/contracts/testing`.

## Deploy

Every push to `main` deploys dev, then prod after approval
([docs/runbook.md](../../docs/runbook.md)). The resources are in
[infra/terraform/modules/engine](../../infra/terraform/modules/engine). The engine can write only
`verdict`, `alertState` and `pushCount` on a trip: its IAM policy enforces it.
