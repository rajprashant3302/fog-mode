locals {
  # What GitHub puts before ":environment:<env>" or ":pull_request" in a token's sub claim.
  github_subject = var.github_subject_prefix != "" ? var.github_subject_prefix : "repo:${var.github_repository}"
}

# GitHub Actions signs in with OIDC: no AWS access keys are stored in GitHub.
#   - <project>-github-plan        read-only, any branch or pull request (terraform plan); never
#                                  secrets, table items or traces
#   - <project>-github-deploy-<env> one per GitHub environment; only jobs that name that environment

locals {
  github_oidc_url = "token.actions.githubusercontent.com"
  oidc_provider_arn = (var.create_github_oidc_provider
    ? aws_iam_openid_connect_provider.github[0].arn
  : data.aws_iam_openid_connect_provider.github[0].arn)
}

resource "aws_iam_openid_connect_provider" "github" {
  count = var.create_github_oidc_provider ? 1 : 0

  url            = "https://${local.github_oidc_url}"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_openid_connect_provider" "github" {
  count = var.create_github_oidc_provider ? 0 : 1

  url = "https://${local.github_oidc_url}"
}

# ------------------------------------------------------------------ plan role (read-only)

data "aws_iam_policy_document" "plan_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_url}:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringLike"
      variable = "${local.github_oidc_url}:sub"
      values   = ["${local.github_subject}:*"]
    }
  }
}

