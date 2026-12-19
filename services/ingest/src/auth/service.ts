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
import { hashPassword, verifyPassword } from "./password";

export interface UsersStore {
  create(user: UserRecord): Promise<void>;
  get(userId: string): Promise<UserRecord | undefined>;
  getByEmail(email: string): Promise<UserRecord | undefined>;
}

export interface AuthDeps {
  users: Pick<UsersRepository, "create" | "get" | "getByEmail"> | UsersStore;
  jwtSecret: string;
  clock?: () => Date;
  newUserId?: () => string;
}

const unauthorized = (message = "Sign in to continue") =>
  new ApiError(401, "UNAUTHORIZED", message);

export class AuthService {
  private readonly clock: () => Date;
  private readonly newUserId: () => string;

  constructor(private readonly deps: AuthDeps) {
    this.clock = deps.clock ?? (() => new Date());
    this.newUserId = deps.newUserId ?? randomUUID;
  }

  private issueToken(user: UserRecord): AuthResponse {
    const nowSeconds = Math.floor(this.clock().getTime() / 1000);
    const token = signJwt(
      { sub: user.userId, email: user.email, name: user.name },
      this.deps.jwtSecret,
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
    if (!user || !verifyPassword(request.password, user.passwordHash)) {
      throw new ApiError(401, "INVALID_CREDENTIALS", "Incorrect email or password");
    }
    logger.info("User logged in", { userId: user.userId });
    return this.issueToken(user);
  }

  async requireUser(token: string | null): Promise<UserRecord> {
    if (!token) throw unauthorized("Missing bearer token");
    const nowSeconds = Math.floor(this.clock().getTime() / 1000);
    const claims = verifyJwt(token, this.deps.jwtSecret, nowSeconds);
    if (!claims) throw unauthorized("Your session expired. Sign in again.");
    const user = await this.deps.users.get(claims.sub);
    if (!user) throw unauthorized("Your session is no longer valid. Sign in again.");
    return user;
  }

  async me(token: string | null): Promise<PublicUser> {
    return toPublicUser(await this.requireUser(token));
  }
}
