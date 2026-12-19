# Shared foundation: the event bus between ingest and engine, the two tables, the recordings
# bucket, the team's ops alerts topic and the cost budget. Owner: Mrinal.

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
data "aws_region" "current" {}

# ------------------------------------------------------------------ events

resource "aws_cloudwatch_event_bus" "this" {
  name = var.name_prefix
}

# ------------------------------------------------------------------ tables

# One item per trip. Ingest creates it; the engine writes only verdict, alertState and pushCount.
# Shape: contracts/data/trip.schema.json.
resource "aws_dynamodb_table" "trips" {
  name                        = "${var.name_prefix}-trips"
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "tripId"
  deletion_protection_enabled = var.data_protection

  attribute {
    name = "tripId"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = var.data_protection
  }

  server_side_encryption {
    enabled = true
  }
}

# Train runs and who watches them, keyed by run (<trainNumber>#<startDate>):
#   pk=RUN#<runId>  sk=STATE           latest data, failures, nextPollAt, pollStatus
#   pk=RUN#<runId>  sk=WATCH#<tripId>  one per trip watching the run
# due-polls is sparse: only runs with pollStatus=ACTIVE are in it.
resource "aws_dynamodb_table" "train_runs" {
  name                        = "${var.name_prefix}-train-runs"
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "pk"
  range_key                   = "sk"
  deletion_protection_enabled = var.data_protection

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  attribute {
    name = "pollStatus"
    type = "S"
  }

  attribute {
    name = "nextPollAt"
    type = "S"
  }

  global_secondary_index {
    name            = "due-polls"
    projection_type = "KEYS_ONLY"

    key_schema {
      attribute_name = "pollStatus"
      key_type       = "HASH"
    }

    key_schema {
      attribute_name = "nextPollAt"
      key_type       = "RANGE"
    }
  }

  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = var.data_protection
  }

  server_side_encryption {
    enabled = true
  }
}

# ------------------------------------------------------------------ recordings

# Every RailRadar response or error as fetched (raw/...), and cached route shapes (routes/...).
resource "aws_s3_bucket" "recordings" {
  bucket        = "${var.name_prefix}-recordings-${data.aws_caller_identity.current.account_id}-${data.aws_region.current.region}"
  force_destroy = !var.data_protection
}

resource "aws_s3_bucket_server_side_encryption_configuration" "recordings" {
  bucket = aws_s3_bucket.recordings.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "recordings" {
  bucket                  = aws_s3_bucket.recordings.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "recordings" {
  bucket = aws_s3_bucket.recordings.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "recordings" {
  bucket = aws_s3_bucket.recordings.id

  rule {
    id     = "expire-raw-responses"
    status = "Enabled"

    filter {
      prefix = "raw/"
    }

    expiration {
      days = var.recordings_retention_days
    }
  }

  rule {
    id     = "abort-incomplete-uploads"
    status = "Enabled"

    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

data "aws_iam_policy_document" "recordings" {
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.recordings.arn, "${aws_s3_bucket.recordings.arn}/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "recordings" {
  bucket = aws_s3_bucket.recordings.id
  policy = data.aws_iam_policy_document.recordings.json

  depends_on = [aws_s3_bucket_public_access_block.recordings]
}

# ------------------------------------------------------------------ team alerts (never passengers)

resource "aws_sns_topic" "ops_alerts" {
  name = "${var.name_prefix}-ops-alerts"
}

resource "aws_sns_topic_subscription" "ops_alerts_email" {
  count = local.has_ops_email ? 1 : 0

  topic_arn = aws_sns_topic.ops_alerts.arn
  protocol  = "email"
  endpoint  = var.ops_alert_email
}

locals {
  has_ops_email = nonsensitive(var.ops_alert_email != "")
}

# Account-wide spend, so set it in one environment only.
resource "aws_budgets_budget" "monthly" {
  count = var.monthly_budget_usd > 0 && local.has_ops_email ? 1 : 0

  name         = "${var.name_prefix}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.ops_alert_email]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.ops_alert_email]
  }
}