resource "aws_iam_role" "plan" {
  name                 = "${var.project}-github-plan"
  description          = "terraform plan from GitHub Actions. Read-only."
  assume_role_policy   = data.aws_iam_policy_document.plan_trust.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "plan_read_only" {
  role       = aws_iam_role.plan.name
  policy_arn = "arn:${local.partition}:iam::aws:policy/ReadOnlyAccess"
}

# A plan takes the state lock, which is an object next to the state.
data "aws_iam_policy_document" "plan_state_lock" {
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.state.arn}/${var.project}/*.tflock"]
  }
}

resource "aws_iam_role_policy" "plan_state_lock" {
  name   = "terraform-state-lock"
  role   = aws_iam_role.plan.id
  policy = data.aws_iam_policy_document.plan_state_lock.json
}

# ReadOnlyAccess also reads secrets (SecureString decrypts under the AWS-managed key), passengers'
# table items and traces. No plan needs them, and any pull request can run a plan.
locals {
  all_parameters = "arn:${local.partition}:ssm:${var.aws_region}:${local.account_id}:parameter/${var.project}/*"
  all_tables     = "arn:${local.partition}:dynamodb:${var.aws_region}:${local.account_id}:table/${var.project}-*"
  data_read_actions = [
    "dynamodb:BatchGetItem",
    "dynamodb:GetItem",
    "dynamodb:GetRecords",
    "dynamodb:PartiQLSelect",
    "dynamodb:Query",
    "dynamodb:Scan",
  ]
  trace_read_actions = ["xray:BatchGetTraces", "xray:GetTraceGraph", "xray:GetTraceSummaries"]
}

data "aws_iam_policy_document" "plan_deny_data_reads" {
  statement {
    sid       = "NoSecrets"
    effect    = "Deny"
    actions   = ["ssm:GetParameter*"]
    resources = [local.all_parameters]
  }

  statement {
    sid       = "NoPassengerData"
    effect    = "Deny"
    actions   = local.data_read_actions
    resources = [local.all_tables]
  }

  statement {
    sid       = "NoTraces"
    effect    = "Deny"
    actions   = local.trace_read_actions
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "plan_deny_data_reads" {
  name   = "deny-data-reads"
  role   = aws_iam_role.plan.id
  policy = data.aws_iam_policy_document.plan_deny_data_reads.json
}

# ------------------------------------------------------------------ deploy roles (one per environment)

data "aws_iam_policy_document" "deploy_trust" {
  for_each = var.environments

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_url}:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Only a job that runs in this GitHub environment, so prod's approval rules always apply.
    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_url}:sub"
      values   = ["${local.github_subject}:environment:${each.key}"]
    }
  }
}

resource "aws_iam_role" "deploy" {
  for_each = var.environments

  name                 = "${var.project}-github-deploy-${each.key}"
  description          = "Deploys the ${each.key} environment from GitHub Actions."
  assume_role_policy   = data.aws_iam_policy_document.deploy_trust[each.key].json
  max_session_duration = 7200 # creating or deleting CloudFront can take 20 minutes
}

# Reads anywhere (Terraform refreshes need many Describe/List calls); writes only below.
resource "aws_iam_role_policy_attachment" "deploy_read_only" {
  for_each = var.environments

  role       = aws_iam_role.deploy[each.key].name
  policy_arn = "arn:${local.partition}:iam::aws:policy/ReadOnlyAccess"
}

data "aws_iam_policy_document" "deploy" {
  for_each = var.environments

  statement {
    sid       = "TerraformStateList"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.state.arn]
  }

  statement {
    sid       = "TerraformState"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.state.arn}/${var.project}/${each.key}/*"]
  }

  statement {
    sid       = "Functions"
    actions   = ["lambda:*"]
    resources = [local.arn_prefix[each.key].lambda, "${local.arn_prefix[each.key].lambda}:*"]
  }

  # Roles may only be created or given policies if they carry the workload boundary.
  statement {
    sid = "RolesWithBoundaryOnly"
    actions = [
      "iam:AttachRolePolicy",
      "iam:CreateRole",
      "iam:DeleteRolePolicy",
      "iam:DetachRolePolicy",
      "iam:PutRolePermissionsBoundary",
      "iam:PutRolePolicy",
    ]
    resources = ["arn:${local.partition}:iam::${local.account_id}:role/${var.project}-${each.key}-*"]

    condition {
      test     = "StringEquals"
      variable = "iam:PermissionsBoundary"
      values   = [aws_iam_policy.workload_boundary[each.key].arn]
    }
  }

  statement {
    sid = "ManageOwnRoles"
    actions = [
      "iam:DeleteRole",
      "iam:TagRole",
      "iam:UntagRole",
      "iam:UpdateAssumeRolePolicy",
      "iam:UpdateRole",
      "iam:UpdateRoleDescription",
    ]
    resources = ["arn:${local.partition}:iam::${local.account_id}:role/${var.project}-${each.key}-*"]
  }

  statement {
    sid       = "PassOwnRolesToLambdaAndScheduler"
    actions   = ["iam:PassRole"]
    resources = ["arn:${local.partition}:iam::${local.account_id}:role/${var.project}-${each.key}-*"]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com", "scheduler.amazonaws.com"]
    }
  }

  statement {
    sid = "Tables"
    actions = [
      "dynamodb:CreateTable",
      "dynamodb:DeleteTable",
      "dynamodb:TagResource",
      "dynamodb:UntagResource",
      "dynamodb:UpdateContinuousBackups",
      "dynamodb:UpdateTable",
      "dynamodb:UpdateTimeToLive",
    ]
    resources = [local.arn_prefix[each.key].table, "${local.arn_prefix[each.key].table}/index/*"]
  }

  # Includes object writes: the web upload, and emptying buckets on destroy.
  statement {
    sid       = "Buckets"
    actions   = ["s3:*"]
    resources = [local.arn_prefix[each.key].bucket, "${local.arn_prefix[each.key].bucket}/*"]
  }

  statement {
    sid       = "Topics"
    actions   = ["sns:*"]
    resources = [local.arn_prefix[each.key].topic]
  }

  statement {
    sid       = "Queues"
    actions   = ["sqs:*"]
    resources = [local.arn_prefix[each.key].queue]
  }

  statement {
    sid       = "EventBusAndRules"
    actions   = ["events:*"]
    resources = [local.arn_prefix[each.key].bus, local.arn_prefix[each.key].rule]
  }

  statement {
    sid     = "Schedules"
    actions = ["scheduler:*"]
    resources = [
      "arn:${local.partition}:scheduler:${var.aws_region}:${local.account_id}:schedule-group/${var.project}-${each.key}",
      "arn:${local.partition}:scheduler:${var.aws_region}:${local.account_id}:schedule/${var.project}-${each.key}/*",
    ]
  }

  # HTTP API ids are random, so these can't be narrowed by name.
  statement {
    sid     = "HttpApis"
    actions = ["apigateway:*"]
    resources = [
      "arn:${local.partition}:apigateway:${var.aws_region}::/apis",
      "arn:${local.partition}:apigateway:${var.aws_region}::/apis/*",
      "arn:${local.partition}:apigateway:${var.aws_region}::/tags/*",
    ]
  }

  statement {
    sid = "Alarms"
    actions = [
      "cloudwatch:DeleteAlarms",
      "cloudwatch:PutMetricAlarm",
      "cloudwatch:TagResource",
      "cloudwatch:UntagResource",
    ]
    resources = ["arn:${local.partition}:cloudwatch:${var.aws_region}:${local.account_id}:alarm:${var.project}-${each.key}-*"]
  }

  statement {
    sid     = "LogGroups"
    actions = ["logs:*"]
    resources = [
      local.arn_prefix[each.key].log_group,
      "${local.arn_prefix[each.key].log_group}:*",
      "arn:${local.partition}:logs:${var.aws_region}:${local.account_id}:log-group:/aws/apigateway/${var.project}-${each.key}-*",
      "arn:${local.partition}:logs:${var.aws_region}:${local.account_id}:log-group:/aws/apigateway/${var.project}-${each.key}-*:*",
    ]
  }

  # API Gateway access logging is set up through these account-level log delivery calls.
  statement {
    sid = "ApiAccessLogDelivery"
    actions = [
      "logs:CreateLogDelivery",
      "logs:DeleteLogDelivery",
      "logs:DescribeLogGroups",
      "logs:DescribeResourcePolicies",
      "logs:GetLogDelivery",
      "logs:ListLogDeliveries",
      "logs:PutResourcePolicy",
      "logs:UpdateLogDelivery",
    ]
    resources = ["*"]
  }

  # Distribution ids are random too.
  statement {
    sid       = "Cdn"
    actions   = ["cloudfront:*"]
    resources = ["arn:${local.partition}:cloudfront::${local.account_id}:*"]
  }

  statement {
    sid = "SecretParameters"
    actions = [
      "ssm:AddTagsToResource",
      "ssm:DeleteParameter",
      "ssm:DeleteParameters", # destroy.yml deletes all of an environment's secrets in one call
      "ssm:GetParameter",
      "ssm:PutParameter",
    ]
    resources = [local.arn_prefix[each.key].parameter]
  }

  statement {
    sid       = "EncryptParametersThroughSsm"
    actions   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.aws_region}.amazonaws.com"]
    }
  }

  statement {
    sid       = "Budgets"
    actions   = ["budgets:*"]
    resources = ["arn:${local.partition}:budgets::${local.account_id}:budget/${var.project}-${each.key}-*"]
  }
}

resource "aws_iam_role_policy" "deploy" {
  for_each = var.environments

  name   = "deploy-${each.key}"
  role   = aws_iam_role.deploy[each.key].id
  policy = data.aws_iam_policy_document.deploy[each.key].json
}

# What ReadOnlyAccess would otherwise let a deploy read. Its own environment's secrets stay
# readable: the secret sync compares values before writing. Another environment's never are.
data "aws_iam_policy_document" "deploy_deny_data_reads" {
  for_each = var.environments

  dynamic "statement" {
    for_each = length(setsubtract(var.environments, [each.key])) > 0 ? [1] : []
    content {
      sid       = "NoOtherEnvironmentsSecrets"
      effect    = "Deny"
      actions   = ["ssm:GetParameter*"]
      resources = [for env in setsubtract(var.environments, [each.key]) : local.arn_prefix[env].parameter]
    }
  }

  statement {
    sid       = "NoPassengerData"
    effect    = "Deny"
    actions   = local.data_read_actions
    resources = [local.all_tables]
  }

  statement {
    sid       = "NoTraces"
    effect    = "Deny"
    actions   = local.trace_read_actions
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "deploy_deny_data_reads" {
  for_each = var.environments

  name   = "deny-data-reads"
  role   = aws_iam_role.deploy[each.key].id
  policy = data.aws_iam_policy_document.deploy_deny_data_reads[each.key].json
}
