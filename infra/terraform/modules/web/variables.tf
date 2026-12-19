variable "name_prefix" {
  type = string
}

variable "price_class" {
  description = "PriceClass_200 includes edge locations in India."
  type        = string
  default     = "PriceClass_200"
}
