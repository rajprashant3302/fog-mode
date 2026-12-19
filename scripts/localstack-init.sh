#!/usr/bin/env bash
set -euo pipefail

export AWS_ACCESS_KEY_ID=test
export AWS_SECRET_ACCESS_KEY=test
export AWS_DEFAULT_REGION=ap-south-1
ENDPOINT="http://localhost:4566"

aws_local() {
  aws --endpoint-url="$ENDPOINT" --region ap-south-1 "$@"
}

echo "Creating DynamoDB tables..."
aws_local dynamodb create-table \
  --table-name fogmode-dev-trips \
  --attribute-definitions AttributeName=tripId,AttributeType=S \
  --key-schema AttributeName=tripId,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST >/dev/null 2>&1 || true

aws_local dynamodb create-table \
  --table-name fogmode-dev-train-runs \
  --attribute-definitions \
    AttributeName=pk,AttributeType=S \
    AttributeName=sk,AttributeType=S \
    AttributeName=pollStatus,AttributeType=S \
    AttributeName=nextPollAt,AttributeType=S \
  --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE \
  --global-secondary-indexes '[{"IndexName":"due-polls","KeySchema":[{"AttributeName":"pollStatus","KeyType":"HASH"},{"AttributeName":"nextPollAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"KEYS_ONLY"}}]' \
  --billing-mode PAY_PER_REQUEST >/dev/null 2>&1 || true

aws_local dynamodb create-table \
  --table-name fogmode-dev-users \
  --attribute-definitions AttributeName=userId,AttributeType=S AttributeName=email,AttributeType=S \
  --key-schema AttributeName=userId,KeyType=HASH \
  --global-secondary-indexes '[{"IndexName":"by-email","KeySchema":[{"AttributeName":"email","KeyType":"HASH"}],"Projection":{"ProjectionType":"ALL"}}]' \
  --billing-mode PAY_PER_REQUEST >/dev/null 2>&1 || true

aws_local dynamodb create-table \
  --table-name fogmode-dev-voice-calls \
  --attribute-definitions \
    AttributeName=tripId,AttributeType=S \
    AttributeName=alertKey,AttributeType=S \
    AttributeName=providerCallId,AttributeType=S \
  --key-schema AttributeName=tripId,KeyType=HASH AttributeName=alertKey,KeyType=RANGE \
  --global-secondary-indexes '[{"IndexName":"by-provider-call-id","KeySchema":[{"AttributeName":"providerCallId","KeyType":"HASH"}],"Projection":{"ProjectionType":"ALL"}}]' \
  --billing-mode PAY_PER_REQUEST >/dev/null 2>&1 || true

echo "Creating S3 recordings bucket..."
aws_local s3api create-bucket \
  --bucket fogmode-dev-recordings-000000000000-ap-south-1 \
  --create-bucket-configuration LocationConstraint=ap-south-1 >/dev/null 2>&1 || true

echo "Creating EventBridge bus, SNS topics, and SQS DLQ..."
aws_local events create-event-bus --name fogmode-dev >/dev/null 2>&1 || true
aws_local sns create-topic --name fogmode-dev-user-alerts >/dev/null
aws_local sns create-topic --name fogmode-dev-ops-alerts >/dev/null
aws_local sqs create-queue --queue-name fogmode-dev-risk-engine-dlq >/dev/null

echo "Writing SSM parameters..."
put_param() {
  aws_local ssm put-parameter --name "$1" --value "$2" --type String --overwrite >/dev/null
}
put_param /fogmode/dev/event-bus-name fogmode-dev
put_param /fogmode/dev/trips-table-name fogmode-dev-trips
put_param /fogmode/dev/train-runs-table-name fogmode-dev-train-runs
put_param /fogmode/dev/users-table-name fogmode-dev-users
put_param /fogmode/dev/voice-calls-table-name fogmode-dev-voice-calls
put_param /fogmode/dev/recordings-bucket-name fogmode-dev-recordings-000000000000-ap-south-1
put_param /fogmode/dev/ops-alerts-topic-arn arn:aws:sns:ap-south-1:000000000000:fogmode-dev-ops-alerts

echo "LocalStack resources ready."
