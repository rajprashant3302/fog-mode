<#
.SYNOPSIS
  Build and deploy Fog Mode stacks with AWS SAM, in dependency order.

.EXAMPLE
  ./scripts/deploy.ps1                       # all stacks to dev
  ./scripts/deploy.ps1 -Stack ingest         # only the ingest stack
  ./scripts/deploy.ps1 -Stage prod

.NOTES
  The Lambdas are bundled with esbuild (npm run build), then deployed with `sam deploy`.
  Don't run `sam build`: see docs/adr/0004-typescript-and-sam-with-esbuild.md.
#>
param(
    [ValidateSet("dev", "prod")]
    [string]$Stage = "dev",

    [ValidateSet("all", "shared", "ingest", "engine")]
    [string]$Stack = "all"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$configEnv = if ($Stage -eq "prod") { "prod" } else { "default" }

function Invoke-Checked([string]$what, [scriptblock]$command) {
    & $command
    if ($LASTEXITCODE -ne 0) { throw "$what failed with exit code $LASTEXITCODE" }
}

function Deploy-Stack([string]$path) {
    Push-Location (Join-Path $root $path)
    try {
        Invoke-Checked "sam deploy ($path)" { sam deploy --config-env $configEnv }
    }
    finally {
        Pop-Location
    }
}

if ($Stack -in @("all", "shared")) {
    Deploy-Stack "infra/shared"
}

foreach ($service in @("ingest", "engine")) {
    if ($Stack -in @("all", $service)) {
        Push-Location $root
        try {
            Invoke-Checked "build ($service)" { npm run build --workspace "@fogmode/$service" }
        }
        finally {
            Pop-Location
        }
        Deploy-Stack "services/$service"
    }
}
