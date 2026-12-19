# Development: deployed automatically on every push to main.
environment = "dev"

# Turn on once the RailRadar key is in GitHub secrets and the first deploy has synced it to SSM.
schedules_enabled = false

# Disposable: tables and recordings go away with terraform destroy.
data_protection = false

log_level          = "DEBUG"
log_retention_days = 7

# Lets `npm run dev` on a laptop call the dev API.
extra_cors_origins = ["http://localhost:5173"]

# Account-wide, so it lives in one environment only. Needs the OPS_ALERT_EMAIL secret.
monthly_budget_usd = 20
