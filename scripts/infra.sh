#!/usr/bin/env bash
# Run Terraform for Fog Mode from a laptop (macOS/Linux). Same as scripts/infra.ps1.
#
#   ./scripts/infra.sh bootstrap          # once per AWS account
#   ./scripts/infra.sh plan dev
#   ./scripts/infra.sh apply dev
#   ./scripts/infra.sh destroy dev
#   ./scripts/infra.sh output prod
#
# Needs AWS credentials, Terraform >= 1.10, Node.js and npm. For alarm emails, export
# TF_VAR_ops_alert_email first.
set -euo pipefail

action="${1:?usage: infra.sh bootstrap|plan|apply|destroy|output [dev|prod]}"
environment="${2:-dev}"
region="${AWS_REGION:-ap-south-1}"
project="fogmode"
root="$(cd "$(dirname "$0")/.." && pwd)"

case "$environment" in dev | prod) ;; *) echo "environment must be dev or prod" >&2; exit 1 ;; esac

account="$(aws sts get-caller-identity --query Account --output text)"
state_bucket="$project-tfstate-$account-$region"
echo "AWS account $account, region $region, state bucket $state_bucket"

if [[ "$action" == "bootstrap" ]]; then
  dir="$root/infra/bootstrap"
  backend=(-backend-config="bucket=$state_bucket" -backend-config="key=$project/bootstrap/terraform.tfstate"
    -backend-config="region=$region" -backend-config="use_lockfile=true" -backend-config="encrypt=true")

  if aws s3api head-bucket --bucket "$state_bucket" 2>/dev/null; then
    terraform -chdir="$dir" init -input=false -reconfigure "${backend[@]}"
    terraform -chdir="$dir" apply -input=false
  else
    # First run: the state bucket doesn't exist yet, so start with local state and move it in.
    printf 'terraform {\n  backend "local" {}\n}\n' >"$dir/backend_override.tf"
    trap 'rm -f "$dir/backend_override.tf"' EXIT
    terraform -chdir="$dir" init -input=false -reconfigure
    terraform -chdir="$dir" apply -input=false
    rm -f "$dir/backend_override.tf"
    terraform -chdir="$dir" init -input=false -migrate-state -force-copy "${backend[@]}"
    rm -f "$dir"/terraform.tfstate*
  fi
  echo
  echo "Put these in GitHub (Settings -> Secrets and variables -> Actions -> Variables):"
  terraform -chdir="$dir" output -json github_settings
  exit 0
fi

dir="$root/infra/terraform"
var_file="envs/$environment.tfvars"

if [[ "$action" != "output" ]]; then
  # Terraform zips services/*/dist, so the Lambda bundles must exist even to destroy.
  (cd "$root" && npm run build -w @fogmode/ingest -w @fogmode/engine)
fi

terraform -chdir="$dir" init -input=false -reconfigure \
  -backend-config="bucket=$state_bucket" \
  -backend-config="key=$project/$environment/terraform.tfstate" \
  -backend-config="region=$region"

case "$action" in
  plan) terraform -chdir="$dir" plan -input=false -var-file="$var_file" ;;
  apply) terraform -chdir="$dir" apply -input=false -var-file="$var_file" ;;
  output) terraform -chdir="$dir" output ;;
  destroy)
    # Lift deletion protection first (no-op in dev), then destroy. Terraform asks to confirm.
    terraform -chdir="$dir" apply -input=false -var-file="$var_file" -var=data_protection=false \
      -target=module.foundation
    terraform -chdir="$dir" destroy -input=false -var-file="$var_file" -var=data_protection=false
    ;;
  *) echo "unknown action $action" >&2; exit 1 ;;
esac
