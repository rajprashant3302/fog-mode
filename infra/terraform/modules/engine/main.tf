# Engine service: estimates the chance of missing the connection, runs the alert states, ranks the
# next trains and notifies the passenger. Code: services/engine. Owner: Prashant.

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
  telegram_parameter_name = "/${var.project}/${var.environment}/telegram-bot-token"
  telegram_parameter_arn  = "arn:${data.aws_partition.current.partition}:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter${local.telegram_parameter_name}"
  twilio_parameter_name   = "/${var.project}/${var.environment}/twilio-auth-token"
  twilio_parameter_arn    = "arn:${data.aws_partition.current.partition}:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter${local.twilio_parameter_name}"

  # Both functions read all of these at start-up (src/lib/config.ts).
  common_environment = {
    STAGE                        = var.environment
    POWERTOOLS_SERVICE_NAME      = "fogmode-engine"
    POWERTOOLS_LOG_LEVEL         = var.log_level
    EVENT_BUS_NAME               = var.event_bus_name
    TRIPS_TABLE_NAME             = var.trips_table_name
    TRAIN_RUNS_TABLE_NAME        = var.train_runs_table_name
    USER_ALERTS_TOPIC_ARN        = aws_sns_topic.user_alerts.arn
    TELEGRAM_BOT_TOKEN_PARAMETER = local.telegram_parameter_name
    VOICE_CALLS_TABLE_NAME       = aws_dynamodb_table.voice_calls.name
    VOICE_PROVIDER               = var.voice_provider
    VOICE_ALLOWED_NUMBERS        = var.voice_allowed_numbers
    VOICE_ORIGINATION_IDENTITY   = var.voice_origination_identity
    VOICE_CONFIGURATION_SET_NAME = var.voice_configuration_set_name
    TWILIO_ACCOUNT_SID           = var.twilio_account_sid
    TWILIO_FROM_NUMBER           = var.twilio_from_number
    TWILIO_TWIML_URL             = var.twilio_twiml_url
    TWILIO_AUTH_TOKEN_PARAMETER  = local.twilio_parameter_name
  }

  alarm_actions = [var.ops_alerts_topic_arn]
}

# ------------------------------------------------------------------ passenger alerts

# Messages carry tripId, channel and (for email) recipient attributes. Each email subscription
# filters on its recipient, so a passenger receives only their own trips' alerts.
resource "aws_sns_topic" "user_alerts" {
  name = "${var.name_prefix}-user-alerts"
}

# Audit trail and dedupe guard for outbound voice calls (at most 1 per alert, 2 per trip).
resource "aws_dynamodb_table" "voice_calls" {
  name         = "${var.name_prefix}-voice-calls"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "tripId"
  range_key    = "alertKey"

  attribute {
    name = "tripId"
    type = "S"
  }

  attribute {
    name = "alertKey"
    type = "S"
  }

  attribute {
    name = "providerCallId"
    type = "S"
  }

  global_secondary_index {
    name            = "by-provider-call-id"
    hash_key        = "providerCallId"
    projection_type = "ALL"
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }

  server_side_encryption {
    enabled = true
  }
}

# Events and alerts that failed every retry wait here for 14 days.
resource "aws_sqs_queue" "dead_letters" {
  name                      = "${var.name_prefix}-engine-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

data "aws_iam_policy_document" "dead_letters" {
  statement {
    sid       = "EngineRuleDeliveryFailures"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.dead_letters.arn]

    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }

    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_cloudwatch_event_rule.ingest_events.arn]
    }
  }
}

resource "aws_sqs_queue_policy" "dead_letters" {
  queue_url = aws_sqs_queue.dead_letters.id
  policy    = data.aws_iam_policy_document.dead_letters.json
}

# ------------------------------------------------------------------ risk engine

data "aws_iam_policy_document" "risk_engine" {
  statement {
    sid = "ReadTrainRuns"
    actions = [
      "dynamodb:BatchGetItem",
      "dynamodb:GetItem",
      "dynamodb:Query",
    ]
    resources = [var.train_runs_table_arn, "${var.train_runs_table_arn}/index/*"]
  }

  statement {
    sid       = "ReadTrips"
    actions   = ["dynamodb:GetItem", "dynamodb:BatchGetItem"]
    resources = [var.trips_table_arn]
  }

  # The contract, enforced by IAM: the engine may write only these attributes of a trip.
  statement {
    sid       = "WriteVerdictFieldsOnly"
    actions   = ["dynamodb:UpdateItem"]
    resources = [var.trips_table_arn]

    condition {
      test     = "ForAllValues:StringEquals"
      variable = "dynamodb:Attributes"
      values   = ["tripId", "verdict", "alertState", "pushCount"]
    }

    condition {
      test     = "StringEqualsIfExists"
      variable = "dynamodb:ReturnValues"
      values   = ["NONE", "UPDATED_OLD", "UPDATED_NEW"]
    }
  }

  statement {
    sid       = "PublishVerdictEvents"
    actions   = ["events:PutEvents"]
    resources = [var.event_bus_arn]
  }

  statement {
    sid       = "AlertPassengers"
    actions   = ["sns:Publish", "sns:Subscribe"]
    resources = [aws_sns_topic.user_alerts.arn]
  }

  statement {
    sid       = "VoiceCallsTable"
    actions   = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:Query",
    ]
    resources = [aws_dynamodb_table.voice_calls.arn, "${aws_dynamodb_table.voice_calls.arn}/index/*"]
  }

  statement {
    sid       = "PlaceVoiceCalls"
    actions   = ["sms-voice:SendVoiceMessage"]
    resources = ["*"]
  }

  statement {
    sid       = "ReadTwilioAuthToken"
    actions   = ["ssm:GetParameter"]
    resources = [local.twilio_parameter_arn]
  }

  statement {
    sid       = "DecryptTwilioAuthToken"
    actions   = ["kms:Decrypt"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${data.aws_region.current.region}.amazonaws.com"]
    }
  }

  statement {
    sid       = "DeadLetters"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.dead_letters.arn]
  }
}

