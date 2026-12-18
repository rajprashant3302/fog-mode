#!/usr/bin/env bash
# Build and deploy Fog Mode stacks with AWS SAM, in dependency order.
#
#   ./scripts/deploy.sh                 # all stacks to dev
#   ./scripts/deploy.sh dev ingest      # only the ingest stack
#   ./scripts/deploy.sh prod
#
# The Lambdas are bundled with esbuild (npm run build), then deployed with `sam deploy`.
# Don't run `sam build`: see docs/adr/0004-typescript-and-sam-with-esbuild.md.
set -euo pipefail

stage="${1:-dev}"
stack="${2:-all}"
root="$(cd "$(dirname "$0")/.." && pwd)"

case "$stage" in
  dev) config_env="default" ;;
  prod) config_env="prod" ;;
  *) echo "Stage must be dev or prod" >&2; exit 1 ;;
esac

deploy_stack() {
  (cd "$root/$1" && sam deploy --config-env "$config_env")
}

if [[ "$stack" == "all" || "$stack" == "shared" ]]; then
  deploy_stack infra/shared
fi

for service in ingest engine; do
  if [[ "$stack" == "all" || "$stack" == "$service" ]]; then
    (cd "$root" && npm run build --workspace "@fogmode/$service")
    deploy_stack "services/$service"
  fi
done
