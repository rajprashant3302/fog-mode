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

variable "github_subject_prefix" {
  description = <<-EOT
    How GitHub names the repository in its OIDC tokens' sub claim. Empty means the classic
    repo:<owner>/<name>. A repository with immutable subject claims uses owner and repository IDs
    instead; read its prefix with:
      gh api repos/<owner>/<name>/actions/oidc/customization/sub --jq .sub_claim_prefix
  EOT
  type        = string
  default     = ""

  validation {
    condition     = var.github_subject_prefix == "" || startswith(var.github_subject_prefix, "repo:")
    error_message = "The prefix starts with repo:, as the GitHub API returns it."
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
