/**
 * Voice call audit and status log in DynamoDB + CloudWatch.
 *
 * Stores each outbound call attempt (keyed by tripId + alertKey) with its providerCallId
 * and updates status as AWS End User Messaging delivers voice events (answered, not answered,
 * failed).
 */
import { MetricUnit } from "@aws-lambda-powertools/metrics";
import {
  type DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type { CallLanguage } from "../alerts/messages";
import { logger, metrics } from "../lib/observability";

export type VoiceCallStatus = "initiated" | "answered" | "not_answered" | "failed" | "skipped";

export interface VoiceCallEventRecord {
  eventType: string;
  status: VoiceCallStatus;
  timestamp: string;
  description?: string;
}

export interface VoiceCallRecord {
  tripId: string;
  alertKey: string;
  providerCallId: string | null;
  status: VoiceCallStatus;
  toNumber: string;
  language: CallLanguage;
  voiceId: string;
  lastEventType: string | null;
  statusEvents: VoiceCallEventRecord[];
  reason?: string;
  createdAt: string;
  updatedAt: string;
  expiresAt?: number;
}

export interface VoiceStatusEventInput {
  eventType: string;
  messageId: string;
  eventTimestamp?: number | string;
  messageStatusDescription?: string;
  context?: Record<string, string>;
}

const VOICE_EVENT_STATUS: Record<string, VoiceCallStatus> = {
  VOICE_INITIATED: "initiated",
  VOICE_RINGING: "initiated",
  VOICE_ANSWERED: "answered",
  VOICE_NO_ANSWER: "not_answered",
  VOICE_BUSY: "not_answered",
  VOICE_TTL_EXPIRED: "not_answered",
  VOICE_FAILED: "failed",
};

const VOICE_STATUS_METRIC: Partial<Record<VoiceCallStatus, string>> = {
  answered: "VoiceCallAnswered",
  not_answered: "VoiceCallNotAnswered",
  failed: "VoiceCallFailed",
};

/** Call records hold a phone number: keep them a week, long enough to answer "why did it ring". */
const KEEP_CALL_RECORDS_SECONDS = 7 * 86_400;

function formatEventTimestamp(value: number | string | undefined): string {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string" && value.trim() !== "") return value;
  return new Date().toISOString();
}

export class VoiceCallsStore {
  constructor(
    private readonly tableName: string,
    private readonly db: DynamoDBDocumentClient,
  ) {}

  async listCallsForTrip(tripId: string): Promise<VoiceCallRecord[]> {
    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "tripId = :tripId",
        ExpressionAttributeValues: { ":tripId": tripId },
      }),
    );
    // Attempts without a provider id are stored without the attribute (see recordCallAttempt).
    return (response.Items ?? []).map((item) => ({
      providerCallId: null,
      ...item,
    })) as VoiceCallRecord[];
  }

  /**
   * providerCallId keys the by-provider-call-id index, so it must be a string or absent:
   * DynamoDB rejects a null index key, which would lose every skipped or failed attempt.
   */
  async recordCallAttempt(
    attempt: Omit<VoiceCallRecord, "lastEventType" | "statusEvents">,
  ): Promise<void> {
    const { providerCallId, ...rest } = attempt;
    const item = {
      ...rest,
      ...(providerCallId ? { providerCallId } : {}),
      lastEventType: null,
      statusEvents: [],
      expiresAt: attempt.expiresAt ?? Math.floor(Date.now() / 1000) + KEEP_CALL_RECORDS_SECONDS,
    };
    await this.db.send(new PutCommand({ TableName: this.tableName, Item: item }));
  }

  /**
   * Persist an asynchronous AWS End User Messaging voice status event (e.g. VOICE_ANSWERED,
   * VOICE_NO_ANSWER, VOICE_FAILED) to DynamoDB and CloudWatch.
   */
  async recordStatusEvent(event: VoiceStatusEventInput): Promise<VoiceCallStatus | null> {
    const mappedStatus = VOICE_EVENT_STATUS[event.eventType] ?? null;
    if (!mappedStatus) {
      logger.info("Ignoring non-terminal voice event type", {
        providerCallId: event.messageId,
        eventType: event.eventType,
      });
      return null;
    }

    const key = await this.resolveCallKey(event);
    if (!key) {
      logger.warn("Voice call record not found for status event", {
        providerCallId: event.messageId,
        eventType: event.eventType,
        status: mappedStatus,
      });
      return null;
    }

    const timestamp = formatEventTimestamp(event.eventTimestamp);
    const entry: VoiceCallEventRecord = {
      eventType: event.eventType,
      status: mappedStatus,
      timestamp,
      ...(event.messageStatusDescription ? { description: event.messageStatusDescription } : {}),
    };

    await this.db.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: key,
        UpdateExpression:
          "SET #status = :status, lastEventType = :eventType, updatedAt = :ts, " +
          "statusEvents = list_append(if_not_exists(statusEvents, :empty), :newEvents)",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":status": mappedStatus,
          ":eventType": event.eventType,
          ":ts": timestamp,
          ":empty": [],
          ":newEvents": [entry],
        },
      }),
    );

    const logMeta = {
      tripId: key.tripId,
      alertKey: key.alertKey,
      providerCallId: event.messageId,
      eventType: event.eventType,
      status: mappedStatus,
    };
    if (mappedStatus === "failed") {
      logger.error("Voice call status event recorded", logMeta);
    } else {
      logger.info("Voice call status event recorded", logMeta);
    }

    const metricName = VOICE_STATUS_METRIC[mappedStatus];
    if (metricName) {
      metrics.addMetric(metricName, MetricUnit.Count, 1);
    }

    return mappedStatus;
  }

  private async resolveCallKey(
    event: VoiceStatusEventInput,
  ): Promise<{ tripId: string; alertKey: string } | null> {
    const tripId = event.context?.tripId;
    const alertKey = event.context?.alertKey;
    if (tripId && alertKey) return { tripId, alertKey };

    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: "by-provider-call-id",
        KeyConditionExpression: "providerCallId = :id",
        ExpressionAttributeValues: { ":id": event.messageId },
        Limit: 1,
      }),
    );
    const match = response.Items?.[0];
    if (!match?.tripId || !match?.alertKey) return null;
    return { tripId: String(match.tripId), alertKey: String(match.alertKey) };
  }
}
