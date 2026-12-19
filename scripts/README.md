# Scripts

| Script                  | What it does                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `infra.ps1`, `infra.sh` | Terraform from a laptop: the one-time `bootstrap`, then `plan`, `apply`, `destroy` or `output` for dev or prod.                   |
| `replay.mjs`            | Replay a recorded night through the replayer Lambda.                                                                              |
| `bundle-lambdas.mjs`    | Bundle each `src/handlers/<name>.ts` of a service into `dist/<name>/index.js`. Run through `npm run build -w @fogmode/<service>`. |

Deployment steps, secrets and troubleshooting are in [docs/runbook.md](../docs/runbook.md).
