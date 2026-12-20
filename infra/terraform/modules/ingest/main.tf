# Ingest service: polls RailRadar, records every response, replays recorded nights, handles API
# failures and serves the trips API. Code: services/ingest. Owner: Mrinal.

terraform {
  required_version = ">= 1.10.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
data "aws_region" "current" {}

locals {
  railradar_parameter_name = "/${var.project}/${var.environment}/railradar-api-key"
  railradar_parameter_arn  = "arn:${data.aws_partition.current.partition}:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter${local.railradar_parameter_name}"

  # Session-signing key. The deploy workflow creates it once with a random value; it never
  # enters Terraform state, and only the trips API can read it.
  jwt_parameter_name = "/${var.project}/${var.environment}/jwt-secret"
  jwt_parameter_arn  = "arn:${data.aws_partition.current.partition}:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter${local.jwt_parameter_name}"

  # The bot token the deploy syncs. The trips API uses it to answer the bot's webhook.
  telegram_parameter_name = "/${var.project}/${var.environment}/telegram-bot-token"
  telegram_parameter_arn  = "arn:${data.aws_partition.current.partition}:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter${local.telegram_parameter_name}"

  common_environment = {
    STAGE                       = var.environment
    POWERTOOLS_SERVICE_NAME     = "fogmode-ingest"
    POWERTOOLS_LOG_LEVEL        = var.log_level
    EVENT_BUS_NAME              = var.event_bus_name
    TRIPS_TABLE_NAME            = var.trips_table_name
    TRAIN_RUNS_TABLE_NAME       = var.train_runs_table_name
    RECORDINGS_BUCKET_NAME      = var.recordings_bucket_name
    RAILRADAR_API_KEY_PARAMETER = local.railradar_parameter_name
  }

  alarm_actions = [var.ops_alerts_topic_arn]
}

# Registered passenger accounts for JWT sign-in and saved alert contact defaults.
resource "aws_dynamodb_table" "users" {
  name                        = "${var.name_prefix}-users"
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "userId"
  deletion_protection_enabled = var.data_protection

  attribute {
    name = "userId"
    type = "S"
  }

  attribute {
    name = "email"
    type = "S"
  }

  global_secondary_index {
    name            = "by-email"
    projection_type = "ALL"

    key_schema {
      attribute_name = "email"
      key_type       = "HASH"
    }
  }

  point_in_time_recovery {
    enabled = var.data_protection
  }

  server_side_encryption {
    enabled = true
  }
}

# ------------------------------------------------------------------ shared policy pieces

data "aws_iam_policy_document" "read_railradar_key" {
  statement {
    sid       = "ReadRailRadarKey"
    actions   = ["ssm:GetParameter"]
    resources = [local.railradar_parameter_arn]
  }

  statement {
    sid       = "DecryptThroughSsm"
    actions   = ["kms:Decrypt"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${data.aws_region.current.region}.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "publish_events" {
  statement {
    sid       = "PublishToBus"
    actions   = ["events:PutEvents"]
    resources = [var.event_bus_arn]
  }
}

# ------------------------------------------------------------------ poller

data "aws_iam_policy_document" "poller" {
  source_policy_documents = [
    data.aws_iam_policy_document.read_railradar_key.json,
    data.aws_iam_policy_document.publish_events.json,
  ]

  statement {
    sid = "TrainRuns"
    actions = [
      "dynamodb:BatchGetItem",
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:Query",
      "dynamodb:UpdateItem",
    ]
    resources = [var.train_runs_table_arn, "${var.train_runs_table_arn}/index/*"]
  }

  statement {
    sid       = "RecordResponses"
    actions   = ["s3:PutObject"]
    resources = ["${var.recordings_bucket_arn}/raw/*"]
  }
}

module "poller" {
  source = "../lambda-function"

  function_name            = "${var.name_prefix}-poller"
  description              = "Fetches train runs that are due, records responses, emits TrainRunUpdated."
  source_dir               = "${var.dist_dir}/poller"
  timeout                  = 60
  reserved_concurrency     = var.poller_reserved_concurrency
  environment              = local.common_environment
  policy_json              = data.aws_iam_policy_document.poller.json
  permissions_boundary_arn = var.permissions_boundary_arn
  log_retention_days       = var.log_retention_days
  alarm_actions            = local.alarm_actions

  # A failed round is not retried: the next minute polls again, and a retry would only spend
  # RailRadar quota twice. Stale invocations are dropped rather than queued.
  async = {
    maximum_retry_attempts       = 0
    maximum_event_age_in_seconds = 60
  }

  errors_alarm = {
    threshold   = 3
    description = "The poller Lambda itself is failing. Trips are running on fallbacks."
  }
}

# ------------------------------------------------------------------ ticker

data "aws_iam_policy_document" "ticker" {
  source_policy_documents = [data.aws_iam_policy_document.publish_events.json]

  statement {
    sid       = "ReadTrips"
    actions   = ["dynamodb:Scan", "dynamodb:GetItem"]
    resources = [var.trips_table_arn]
  }

  statement {
    sid       = "ReadTrainRuns"
    actions   = ["dynamodb:BatchGetItem", "dynamodb:GetItem", "dynamodb:Query"]
    resources = [var.train_runs_table_arn, "${var.train_runs_table_arn}/index/*"]
  }
}

module "ticker" {
  source = "../lambda-function"

  function_name            = "${var.name_prefix}-ticker"
  description              = "Emits TripTick for trips with an open risk, so verdicts age even without data."
  source_dir               = "${var.dist_dir}/ticker"
  timeout                  = 30
  environment              = local.common_environment
  policy_json              = data.aws_iam_policy_document.ticker.json
  permissions_boundary_arn = var.permissions_boundary_arn
  log_retention_days       = var.log_retention_days
  alarm_actions            = local.alarm_actions

  async = {
    maximum_retry_attempts       = 0
    maximum_event_age_in_seconds = 60
  }

  errors_alarm = {
    threshold   = 3
    description = "The ticker is failing. Open risks are not being re-evaluated."
  }
}

# ------------------------------------------------------------------ replayer (invoked by hand)

data "aws_iam_policy_document" "replayer" {
  source_policy_documents = [data.aws_iam_policy_document.publish_events.json]

  statement {
    sid       = "ListRecordings"
    actions   = ["s3:ListBucket"]
    resources = [var.recordings_bucket_arn]
  }

  statement {
    sid       = "ReadRecordings"
    actions   = ["s3:GetObject"]
    resources = ["${var.recordings_bucket_arn}/raw/*"]
  }

  statement {
    sid = "TrainRuns"
    actions = [
      "dynamodb:BatchGetItem",
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:Query",
      "dynamodb:UpdateItem",
    ]
    resources = [var.train_runs_table_arn, "${var.train_runs_table_arn}/index/*"]
  }

  # A replay from the start clears its trips' verdicts (TripsRepository.restartVerdict).
  statement {
    sid       = "RestartTripVerdicts"
    actions   = ["dynamodb:UpdateItem"]
    resources = [var.trips_table_arn]
  }
}

module "replayer" {
  source = "../lambda-function"

  function_name            = "${var.name_prefix}-replayer"
  description              = "Replays a recorded night through the bus with a simulated clock and an optional outage."
  source_dir               = "${var.dist_dir}/replayer"
  timeout                  = 900
  memory_size              = 512
  environment              = local.common_environment
  policy_json              = data.aws_iam_policy_document.replayer.json
  permissions_boundary_arn = var.permissions_boundary_arn
  log_retention_days       = var.log_retention_days
}

# ------------------------------------------------------------------ trips API

data "aws_iam_policy_document" "trips_api" {
  source_policy_documents = [
    data.aws_iam_policy_document.read_railradar_key.json,
    data.aws_iam_policy_document.publish_events.json,
  ]

  statement {
    sid       = "ReadJwtSecretAndBotToken"
    actions   = ["ssm:GetParameter"]
    resources = [local.jwt_parameter_arn, local.telegram_parameter_arn]
  }

  statement {
    sid       = "Trips"
    actions   = ["dynamodb:DeleteItem", "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"]
    resources = [var.trips_table_arn]
  }

  statement {
    sid = "Users"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:Query",
      "dynamodb:UpdateItem",
    ]
    resources = [aws_dynamodb_table.users.arn, "${aws_dynamodb_table.users.arn}/index/*"]
  }

  statement {
    sid = "TrainRuns"
    actions = [
      "dynamodb:BatchGetItem",
      "dynamodb:DeleteItem",
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:Query",
      "dynamodb:UpdateItem",
    ]
    resources = [var.train_runs_table_arn, "${var.train_runs_table_arn}/index/*"]
  }

  # Records the responses fetched while creating a trip, caches route shapes, and caches
  # RailRadar's station list for GET /stations (refreshed weekly, never served whole).
  statement {
    sid     = "RecordingsRoutesAndStations"
    actions = ["s3:GetObject", "s3:PutObject"]
    resources = [
      "${var.recordings_bucket_arn}/raw/*",
      "${var.recordings_bucket_arn}/routes/*",
      "${var.recordings_bucket_arn}/stations/*",
    ]
  }

  # Without ListBucket, S3 answers a missing route with 403 instead of NoSuchKey.
  statement {
    sid       = "ListRecordings"
    actions   = ["s3:ListBucket"]
    resources = [var.recordings_bucket_arn]
  }
}

module "trips_api" {
  source = "../lambda-function"

  function_name = "${var.name_prefix}-trips-api"
  description   = "Creates, reads and deletes trips; accepts phone location fixes; suggests stations."
  source_dir    = "${var.dist_dir}/trips-api"
  timeout       = 29 # API Gateway gives up at 30 s; creating a trip makes ~10 RailRadar calls
  policy_json   = data.aws_iam_policy_document.trips_api.json

  environment = merge(local.common_environment, {
    USERS_TABLE_NAME     = aws_dynamodb_table.users.name
    JWT_SECRET_PARAMETER = local.jwt_parameter_name
    # POST /telegram/webhook replies to whoever messages the bot with their chat ID.
    TELEGRAM_BOT_TOKEN_PARAMETER = local.telegram_parameter_name
    # Responses carry owner keys and session tokens; X-Ray would keep them for 30 days.
    POWERTOOLS_TRACER_CAPTURE_RESPONSE = "false"
  })
  permissions_boundary_arn = var.permissions_boundary_arn
  log_retention_days       = var.log_retention_days
  alarm_actions            = local.alarm_actions

  errors_alarm = {
    threshold   = 3
    description = "The trips API Lambda is failing. Passengers can't create or open trips."
  }
}
