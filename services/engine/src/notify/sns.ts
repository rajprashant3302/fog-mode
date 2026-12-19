/**
 * Publish user alerts to the user alerts topic.
 *
 * Each message carries the attributes tripId and channel. Email messages also carry recipient, a
 * hash of the address: each address has one subscription, filtered on it, so a passenger with
 * several trips gets all of theirs and SNS never sees a second, conflicting subscription for the
 * same address. The Telegram notifier filters on channel.
 * SMS is left out on purpose: sending SMS in India needs TRAI DLT registration with company
 * documents, which a hackathon team doesn't have.
 */
import { createHash } from "node:crypto";
import { PublishCommand, type SNSClient, SubscribeCommand } from "@aws-sdk/client-sns";

export type Channel = "email" | "telegram";

export interface UserAlert {
  tripId: string;
  channel: Channel;
  subject: string;
  text: string;
  /** For channel "email": the address, which picks its subscription. */
  email?: string;
  telegramChatId?: string;
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** The address as a filterable attribute, without putting the address itself on every message. */
export const recipientKey = (email: string) =>
  createHash("sha256").update(normalizeEmail(email)).digest("hex");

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
    if (alert.email) {
      attributes.recipient = { DataType: "String", StringValue: recipientKey(alert.email) };
    }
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

  /**
   * Subscribe an address to its own alerts. AWS emails it a confirmation link first. Safe to
   * repeat: the same address always asks for the same subscription.
   */
  async subscribeEmail(email: string): Promise<void> {
    await this.sns.send(
      new SubscribeCommand({
        TopicArn: this.topicArn,
        Protocol: "email",
        Endpoint: normalizeEmail(email),
        Attributes: {
          FilterPolicy: JSON.stringify({ recipient: [recipientKey(email)], channel: ["email"] }),
        },
      }),
    );
  }
}
