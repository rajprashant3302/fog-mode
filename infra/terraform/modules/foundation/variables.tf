variable "name_prefix" {
  description = "<project>-<environment>, such as fogmode-dev."
  type        = string
}

variable "data_protection" {
  description = "Deletion protection and backups on tables; keeps the recordings bucket on destroy."
  type        = bool
}

variable "recordings_retention_days" {
  type    = number
  default = 90
}

variable "ops_alert_email" {
  description = "Receives alarms and budget alerts. Empty for none."
  type        = string
  default     = ""
  sensitive   = true
}

variable "monthly_budget_usd" {
  description = "Account-wide monthly budget. 0 for none."
  type        = number
  default     = 0
}
