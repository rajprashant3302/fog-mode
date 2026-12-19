# Production: what judges and passengers use. Deployed after approval in the GitHub prod
# environment.
environment = "prod"

schedules_enabled = false

# Deletion protection and point-in-time recovery; the destroy workflow lifts them first.
data_protection = true

log_level          = "INFO"
log_retention_days = 30
