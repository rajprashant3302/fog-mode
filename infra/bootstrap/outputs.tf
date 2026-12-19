output "state_bucket" {
  description = "GitHub variable TF_STATE_BUCKET."
  value       = aws_s3_bucket.state.bucket
}

output "plan_role_arn" {
  description = "GitHub variable AWS_PLAN_ROLE_ARN (repository level)."
  value       = aws_iam_role.plan.arn
}

output "deploy_role_arns" {
  description = "GitHub variable AWS_DEPLOY_ROLE_ARN, one per GitHub environment."
  value       = { for env, role in aws_iam_role.deploy : env => role.arn }
}

output "github_settings" {
  description = "Everything to paste into GitHub, in one place."
  value = {
    repository_variables = {
      AWS_REGION        = var.aws_region
      TF_STATE_BUCKET   = aws_s3_bucket.state.bucket
      AWS_PLAN_ROLE_ARN = aws_iam_role.plan.arn
    }
    environment_variables = {
      for env, role in aws_iam_role.deploy : env => { AWS_DEPLOY_ROLE_ARN = role.arn }
    }
  }
}
