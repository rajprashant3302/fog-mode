# Fog Mode

Know before the junction whether you'll make your second train, and what to take if you won't.

Fog Mode watches a two-train journey home through North India's fog season. It estimates the chance
of missing the connection from live train status. When data goes stale or the API fails, it widens
that estimate honestly instead of going quiet. It alerts only when something has really changed,
and it offers the next trains you can still make.

Built for [Winter Hacks](https://www.wemakedevs.org/aws/winter) (WeMakeDevs and AWS Builder Center),
December 17 to 20, 2026.

## Architecture

```text
EventBridge Scheduler ──> ingest: poller ──> RailRadar API
                              │
ingest: replayer ─────────────┤  TrainRunUpdated, TripTick
                              v
                  EventBridge bus (fogmode-<stage>)
                              │
                              v
                  engine: risk engine ──> SNS ──> email, Telegram
                              │
web (Amplify) ──> API Gateway ──> ingest: trips API
                              │
          DynamoDB (Trips, TrainRuns) + S3 (recorded responses)
```

More in [docs/architecture.md](docs/architecture.md). Three CloudFormation stacks, deployed in
this order:

| Stack  | Path              | Owner    | Creates                                                                         |
| ------ | ----------------- | -------- | ------------------------------------------------------------------------------- |
| Shared | `infra/shared`    | Mrinal   | Event bus, DynamoDB tables, recordings bucket, ops alerts topic, SSM parameters |
| Ingest | `services/ingest` | Mrinal   | Poller, ticker, replayer, trips API, failure alarms                             |
| Engine | `services/engine` | Prashant | Risk engine, user alerts topic, Telegram notifier, dead-letter queue            |

## Repository layout

TypeScript everywhere, in one npm workspaces monorepo.

```text
.
├── contracts/                @fogmode/contracts: the agreement between the halves
│   ├── events/  data/  api/  JSON Schemas and OpenAPI (the source of truth)
│   ├── examples/             Valid examples, used as test fixtures
│   └── src/                  Generated TypeScript types + test helpers
├── services/
│   ├── ingest/               @fogmode/ingest: data in (Mrinal)
│   │   ├── src/handlers/     One file per Lambda
│   │   ├── src/railradar/    The only RailRadar client
│   │   ├── src/resilience/   Retry and circuit breaker
│   │   ├── src/...           events, location, storage, lib
│   │   ├── test/unit/
│   │   └── template.yaml     SAM stack
│   └── engine/               @fogmode/engine: decision out (Prashant)
│       ├── src/handlers/
│       ├── src/model/        A1, D2, T, fog factor, Monte Carlo
│       ├── src/alerts/       States, push policy, messages
│       ├── src/...           alternatives, stations, notify, storage, events, lib
│       ├── test/unit/
│       └── template.yaml
├── web/                      @fogmode/web: React + Vite + Tailwind, hosted on Amplify
│   └── src/pages/            trip-entry (Mrinal), verdict (Prashant)
├── infra/shared/             Foundation stack: bus, tables, bucket, SSM parameters
├── docs/                     Architecture, decision records, runbook
├── scripts/                  Bundling and deploy scripts
└── amplify.yml               Amplify Hosting build settings
```

## Getting started

Prerequisites: Node.js 24 (see `.nvmrc`), AWS CLI v2, AWS SAM CLI, an AWS account.

```powershell
npm ci
```

```powershell
npm run check
```

| Command                           | What it does                                                 |
| --------------------------------- | ------------------------------------------------------------ |
| `npm run check`                   | Lint, type-check and test every workspace                    |
| `npm test`                        | Vitest in every workspace                                    |
| `npm run typecheck`               | `tsc --noEmit` in every workspace                            |
| `npm run lint` / `npm run format` | Biome check / fix                                            |
| `npm run build`                   | Bundle the Lambdas into `services/*/dist`, build the web app |
| `npm run generate`                | Regenerate contract types after changing a JSON Schema       |
| `npm run dev -w @fogmode/web`     | Web app at http://localhost:5173                             |

## Deploy

See [docs/runbook.md](docs/runbook.md). In short: store the RailRadar key in SSM, then run
`./scripts/deploy.ps1`.

## Working agreement

- `infra/` and `services/ingest/` belong to Mrinal. `services/engine/` belongs to Prashant.
  `web/` is split by page.
- A change to `contracts/` needs both owners' approval and must stay backwards compatible.
- Every change goes through a pull request that the other person reviews.

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Data credits

Live train data comes from [RailRadar](https://railradar.in/docs), an independent service that is
not affiliated with Indian Railways, CRIS or IRCTC. Station data comes from
[datameet/railways](https://github.com/datameet/railways) (CC0).

## AI tools used

- Claude Code: initial repository scaffold.
- Add every other AI coding tool you use here. The hackathon rules require the list in the writeup.

## License

[MIT](LICENSE)
