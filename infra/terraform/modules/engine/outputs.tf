output "user_alerts_topic_arn" {
  value = aws_sns_topic.user_alerts.arn
}

output "dead_letter_queue_url" {
  value = aws_sqs_queue.dead_letters.url
}

output "telegram_parameter_name" {
  value = local.telegram_parameter_name
}

output "function_names" {
  value = [module.risk_engine.function_name, module.telegram_notifier.function_name]
}