module "risk_engine" {
  source = "../lambda-function"

  function_name            = "${var.name_prefix}-risk-engine"
  description              = "Re-evaluates affected trips on every TrainRunUpdated and TripTick."
  source_dir               = "${var.dist_dir}/risk-engine"
  memory_size              = 512
  timeout                  = 30
  environment              = local.common_environment
  policy_json              = data.aws_iam_policy_document.risk_engine.json
  permissions_boundary_arn = var.permissions_boundary_arn
  log_retention_days       = var.log_retention_days
  alarm_actions            = local.alarm_actions

  # Function errors: retry twice, then park the event in the dead-letter queue.
  async = {
    maximum_retry_attempts       = 2
    maximum_event_age_in_seconds = 600
    on_failure_arn               = aws_sqs_queue.dead_letters.arn
  }

  errors_alarm = {
    threshold   = 3
    description = "The risk engine is failing. Verdicts are not being updated."
  }
}

resource "aws_cloudwatch_event_rule" "ingest_events" {
  name           = "${var.name_prefix}-ingest-events"
  description    = "Train data and ticks from ingest, for the risk engine."
  event_bus_name = var.event_bus_name

  event_pattern = jsonencode({
    source        = ["fogmode.ingest"]
    "detail-type" = ["TrainRunUpdated", "TripTick"]
  })
}

resource "aws_cloudwatch_event_target" "risk_engine" {
  rule           = aws_cloudwatch_event_rule.ingest_events.name
  event_bus_name = var.event_bus_name
  arn            = module.risk_engine.arn

  retry_policy {
    maximum_retry_attempts       = 4
    maximum_event_age_in_seconds = 600
  }

  # Delivery errors (throttling, permissions) land in the same queue.
  dead_letter_config {
    arn = aws_sqs_queue.dead_letters.arn
  }
}

resource "aws_lambda_permission" "events" {
  statement_id  = "AllowIngestEvents"
  action        = "lambda:InvokeFunction"
  function_name = module.risk_engine.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.ingest_events.arn
}

# ------------------------------------------------------------------ Telegram

data "aws_iam_policy_document" "telegram_notifier" {
  statement {
    sid       = "ReadBotToken"
    actions   = ["ssm:GetParameter"]
    resources = [local.telegram_parameter_arn]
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

  statement {
    sid       = "VoiceCallsTable"
    actions   = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:Query",
    ]
    resources = [aws_dynamodb_table.voice_calls.arn, "${aws_dynamodb_table.voice_calls.arn}/index/*"]
  }

  statement {
    sid       = "PlaceVoiceCalls"
    actions   = ["sms-voice:SendVoiceMessage"]
    resources = ["*"]
  }

  statement {
    sid       = "ReadTwilioAuthToken"
    actions   = ["ssm:GetParameter"]
    resources = [local.twilio_parameter_arn]
  }

  statement {
    sid       = "DecryptTwilioAuthToken"
    actions   = ["kms:Decrypt"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${data.aws_region.current.region}.amazonaws.com"]
    }
  }

  statement {
    sid       = "DeadLetters"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.dead_letters.arn]
  }
}

module "telegram_notifier" {
  source = "../lambda-function"

  function_name            = "${var.name_prefix}-telegram-notifier"
  description              = "Sends user alerts that carry a telegramChatId to Telegram."
  source_dir               = "${var.dist_dir}/telegram-notifier"
  timeout                  = 30
  environment              = local.common_environment
  policy_json              = data.aws_iam_policy_document.telegram_notifier.json
  permissions_boundary_arn = var.permissions_boundary_arn
  log_retention_days       = var.log_retention_days
  alarm_actions            = local.alarm_actions

  # SNS invokes asynchronously: Telegram outages are retried, then parked.
  async = {
    maximum_retry_attempts       = 2
    maximum_event_age_in_seconds = 900
    on_failure_arn               = aws_sqs_queue.dead_letters.arn
  }

  errors_alarm = {
    threshold   = 1
    description = "Telegram alerts are failing. Check the bot token parameter and Telegram's status."
  }
}

resource "aws_sns_topic_subscription" "telegram" {
  topic_arn     = aws_sns_topic.user_alerts.arn
  protocol      = "lambda"
  endpoint      = module.telegram_notifier.arn
  filter_policy = jsonencode({ channel = ["telegram"] })

  depends_on = [aws_lambda_permission.sns]
}

resource "aws_lambda_permission" "sns" {
  statement_id  = "AllowUserAlertsTopic"
  action        = "lambda:InvokeFunction"
  function_name = module.telegram_notifier.function_name
  principal     = "sns.amazonaws.com"
  source_arn    = aws_sns_topic.user_alerts.arn
}

# ------------------------------------------------------------------ alarms (to the team, never passengers)

resource "aws_cloudwatch_metric_alarm" "dead_letters" {
  alarm_name          = "${var.name_prefix}-engine-dlq"
  alarm_description   = "Events or alerts failed every retry and are waiting in the dead-letter queue."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.dead_letters.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

# Custom metric from the risk engine: a verdict was saved but an alert could not be sent.
resource "aws_cloudwatch_metric_alarm" "alert_delivery" {
  alarm_name          = "${var.name_prefix}-alert-delivery-failures"
  alarm_description   = "Passenger alerts could not be published. Check the risk engine logs."
  namespace           = "FogMode"
  metric_name         = "AlertDeliveryFailed"
  dimensions          = { service = "fogmode-engine" }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}
