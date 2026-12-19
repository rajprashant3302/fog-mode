output "trips_api_url" {
  description = "Base URL for the web app's VITE_API_BASE_URL."
  value       = aws_apigatewayv2_stage.default.invoke_url
}

output "replayer_function_name" {
  value = module.replayer.function_name
}

output "railradar_parameter_name" {
  value = local.railradar_parameter_name
}

output "function_names" {
  value = [
    module.poller.function_name,
    module.ticker.function_name,
    module.replayer.function_name,
    module.trips_api.function_name,
  ]
}
