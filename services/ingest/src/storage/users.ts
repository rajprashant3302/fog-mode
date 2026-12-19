/**
 * The Users table: stores signed-up passenger profiles, credentials, and notification defaults.
 *
 * Keyed by `userId`, with a `by-email` GSI for unique login lookup.
 */
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import {
  type DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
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
    const existing = await this.getByEmail(user.email);
    if (existing) {
      throw new EmailAlreadyExistsError(user.email);
    }
    try {
      await this.db.send(
        new PutCommand({
          TableName: this.tableName,
          Item: user,
          ConditionExpression: "attribute_not_exists(userId)",
        }),
      );
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) {
        throw new EmailAlreadyExistsError(user.email);
      }
      throw error;
    }
  }

  async get(userId: string): Promise<UserRecord | undefined> {
    const response = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: { userId }, ConsistentRead: true }),
    );
    return response.Item as UserRecord | undefined;
  }

  async getByEmail(email: string): Promise<UserRecord | undefined> {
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
