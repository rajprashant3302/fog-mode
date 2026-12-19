/**
 * Publish user alerts to the user alerts topic.
 *
 * Each message carries the attributes tripId and channel. Email subscriptions filter on tripId,
 * so a passenger receives only their own trip; the Telegram notifier filters on channel.
 * SMS is left out on purpose: sending SMS in India needs TRAI DLT registration with company
 * documents, which a hackathon team doesn't have.
 */
import { PublishCommand, type SNSClient, SubscribeCommand } from "@aws-sdk/client-sns";
import { logger } from "../lib/observability";

export type Channel = "email" | "telegram";

export interface UserAlert {
  tripId: string;
  channel: Channel;
  subject: string;
  text: string;
  telegramChatId?: string;
}

export class UserAlerts {
  constructor(
    private readonly topicArn: string,
    private readonly sns: SNSClient,
  ) {}

  async publish(alert: UserAlert): Promise<string | undefined> {
    const attributes: Record<string, { DataType: "String"; StringValue: string }> = {
      tripId: { DataType: "String", StringValue: alert.tripId },
      channel: { DataType: "String", StringValue: alert.channel },
    };
    if (alert.telegramChatId) {
      attributes.telegramChatId = { DataType: "String", StringValue: alert.telegramChatId };
    }
    const response = await this.sns.send(
      new PublishCommand({
        TopicArn: this.topicArn,
        Subject: alert.subject.slice(0, 100),
        Message: alert.text,
        MessageAttributes: attributes,
      }),
    );
    return response.MessageId;
  }

  /** Subscribe an address to one trip's alerts. AWS emails them a confirmation link first. */
  async subscribeEmail(tripId: string, email: string): Promise<void> {
    try {
      await this.sns.send(
        new SubscribeCommand({
          TopicArn: this.topicArn,
          Protocol: "email",
          Endpoint: email,
          Attributes: {
            FilterPolicy: JSON.stringify({ tripId: [tripId], channel: ["email"] }),
          },
        }),
      );
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      const message = error instanceof Error ? error.message : String(error);
      if (name === "InvalidParameterException" && message.includes("Subscription already exists")) {
        logger.warn("Email already subscribed to alerts topic with another trip filter", {
          tripId,
        });
        return;
      }
      throw error;
    }
  }
}
