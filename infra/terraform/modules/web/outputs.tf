output "bucket_name" {
  value = aws_s3_bucket.site.bucket
}

output "url" {
  description = "The site's HTTPS address, with no trailing slash."
  value       = aws_apigatewayv2_api.site.api_endpoint
}

output "server_function_name" {
  value = module.server.function_name
}
