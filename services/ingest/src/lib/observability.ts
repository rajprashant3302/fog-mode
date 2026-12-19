/**
 * One logger, tracer and metrics instance per Lambda container.
 * Service name and metrics namespace come from POWERTOOLS_SERVICE_NAME and
 * POWERTOOLS_METRICS_NAMESPACE, set by infra/terraform/modules/lambda-function.
 */
import { Logger } from "@aws-lambda-powertools/logger";
import { Metrics } from "@aws-lambda-powertools/metrics";
import { Tracer } from "@aws-lambda-powertools/tracer";

export const logger = new Logger();
export const metrics = new Metrics();
export const tracer = new Tracer();

/** Metric names used by CloudWatch alarms in infra/terraform/modules/ingest. Rename both or neither. */
export const METRIC = {
  railRadarFailures: "RailRadarFailures",
} as const;
