# The most any role the pipeline creates (Lambda and Scheduler roles) may ever do, per environment.
# The deploy role can only create roles that carry this boundary, so a change to an application
# policy can never grant more than this, even by mistake.

locals {
  arn_prefix = {
    for env in var.environments : env => {
      name      = "${var.project}-${env}"
      lambda    = "arn:${local.partition}:lambda:${var.aws_region}:${local.account_id}:function:${var.project}-${env}-*"
      table     = "arn:${local.partition}:dynamodb:${var.aws_region}:${local.account_id}:table/${var.project}-${env}-*"
      bus       = "arn:${local.partition}:events:${var.aws_region}:${local.account_id}:event-bus/${var.project}-${env}"
      rule      = "arn:${local.partition}:events:${var.aws_region}:${local.account_id}:rule/${var.project}-${env}/*"
      bucket    = "arn:${local.partition}:s3:::${var.project}-${env}-*"
      topic     = "arn:${local.partition}:sns:${var.aws_region}:${local.account_id}:${var.project}-${env}-*"
      queue     = "arn:${local.partition}:sqs:${var.aws_region}:${local.account_id}:${var.project}-${env}-*"
      parameter = "arn:${local.partition}:ssm:${var.aws_region}:${local.account_id}:parameter/${var.project}/${env}/*"
      log_group = "arn:${local.partition}:logs:${var.aws_region}:${local.account_id}:log-group:/aws/lambda/${var.project}-${env}-*"
    }
  }
}

data "aws_iam_policy_document" "workload_boundary" {
  for_each = var.environments

  statement {
    sid       = "WriteOwnLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${local.arn_prefix[each.key].log_group}:*"]
  }

  statement {
    sid = "Tracing"
    actions = [
      "xray:PutTraceSegments",
      "xray:PutTelemetryRecords",
      "xray:GetSamplingRules",
      "xray:GetSamplingTargets",
    ]
    resources = ["*"]
  }

  statement {
    sid = "OwnTables"
    actions = [
      "dynamodb:BatchGetItem",
      "dynamodb:BatchWriteItem",
      "dynamodb:ConditionCheckItem",
      "dynamodb:DeleteItem",
      "dynamodb:DescribeTable",
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:Query",
      "dynamodb:Scan",
      "dynamodb:UpdateItem",
    ]
    resources = [local.arn_prefix[each.key].table, "${local.arn_prefix[each.key].table}/index/*"]
  }

  statement {
    sid       = "OwnEventBus"
    actions   = ["events:PutEvents"]
    resources = [local.arn_prefix[each.key].bus]
  }

  statement {
    sid       = "OwnBuckets"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:ListBucket"]
    resources = [local.arn_prefix[each.key].bucket, "${local.arn_prefix[each.key].bucket}/*"]
  }

  statement {
    sid       = "OwnTopics"
    actions   = ["sns:Publish", "sns:Subscribe"]
    resources = [local.arn_prefix[each.key].topic]
  }

  statement {
    sid       = "OwnQueues"
    actions   = ["sqs:SendMessage"]
    resources = [local.arn_prefix[each.key].queue]
  }

  statement {
    sid       = "OwnParameters"
    actions   = ["ssm:GetParameter", "ssm:GetParameters"]
    resources = [local.arn_prefix[each.key].parameter]
  }

  statement {
    sid       = "DecryptParametersThroughSsm"
    actions   = ["kms:Decrypt"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.aws_region}.amazonaws.com"]
    }
  }

  statement {
    sid       = "InvokeOwnFunctions"
    actions   = ["lambda:InvokeFunction"]
    resources = [local.arn_prefix[each.key].lambda, "${local.arn_prefix[each.key].lambda}:*"]
  }
}

resource "aws_iam_policy" "workload_boundary" {
  for_each = var.environments

  name        = "${var.project}-${each.key}-workload-boundary"
  description = "Permissions boundary for every role the ${each.key} deploy creates."
  policy      = data.aws_iam_policy_document.workload_boundary[each.key].json
}
