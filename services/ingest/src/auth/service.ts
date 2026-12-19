/** Passenger account registration, credential login, and JWT authentication. */
import { randomUUID } from "node:crypto";
import type { AuthResponse, LoginRequest, PublicUser, SignupRequest } from "@fogmode/contracts";
import { toIstIso } from "../lib/clock";
import { logger } from "../lib/observability";
import {
  EmailAlreadyExistsError,
  normalizeUserEmail,
  toPublicUser,
  type UserRecord,
  type UsersRepository,
} from "../storage/users";
import { ApiError } from "../trips/errors";
import { signJwt, verifyJwt } from "./jwt";
import { burnPasswordCheck, hashPassword, verifyPassword } from "./password";

export interface UsersStore {
  create(user: UserRecord): Promise<void>;
  get(userId: string): Promise<UserRecord | undefined>;
  getByEmail(email: string): Promise<UserRecord | undefined>;
}

export interface AuthDeps {
  users: Pick<UsersRepository, "create" | "get" | "getByEmail"> | UsersStore;
  /** The HS256 signing key, or a loader for it (the Lambda reads it from SSM). */
  jwtSecret: string | (() => Promise<string>);
  clock?: () => Date;
  newUserId?: () => string;
}

const unauthorized = (message = "Sign in to continue") =>
  new ApiError(401, "UNAUTHORIZED", message);

/** A shorter HS256 key can be brute-forced from any one token. */
const MIN_SECRET_LENGTH = 32;

export class AuthService {
  private readonly clock: () => Date;
  private readonly newUserId: () => string;

  constructor(private readonly deps: AuthDeps) {
    this.clock = deps.clock ?? (() => new Date());
    this.newUserId = deps.newUserId ?? randomUUID;
  }

  private async secret(): Promise<string> {
    const { jwtSecret } = this.deps;
    const secret = typeof jwtSecret === "string" ? jwtSecret : await jwtSecret();
    if (secret.length < MIN_SECRET_LENGTH) {
      throw new Error(`The JWT signing secret must be at least ${MIN_SECRET_LENGTH} characters`);
    }
    return secret;
  }

  private async issueToken(user: UserRecord): Promise<AuthResponse> {
    const nowSeconds = Math.floor(this.clock().getTime() / 1000);
    const token = signJwt(
      { sub: user.userId, email: user.email, name: user.name },
      await this.secret(),
      { nowSeconds },
    );
    return { token, user: toPublicUser(user) };
  }

  async signup(request: SignupRequest): Promise<AuthResponse> {
    const email = normalizeUserEmail(request.email);
    const existing = await this.deps.users.getByEmail(email);
    if (existing) {
      throw new ApiError(409, "EMAIL_IN_USE", "An account with this email already exists", "email");
    }

    const nowIso = toIstIso(this.clock());
    const user: UserRecord = {
      userId: this.newUserId(),
      name: request.name.trim(),
      email,
      passwordHash: hashPassword(request.password),
      telegramUsername: request.telegramUsername?.trim() || null,
      phone: request.phone?.trim() || null,
      language: request.language ?? "en",
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    try {
      await this.deps.users.create(user);
    } catch (error) {
      if (error instanceof EmailAlreadyExistsError) {
        throw new ApiError(
          409,
          "EMAIL_IN_USE",
          "An account with this email already exists",
          "email",
        );
      }
      throw error;
    }

    logger.info("User signed up", { userId: user.userId });
    return this.issueToken(user);
  }

  async login(request: LoginRequest): Promise<AuthResponse> {
    const email = normalizeUserEmail(request.email);
    const user = await this.deps.users.getByEmail(email);
    const valid = user
      ? verifyPassword(request.password, user.passwordHash)
      : burnPasswordCheck(request.password);
    if (!user || !valid) {
      throw new ApiError(401, "INVALID_CREDENTIALS", "Incorrect email or password");
    }
    logger.info("User logged in", { userId: user.userId });
    return this.issueToken(user);
  }

  async requireUser(token: string | null): Promise<UserRecord> {
    if (!token) throw unauthorized("Missing bearer token");
    const nowSeconds = Math.floor(this.clock().getTime() / 1000);
    const claims = verifyJwt(token, await this.secret(), nowSeconds);
    if (!claims) throw unauthorized("Your session expired. Sign in again.");
    const user = await this.deps.users.get(claims.sub);
    if (!user) throw unauthorized("Your session is no longer valid. Sign in again.");
    return user;
  }

  async me(token: string | null): Promise<PublicUser> {
    return toPublicUser(await this.requireUser(token));
  }
}
