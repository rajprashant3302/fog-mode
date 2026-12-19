variable "function_name" {
  description = "Full name, such as fogmode-dev-poller. Also used for the role and log group."
  type        = string
}

variable "description" {
  type    = string
  default = ""
}

variable "source_dir" {
  description = "Folder holding the bundled index.js (services/<service>/dist/<handler>)."
  type        = string
}

variable "runtime" {
  type    = string
  default = "nodejs22.x"
}

variable "memory_size" {
  type    = number
  default = 256
}

variable "timeout" {
  description = "Seconds."
  type        = number
  default     = 30
}

variable "reserved_concurrency" {
  description = "null leaves the function on the account's shared pool."
  type        = number
  default     = null
}

variable "environment" {
  description = "Environment variables, added to NODE_OPTIONS and POWERTOOLS_METRICS_NAMESPACE."
  type        = map(string)
  default     = {}
}

variable "policy_json" {
  description = "What the code may do, as an IAM policy document."
  type        = string
}

variable "permissions_boundary_arn" {
  type = string
}

variable "log_retention_days" {
  type = number
}

variable "async" {
  description = "Settings for asynchronous invocations (schedules, EventBridge, SNS). null keeps Lambda's defaults."
  type = object({
    maximum_retry_attempts       = number
    maximum_event_age_in_seconds = number
    on_failure_arn               = optional(string)
  })
  default = null
}

variable "errors_alarm" {
  description = "Alarm when the function errors this many times in 5 minutes. null for none."
  type = object({
    threshold   = number
    description = string
  })
  default = null
}

variable "alarm_actions" {
  type    = list(string)
  default = []
}
