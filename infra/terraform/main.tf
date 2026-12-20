# Fog Mode, one environment. Required by the challenge and at the core of the design: EventBridge
# (bus + Scheduler), Lambda (all logic), DynamoDB (trips, train runs), SNS (passenger alerts).

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  name_prefix = "${var.project}-${var.environment}"

  # Created by infra/bootstrap. Every role made here must carry it.
  permissions_boundary_arn = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:policy/${local.name_prefix}-workload-boundary"

  services_dir = "${path.root}/../../services"
}

module "foundation" {
  source = "./modules/foundation"

  name_prefix               = local.name_prefix
  data_protection           = var.data_protection
  recordings_retention_days = var.recordings_retention_days
  ops_alert_email           = var.ops_alert_email
  monthly_budget_usd        = var.monthly_budget_usd
}

module "web" {
  source = "./modules/web"

  name_prefix              = local.name_prefix
  permissions_boundary_arn = local.permissions_boundary_arn
  log_retention_days       = var.log_retention_days
  alarm_topic_arn          = module.foundation.ops_alerts_topic_arn
}

module "ingest" {
  source = "./modules/ingest"

  project                     = var.project
  environment                 = var.environment
  name_prefix                 = local.name_prefix
  dist_dir                    = "${local.services_dir}/ingest/dist"
  permissions_boundary_arn    = local.permissions_boundary_arn
  log_level                   = var.log_level
  log_retention_days          = var.log_retention_days
  schedules_enabled           = var.schedules_enabled
  poller_reserved_concurrency = var.poller_reserved_concurrency
  data_protection             = var.data_protection

  cors_allow_origins       = concat([module.web.url], var.extra_cors_origins)
  api_throttle_rate_limit  = var.api_throttle_rate_limit
  api_throttle_burst_limit = var.api_throttle_burst_limit
  create_trip_rate_limit   = var.create_trip_rate_limit
  create_trip_burst_limit  = var.create_trip_burst_limit

  event_bus_name         = module.foundation.event_bus_name
  event_bus_arn          = module.foundation.event_bus_arn
  trips_table_name       = module.foundation.trips_table_name
  trips_table_arn        = module.foundation.trips_table_arn
  train_runs_table_name  = module.foundation.train_runs_table_name
  train_runs_table_arn   = module.foundation.train_runs_table_arn
  recordings_bucket_name = module.foundation.recordings_bucket_name
  recordings_bucket_arn  = module.foundation.recordings_bucket_arn
  ops_alerts_topic_arn   = module.foundation.ops_alerts_topic_arn
}

module "engine" {
  source = "./modules/engine"

  project                  = var.project
  environment              = var.environment
  name_prefix              = local.name_prefix
  dist_dir                 = "${local.services_dir}/engine/dist"
  permissions_boundary_arn = local.permissions_boundary_arn
  log_level                = var.log_level
  log_retention_days       = var.log_retention_days
  data_protection          = var.data_protection

  event_bus_name        = module.foundation.event_bus_name
  event_bus_arn         = module.foundation.event_bus_arn
  trips_table_name      = module.foundation.trips_table_name
  trips_table_arn       = module.foundation.trips_table_arn
  train_runs_table_name = module.foundation.train_runs_table_name
  train_runs_table_arn  = module.foundation.train_runs_table_arn
  ops_alerts_topic_arn  = module.foundation.ops_alerts_topic_arn

  voice_provider        = var.voice_provider
  voice_allowed_numbers = var.voice_allowed_numbers
  twilio_account_sid    = var.twilio_account_sid
  twilio_from_number    = var.twilio_from_number
  twilio_twiml_url      = var.twilio_twiml_url
}
