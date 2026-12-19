terraform {
  required_version = ">= 1.10.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # The state starts on disk: this stack creates the bucket it is stored in. scripts/infra.ps1
  # -Action bootstrap moves it into that bucket after the first apply.
  backend "s3" {}
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project    = var.project
      Stack      = "bootstrap"
      ManagedBy  = "terraform"
      Repository = var.github_repository
    }
  }
}
