# The trips API: an HTTP API in front of the trips-api Lambda. Rate-limited, because every new
# trip spends RailRadar quota.

resource "aws_apigatewayv2_api" "trips" {
  name          = "${var.name_prefix}-trips-api"
  protocol_type = "HTTP"
  description   = "Fog Mode trips API. Spec: contracts/api/trips.openapi.yaml."

  cors_configuration {
    allow_origins = var.cors_allow_origins
    allow_methods = ["GET", "POST", "DELETE", "OPTIONS"]
    # authorization carries a trip's owner key on the routes that change it.
    allow_headers = ["authorization", "content-type"]
    max_age       = 600
  }
}

resource "aws_apigatewayv2_integration" "trips" {
  api_id                 = aws_apigatewayv2_api.trips.id
  integration_type       = "AWS_PROXY"
  integration_uri        = module.trips_api.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 30000
}

resource "aws_apigatewayv2_route" "trips" {
  for_each = toset([
    "POST /auth/signup",
    "POST /auth/login",
    "GET /auth/me",
    "POST /trips",
    "GET /trips/{tripId}",
    "DELETE /trips/{tripId}",
    "POST /trips/{tripId}/location",
    "GET /stations",
    # Only Telegram calls it, with the secret header set at setWebhook.
    "POST /telegram/webhook",
  ])

  api_id    = aws_apigatewayv2_api.trips.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.trips.id}"
}

resource "aws_cloudwatch_log_group" "api_access" {
  name              = "/aws/apigateway/${var.name_prefix}-trips-api"
  retention_in_days = var.log_retention_days
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.trips.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit    = var.api_throttle_rate_limit
    throttling_burst_limit   = var.api_throttle_burst_limit
    detailed_metrics_enabled = true
  }

  # Each new trip costs about ten RailRadar calls, so creation gets a much lower limit.
  route_settings {
    route_key                = aws_apigatewayv2_route.trips["POST /trips"].route_key
    throttling_rate_limit    = var.create_trip_rate_limit
    throttling_burst_limit   = var.create_trip_burst_limit
    detailed_metrics_enabled = true
  }

  # No IP addresses or bodies: request id, route, status and timing are enough to debug.
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api_access.arn
    format = jsonencode({
      requestId         = "$context.requestId"
      routeKey          = "$context.routeKey"
      status            = "$context.status"
      responseLatency   = "$context.responseLatency"
      integrationStatus = "$context.integrationStatus"
      integrationError  = "$context.integrationErrorMessage"
      requestTime       = "$context.requestTime"
    })
  }
}

resource "aws_lambda_permission" "api" {
  statement_id  = "AllowTripsApi"
  action        = "lambda:InvokeFunction"
  function_name = module.trips_api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.trips.execution_arn}/*/*"
}

resource "aws_cloudwatch_metric_alarm" "api_5xx" {
  alarm_name          = "${var.name_prefix}-trips-api-5xx"
  alarm_description   = "The trips API is returning server errors."
  namespace           = "AWS/ApiGateway"
  metric_name         = "5xx"
  dimensions          = { ApiId = aws_apigatewayv2_api.trips.id, Stage = "$default" }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}
