# EventBridge Scheduler wakes the poller and ticker every minute. Both start DISABLED; turn them on
# with schedules_enabled in envs/<env>.tfvars once the RailRadar key is in place.

resource "aws_scheduler_schedule_group" "this" {
  name = var.name_prefix
}

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name                 = "${var.name_prefix}-scheduler"
  assume_role_policy   = data.aws_iam_policy_document.scheduler_assume.json
  permissions_boundary = var.permissions_boundary_arn
}

data "aws_iam_policy_document" "scheduler" {
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = [module.poller.arn, module.ticker.arn]
  }
}

resource "aws_iam_role_policy" "scheduler" {
  name   = "invoke-poller-and-ticker"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler.json
}

resource "aws_scheduler_schedule" "every_minute" {
  for_each = {
    poller = { arn = module.poller.arn, description = "Wakes the poller. It fetches only runs whose nextPollAt has passed." }
    ticker = { arn = module.ticker.arn, description = "Wakes the ticker, which re-evaluates trips with an open risk." }
  }

  name        = each.key
  group_name  = aws_scheduler_schedule_group.this.name
  description = each.value.description
  state       = var.schedules_enabled ? "ENABLED" : "DISABLED"

  schedule_expression = "rate(1 minute)"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = each.value.arn
    role_arn = aws_iam_role.scheduler.arn
    # A plain string, not jsonencode: jsonencode writes < and > as \u003c and \u003e, and the
    # scheduler then no longer sees the placeholder it fills in with the time.
    input = "{\"scheduledTime\":\"<aws.scheduler.scheduled-time>\"}"

    retry_policy {
      maximum_retry_attempts       = 0
      maximum_event_age_in_seconds = 60
    }
  }

  depends_on = [aws_iam_role_policy.scheduler]
}

# Custom metric from the poller (Powertools): RailRadar calls failing, whatever the reason.
resource "aws_cloudwatch_metric_alarm" "railradar_failures" {
  alarm_name          = "${var.name_prefix}-railradar-failures"
  alarm_description   = "RailRadar calls are failing. Check the key, quota and RailRadar status."
  namespace           = "FogMode"
  metric_name         = "RailRadarFailures"
  dimensions          = { service = "fogmode-ingest", stage = var.environment }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 10
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}
