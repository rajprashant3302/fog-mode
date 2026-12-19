variable "aws_region" {
  description = "Region for the state bucket and every environment."
  type        = string
  default     = "ap-south-1"
}

variable "project" {
  description = "Prefix for every resource name."
  type        = string
  default     = "fogmode"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,20}$", var.project))
    error_message = "Use 2-21 lowercase letters, digits or hyphens."
  }
}

variable "github_repository" {
  description = "GitHub repository allowed to deploy, as owner/name."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "Use the form owner/name."
  }
}

variable "environments" {
  description = "Environments that get a deploy role. Each must match a GitHub environment name."
  type        = set(string)
  default     = ["dev", "prod"]
}

variable "create_github_oidc_provider" {
  description = "Set false if this AWS account already has the token.actions.githubusercontent.com provider."
  type        = bool
  default     = true
}
