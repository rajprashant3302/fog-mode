variable "environment" {
  description = "dev or prod. Must match a GitHub environment and a bootstrap deploy role."
  type        = string

  validation {
    condition     = contains(["dev", "prod"], var.environment)
    error_message = "environment must be dev or prod."
  }
}

variable "aws_region" {
  type    = string
  default = "ap-south-1"
}

variable "project" {
  type    = string
  default = "fogmode"
}

variable "github_repository" {
  description = "Recorded as a tag on every resource."
  type        = string
  default     = "rajprashant3302/fog-mode"
}

# ------------------------------------------------------------------ behaviour

variable "schedules_enabled" {
  description = "Run the poller and ticker every minute. Spends RailRadar quota; needs the API key in SSM."
  type        = bool
  default     = false
}

variable "data_protection" {
  description = "Table deletion protection and point-in-time recovery; keep recordings on destroy."
  type        = bool
  default     = false
}

variable "log_level" {
  type    = string
  default = "INFO"

  validation {
    condition     = contains(["DEBUG", "INFO", "WARN", "ERROR"], var.log_level)
    error_message = "log_level must be DEBUG, INFO, WARN or ERROR."
  }
}

variable "log_retention_days" {
  type    = number
  default = 14
}

variable "recordings_retention_days" {
  type    = number
  default = 90
}

# ------------------------------------------------------------------ API

variable "extra_cors_origins" {
  description = "Origins allowed besides the web app itself, such as http://localhost:5173 in dev."
  type        = list(string)
  default     = []
}

variable "api_throttle_rate_limit" {
  type    = number
  default = 20
}

variable "api_throttle_burst_limit" {
  type    = number
  default = 40
}

variable "create_trip_rate_limit" {
  type    = number
  default = 1
}

variable "create_trip_burst_limit" {
  type    = number
  default = 5
}

variable "poller_reserved_concurrency" {
  description = "Set to 1 to forbid overlapping polling rounds. Needs an account concurrency limit above 10."
  type        = number
  default     = null
}

# ------------------------------------------------------------------ team alerts

variable "ops_alert_email" {
  description = "Alarm and budget emails. Set through TF_VAR_ops_alert_email (GitHub secret OPS_ALERT_EMAIL)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "monthly_budget_usd" {
  description = "Account-wide monthly budget alert. Set in one environment only; 0 for none."
  type        = number
  default     = 0
}

# ------------------------------------------------------------------ phone-call alerts
# All set by deploy-environment.yml from GitHub variables and secrets. Calls stay off until
# voice_allowed_numbers lets a number through, so an empty setup never dials anyone.

variable "voice_provider" {
  description = "twilio, aws (End User Messaging), or empty to use Twilio when its account SID is set."
  type        = string
  default     = ""

  validation {
    condition     = contains(["", "twilio", "aws"], var.voice_provider)
    error_message = "voice_provider must be twilio, aws or empty."
  }
}

variable "voice_allowed_numbers" {
  description = "Comma-separated E.164 numbers that may be called; * allows every consenting passenger, in prod only."
  type        = string
  default     = ""
  sensitive   = true
}

variable "twilio_account_sid" {
  type    = string
  default = ""

  validation {
    condition     = can(regex("^(AC[0-9a-f]{32})?$", var.twilio_account_sid))
    error_message = "twilio_account_sid must look like AC followed by 32 hex characters, or be empty."
  }
}

variable "twilio_from_number" {
  description = "The Twilio number calls come from, in E.164 form such as +14155550100."
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^(\\+[1-9][0-9]{6,14})?$", var.twilio_from_number))
    error_message = "twilio_from_number must be in E.164 form, such as +14155550100, or empty."
  }
}

# Twilio trial accounts refuse a call script sent inline (HTTP 400, "trial accounts have limited
# parameter access"). With a TwiML Bin URL, Twilio fetches the script from the bin instead.
variable "twilio_twiml_url" {
  description = "TwiML Bin URL that reads {{text}}, {{voice}} and {{lang}}. Needed on a Twilio trial account."
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^(https://\\S+)?$", var.twilio_twiml_url))
    error_message = "twilio_twiml_url must be an https URL, or empty."
  }
}
