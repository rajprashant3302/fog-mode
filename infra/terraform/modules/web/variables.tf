variable "name_prefix" {
  type = string
}

variable "permissions_boundary_arn" {
  type = string
}

variable "log_retention_days" {
  type = number
}

variable "alarm_topic_arn" {
  description = "SNS topic for the team's alarms."
  type        = string
}

variable "throttle_rate_limit" {
  description = "Steady requests per second the site accepts. One page load is about five requests."
  type        = number
  default     = 50
}

variable "throttle_burst_limit" {
  type    = number
  default = 100
}
