<#
.SYNOPSIS
  Run Terraform for Fog Mode from a laptop. GitHub Actions does the same for every push to main;
  use this for the one-time bootstrap, or to plan or destroy by hand.

.EXAMPLE
  ./scripts/infra.ps1 -Action bootstrap              # once per AWS account
  ./scripts/infra.ps1 -Action plan -Environment dev
  ./scripts/infra.ps1 -Action apply -Environment dev
  ./scripts/infra.ps1 -Action destroy -Environment dev
  ./scripts/infra.ps1 -Action output -Environment prod

.NOTES
  Needs AWS credentials in the shell (aws sts get-caller-identity works), Terraform >= 1.10,
  Node.js and npm. For alarm emails, set $env:TF_VAR_ops_alert_email first.
#>
param(
    [Parameter(Mandatory)]
    [ValidateSet("bootstrap", "plan", "apply", "destroy", "output")]
    [string]$Action,

    [ValidateSet("dev", "prod")]
    [string]$Environment = "dev",

    [string]$Region = "ap-south-1",
    [string]$Project = "fogmode"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

function Invoke-Checked([string]$what, [scriptblock]$command) {
    & $command
    if ($LASTEXITCODE -ne 0) { throw "$what failed with exit code $LASTEXITCODE" }
}

$account = aws sts get-caller-identity --query Account --output text
if ($LASTEXITCODE -ne 0) { throw "No AWS credentials. Sign in first (aws configure sso, or aws login)." }
$stateBucket = "$Project-tfstate-$account-$Region"
Write-Host "AWS account $account, region $Region, state bucket $stateBucket"

# ------------------------------------------------------------------ bootstrap
if ($Action -eq "bootstrap") {
    $dir = Join-Path $root "infra/bootstrap"
    $backend = @("-backend-config=bucket=$stateBucket", "-backend-config=key=$Project/bootstrap/terraform.tfstate",
        "-backend-config=region=$Region", "-backend-config=use_lockfile=true", "-backend-config=encrypt=true")

    # Windows PowerShell turns a native command's stderr into errors, so check quietly.
    $ErrorActionPreference = "Continue"
    aws s3api head-bucket --bucket $stateBucket *> $null
    $bucketExists = $LASTEXITCODE -eq 0
    $ErrorActionPreference = "Stop"

    if ($bucketExists) {
        Invoke-Checked "terraform init" { terraform -chdir=$dir init -input=false -reconfigure @backend }
        Invoke-Checked "terraform apply" { terraform -chdir=$dir apply -input=false }
    }
    else {
        # First run: the state bucket doesn't exist yet, so start with local state and move it in.
        $override = Join-Path $dir "backend_override.tf"
        # UTF-8 without a BOM, one block per line: Terraform rejects a nested block on one line.
        [System.IO.File]::WriteAllText($override, "terraform {`n  backend `"local`" {}`n}`n")
        try {
            Invoke-Checked "terraform init" { terraform -chdir=$dir init -input=false -reconfigure }
            Invoke-Checked "terraform apply" { terraform -chdir=$dir apply -input=false }
        }
        finally {
            Remove-Item $override -Force
        }
        Invoke-Checked "move state into S3" { terraform -chdir=$dir init -input=false -migrate-state -force-copy @backend }
        Remove-Item (Join-Path $dir "terraform.tfstate*") -Force -ErrorAction SilentlyContinue
    }
    Write-Host "`nPut these in GitHub (Settings -> Secrets and variables -> Actions -> Variables):"
    terraform -chdir=$dir output -json github_settings
    exit 0
}

# ------------------------------------------------------------------ one environment
$dir = Join-Path $root "infra/terraform"
$varFile = "envs/$Environment.tfvars"

if ($Action -ne "output") {
    # Terraform zips services/*/dist, so the Lambda bundles must exist even to destroy.
    Push-Location $root
    try { Invoke-Checked "build Lambdas" { npm run build -w @fogmode/ingest -w @fogmode/engine } }
    finally { Pop-Location }
}

Invoke-Checked "terraform init" {
    terraform -chdir=$dir init -input=false -reconfigure `
        "-backend-config=bucket=$stateBucket" `
        "-backend-config=key=$Project/$Environment/terraform.tfstate" `
        "-backend-config=region=$Region"
}

switch ($Action) {
    "plan" { Invoke-Checked "terraform plan" { terraform -chdir=$dir plan -input=false "-var-file=$varFile" } }
    "apply" { Invoke-Checked "terraform apply" { terraform -chdir=$dir apply -input=false "-var-file=$varFile" } }
    "output" { Invoke-Checked "terraform output" { terraform -chdir=$dir output } }
    "destroy" {
        # Lift deletion protection first (no-op in dev), then destroy. Terraform asks to confirm.
        Invoke-Checked "lift data protection" {
            terraform -chdir=$dir apply -input=false "-var-file=$varFile" -var=data_protection=false `
                -target=module.foundation
        }
        Invoke-Checked "terraform destroy" {
            terraform -chdir=$dir destroy -input=false "-var-file=$varFile" -var=data_protection=false
        }
    }
}
