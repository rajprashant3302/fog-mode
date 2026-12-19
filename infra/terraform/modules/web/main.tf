# The web app, with no CDN: a private S3 bucket read by a small Lambda (site-server/) behind its own
# HTTP API, which gives an HTTPS URL. The Lambda adds the security headers and serves index.html for
# client-side routes. GitHub Actions uploads web/dist after every deploy. Owner: Mrinal.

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

# Its contents are rebuilt on every deploy, so it can always be emptied on destroy.
resource "aws_s3_bucket" "site" {
  bucket        = "${var.name_prefix}-web-${data.aws_caller_identity.current.account_id}-${data.aws_region.current.region}"
  force_destroy = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket                  = aws_s3_bucket.site.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

data "aws_iam_policy_document" "site" {
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.site.arn, "${aws_s3_bucket.site.arn}/*"]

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

resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = data.aws_iam_policy_document.site.json

  depends_on = [aws_s3_bucket_public_access_block.site]
}

# ------------------------------------------------------------------ site server

locals {
  alarm_actions = [var.alarm_topic_arn]
}

# ListBucket lets a missing file come back as 404 rather than 403.
data "aws_iam_policy_document" "server" {
  statement {
    sid       = "ReadSite"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.site.arn}/*"]
  }

  statement {
    sid       = "ListSite"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.site.arn]
  }
}

module "server" {
  source = "../lambda-function"

  function_name            = "${var.name_prefix}-web"
  description              = "Serves the web app from S3 with security headers and client-side routes."
  source_dir               = "${path.module}/site-server"
  timeout                  = 10
  environment              = { SITE_BUCKET = aws_s3_bucket.site.bucket }
  policy_json              = data.aws_iam_policy_document.server.json
  permissions_boundary_arn = var.permissions_boundary_arn
  log_retention_days       = var.log_retention_days
  alarm_actions            = local.alarm_actions

  errors_alarm = {
    threshold   = 5
    description = "The web app server is failing. Passengers cannot open the site."
  }
}

# ------------------------------------------------------------------ HTTPS endpoint

resource "aws_apigatewayv2_api" "site" {
  name          = "${var.name_prefix}-web"
  protocol_type = "HTTP"
  description   = "Fog Mode web app."
}

resource "aws_apigatewayv2_integration" "site" {
  api_id                 = aws_apigatewayv2_api.site.id
  integration_type       = "AWS_PROXY"
  integration_uri        = module.server.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 10000
}

# Every method and path goes to the server, which answers GET and HEAD.
resource "aws_apigatewayv2_route" "site" {
  api_id    = aws_apigatewayv2_api.site.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.site.id}"
}

resource "aws_cloudwatch_log_group" "access" {
  name              = "/aws/apigateway/${var.name_prefix}-web"
  retention_in_days = var.log_retention_days
}

resource "aws_apigatewayv2_stage" "site" {
  api_id      = aws_apigatewayv2_api.site.id
  name        = "$default"
  auto_deploy = true

  # A cap on what a flood of requests can cost.
  default_route_settings {
    throttling_rate_limit  = var.throttle_rate_limit
    throttling_burst_limit = var.throttle_burst_limit
  }

  # No IP addresses: request id, path, status and timing are enough to debug.
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.access.arn
    format = jsonencode({
      requestId         = "$context.requestId"
      method            = "$context.httpMethod"
      path              = "$context.path"
      status            = "$context.status"
      responseLatency   = "$context.responseLatency"
      integrationStatus = "$context.integrationStatus"
      integrationError  = "$context.integrationErrorMessage"
      requestTime       = "$context.requestTime"
    })
  }
}

resource "aws_lambda_permission" "site" {
  statement_id  = "AllowWebApi"
  action        = "lambda:InvokeFunction"
  function_name = module.server.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.site.execution_arn}/*/*"
}

resource "aws_cloudwatch_metric_alarm" "site_5xx" {
  alarm_name          = "${var.name_prefix}-web-5xx"
  alarm_description   = "The web app is returning server errors."
  namespace           = "AWS/ApiGateway"
  metric_name         = "5xx"
  dimensions          = { ApiId = aws_apigatewayv2_api.site.id, Stage = "$default" }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}
