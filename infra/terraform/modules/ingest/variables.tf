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
  description = "services/ingest/dist, holding one bundled folder per handler."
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

variable "schedules_enabled" {
  description = "Run the poller and ticker every minute. Spends RailRadar quota."
  type        = bool
}

variable "poller_reserved_concurrency" {
  description = "1 stops two polling rounds overlapping. Needs an account concurrency limit above 10."
  type        = number
  default     = null
}

variable "cors_allow_origins" {
  type = list(string)
}

variable "api_throttle_rate_limit" {
  description = "Steady requests per second across the API."
  type        = number
}

variable "api_throttle_burst_limit" {
  type = number
}

variable "create_trip_rate_limit" {
  description = "Steady POST /trips per second."
  type        = number
}

variable "create_trip_burst_limit" {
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

variable "recordings_bucket_name" {
  type = string
}

variable "recordings_bucket_arn" {
  type = string
}

variable "ops_alerts_topic_arn" {
  type = string
}

variable "jwt_secret" {
  description = "HS256 signing secret for user session JWTs."
  type        = string
  sensitive   = true
  default     = "fogmode-dev-jwt-secret-change-me"
}
