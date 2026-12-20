# Production: what judges and passengers use. Deployed after approval in the GitHub prod
# environment.
environment = "prod"

# Poller and ticker run every minute. Without them no verdict is computed and no alert goes out.
# Spends RailRadar quota; the key is in SSM.
schedules_enabled = true

# Deletion protection and point-in-time recovery; the destroy workflow lifts them first.
data_protection = true

log_level          = "INFO"
log_retention_days = 30
