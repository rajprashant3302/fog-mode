variable "project" {
  type = string
}

variable "environment" {
  type = string
}

variable "name_prefix" {
  type = string
}

variable "dist_dir" {
  description = "services/engine/dist, holding one bundled folder per handler."
  type        = string
}

variable "permissions_boundary_arn" {
  type = string
}

variable "log_level" {
  type = string
}

variable "log_retention_days" {
  type = number
}

variable "event_bus_name" {
  type = string
}

variable "event_bus_arn" {
  type = string
}

variable "trips_table_name" {
  type = string
}

variable "trips_table_arn" {
  type = string
}

variable "train_runs_table_name" {
  type = string
}

variable "train_runs_table_arn" {
  type = string
}

variable "ops_alerts_topic_arn" {
  type = string
}

variable "voice_provider" {
  type    = string
  default = ""
}

variable "voice_allowed_numbers" {
  type    = string
  default = ""
}

variable "voice_origination_identity" {
  type    = string
  default = ""
}

variable "voice_configuration_set_name" {
  type    = string
  default = ""
}

variable "twilio_account_sid" {
  type    = string
  default = ""
}

variable "twilio_from_number" {
  type    = string
  default = ""
}

variable "twilio_twiml_url" {
  type    = string
  default = ""
}

variable "data_protection" {
  description = "Deletion protection and point-in-time recovery on this module's table."
  type        = bool
  default     = false
}
