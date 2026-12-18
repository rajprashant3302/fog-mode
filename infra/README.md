# Infrastructure

Owner: Mrinal.

| Folder    | Stack                    | What it creates                                                                                                 |
| --------- | ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `shared/` | `fogmode-<stage>-shared` | Event bus, Trips and TrainRuns tables, recordings bucket, ops alerts topic, and SSM parameters with their names |

Each service keeps its own stack next to its code (`services/ingest/template.yaml`,
`services/engine/template.yaml`) and reads the shared names from SSM
([ADR 0003](../docs/adr/0003-ssm-for-cross-stack-names.md)). Deploy `shared` first:
[docs/runbook.md](../docs/runbook.md).
