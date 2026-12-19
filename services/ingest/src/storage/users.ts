/**
 * The Users table: stores signed-up passenger profiles, credentials, and notification defaults.
 *
 * Keyed by `userId`. Each email also has a claim item, `userId = "EMAIL#<email>"`, written in the
 * same transaction as the user: that is what keeps emails unique, because the `by-email` index is
 * eventually consistent and two signups could both find it empty. Accounts made before the claim
 * items existed are still found through the index.
 */
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  type DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import type { ContactLanguage, PublicUser } from "@fogmode/contracts";

export const EMAIL_INDEX = "by-email";

export interface UserRecord {
  userId: string;
  name: string;
  email: string;
  passwordHash: string;
  telegramUsername: string | null;
  phone: string | null;
  language: ContactLanguage;
  createdAt: string;
  updatedAt: string;
}

export class EmailAlreadyExistsError extends Error {
  override name = "EmailAlreadyExistsError";
}

export function normalizeUserEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The claim item has no `email` attribute, so it never shows up in the by-email index. */
const emailClaimKey = (email: string) => `EMAIL#${normalizeUserEmail(email)}`;

interface EmailClaim {
  userId: string;
  ownerUserId: string;
}

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    userId: user.userId,
    name: user.name,
    email: user.email,
    telegramUsername: user.telegramUsername,
    phone: user.phone,
    language: user.language,
    createdAt: user.createdAt,
  };
}

export class UsersRepository {
  constructor(
    private readonly tableName: string,
    private readonly db: DynamoDBDocumentClient,
  ) {}

  async create(user: UserRecord): Promise<void> {
    // Catches accounts that predate claim items; the transaction below catches the rest.
    if (await this.getByEmail(user.email)) throw new EmailAlreadyExistsError(user.email);
    const claim: EmailClaim = { userId: emailClaimKey(user.email), ownerUserId: user.userId };
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.tableName,
                Item: claim,
                ConditionExpression: "attribute_not_exists(userId)",
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: user,
                ConditionExpression: "attribute_not_exists(userId)",
              },
            },
          ],
        }),
      );
    } catch (error) {
      const emailTaken =
        error instanceof TransactionCanceledException &&
        error.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed";
      if (emailTaken) throw new EmailAlreadyExistsError(user.email);
      throw error;
    }
  }

  async get(userId: string): Promise<UserRecord | undefined> {
    const response = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: { userId }, ConsistentRead: true }),
    );
    return response.Item as UserRecord | undefined;
  }

  /** Strongly consistent through the claim item, so a login right after signup finds the user. */
  async getByEmail(email: string): Promise<UserRecord | undefined> {
    const claim = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { userId: emailClaimKey(email) },
        ConsistentRead: true,
      }),
    );
    const ownerUserId = (claim.Item as EmailClaim | undefined)?.ownerUserId;
    if (ownerUserId) return this.get(ownerUserId);

    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: EMAIL_INDEX,
        KeyConditionExpression: "email = :email",
        ExpressionAttributeValues: { ":email": normalizeUserEmail(email) },
        Limit: 1,
      }),
    );
    return response.Items?.[0] as UserRecord | undefined;
  }
}
