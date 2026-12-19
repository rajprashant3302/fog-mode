output "event_bus_name" {
  value = aws_cloudwatch_event_bus.this.name
}

output "event_bus_arn" {
  value = aws_cloudwatch_event_bus.this.arn
}

output "trips_table_name" {
  value = aws_dynamodb_table.trips.name
}

output "trips_table_arn" {
  value = aws_dynamodb_table.trips.arn
}

output "train_runs_table_name" {
  value = aws_dynamodb_table.train_runs.name
}

output "train_runs_table_arn" {
  value = aws_dynamodb_table.train_runs.arn
}

output "recordings_bucket_name" {
  value = aws_s3_bucket.recordings.bucket
}

output "recordings_bucket_arn" {
  value = aws_s3_bucket.recordings.arn
}

output "ops_alerts_topic_arn" {
  value = aws_sns_topic.ops_alerts.arn
}
