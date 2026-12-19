output "environment" {
  value = var.environment
}

output "web_url" {
  description = "The site passengers open."
  value       = module.web.url
}

output "web_bucket_name" {
  value = module.web.bucket_name
}

output "web_server_function_name" {
  value = module.web.server_function_name
}

output "trips_api_url" {
  description = "VITE_API_BASE_URL for the web build."
  value       = module.ingest.trips_api_url
}

output "replayer_function_name" {
  value = module.ingest.replayer_function_name
}

output "event_bus_name" {
  value = module.foundation.event_bus_name
}

output "recordings_bucket_name" {
  value = module.foundation.recordings_bucket_name
}

output "dead_letter_queue_url" {
  value = module.engine.dead_letter_queue_url
}

output "secret_parameters" {
  description = "SSM SecureString parameters the deploy fills from GitHub secrets."
  value = {
    railradar_api_key  = module.ingest.railradar_parameter_name
    telegram_bot_token = module.engine.telegram_parameter_name
  }
}

output "log_groups" {
  description = "For aws logs tail <name> --follow."
  value = [
    for name in concat(module.ingest.function_names, module.engine.function_names, [module.web.server_function_name]) :
    "/aws/lambda/${name}"
  ]
}
