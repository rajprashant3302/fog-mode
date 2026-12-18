# Scripts

| Script                    | What it does                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `deploy.ps1`, `deploy.sh` | Build the Lambdas and deploy the shared, ingest and engine stacks in order. Same options on Windows and macOS/Linux.              |
| `bundle-lambdas.mjs`      | Bundle each `src/handlers/<name>.ts` of a service into `dist/<name>/index.js`. Run through `npm run build -w @fogmode/<service>`. |

Deployment steps, secrets and troubleshooting are in [docs/runbook.md](../docs/runbook.md).
