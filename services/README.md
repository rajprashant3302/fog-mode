# Services

Two backend services that talk only through events on the EventBridge bus
([ADR 0001](../docs/adr/0001-split-by-event-bus.md)).

| Service                       | Package           | Owner    | Role                                                                     |
| ----------------------------- | ----------------- | -------- | ------------------------------------------------------------------------ |
| [`ingest/`](ingest/README.md) | `@fogmode/ingest` | Mrinal   | Data in: RailRadar, recordings, replays, failure handling, trips API     |
| [`engine/`](engine/README.md) | `@fogmode/engine` | Prashant | Decision out: miss probability, alert states, next trains, notifications |

Both follow the same layout:

```text
<service>/
├── src/handlers/   One file per Lambda, bundled to dist/<name>/index.js
├── src/lib/        Settings, clock, Powertools instances
├── src/...         Domain modules, each with unit tests
└── test/unit/      Vitest
```

Their AWS resources are Terraform modules in [infra/terraform/modules](../infra/terraform/modules):
`ingest` and `engine`, on top of `foundation` (bus, tables, bucket) and `web`.
