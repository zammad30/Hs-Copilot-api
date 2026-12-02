import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Role } from "../../src/common/decorators/roles.decorator.js";
import { loadEnv } from "../../src/config/load-env.js";
import { members } from "../../src/database/schema/members.table.js";
import { sessions } from "../../src/database/schema/sessions.table.js";
import { users } from "../../src/database/schema/users.table.js";
import { workspaces } from "../../src/database/schema/workspaces.table.js";
import { PasswordHasher } from "../../src/modules/auth/password-hasher.service.js";
import { hashSessionToken } from "../../src/modules/auth/session-token.js";
import { TEST_DATABASE_URL } from "./create-test-app.js";
import type { TestDatabase } from "./test-database.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const PLACEHOLDER_PASSWORD_HASH = "not-a-real-hash";

export interface UserOptions {
  // The time the rows are made at. Pass the FakeClock time of the app.
  now?: Date;
  role?: Role;
  // A fixed member and user id, for tests that compare ids or order by them.
  userId?: string;
  // Reuse a workspace made by an earlier call, to put a second user in it.
  workspaceId?: string;
  workspaceName?: string;
  email?: string;
  name?: string;
  // A real scrypt hash of this password, made with the same hasher as the app.
  // Without it the hash is a placeholder that no sign-in accepts.
  password?: string;
  // The cost of that hash as a power of two. Default 10, like the test apps.
  passwordLogN?: number;
  // null is a member who never made a request.
  lastActiveAt?: Date | null;
}

export interface SignedInUserOptions extends UserOptions {
  lastUsedAt?: Date;
  expiresAt?: Date;
}

export interface UserWithoutSession {
  readonly userId: string;
  readonly workspaceId: string;
  readonly email: string;
  readonly name: string;
  readonly role: Role;
  readonly workspaceName: string;
}

export interface SignedInUser extends UserWithoutSession {
  readonly cookie: string;
  readonly token: string;
  readonly sessionId: string;
}

async function hashPassword(password: string, logN: number): Promise<string> {
  const config = loadEnv({
    NODE_ENV: "test",
    CORS_ORIGINS: "https://app.example.test",
    DATABASE_URL: TEST_DATABASE_URL,
    PASSWORD_HASH_LOG_N: String(logN),
  });
  return new PasswordHasher(config).hash(password);
}

// Inserts workspace (unless given), member and user directly, in the order of
// the foreign keys, with no sign-up.
export async function createUserWithoutSession(
  database: TestDatabase,
  options: UserOptions = {},
): Promise<UserWithoutSession> {
  const db = drizzle({ client: database.pool });
  const now = options.now ?? new Date();
  const role = options.role ?? "admin";
  const userId = options.userId ?? randomUUID();
  const email = options.email ?? `user-${userId}@example.test`;
  const name = options.name ?? "Test User";
  const workspaceName = options.workspaceName ?? "Test workspace";
  const passwordHash =
    options.password === undefined
      ? PLACEHOLDER_PASSWORD_HASH
      : await hashPassword(options.password, options.passwordLogN ?? 10);

  let workspaceId = options.workspaceId;
  if (workspaceId === undefined) {
    workspaceId = randomUUID();
    await db.insert(workspaces).values({ id: workspaceId, name: workspaceName, createdAt: now });
  }
  const existing = await db
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));

  await db.insert(members).values({
    id: userId,
    workspaceId,
    email,
    role,
    status: "active",
    lastActiveAt: options.lastActiveAt === undefined ? now : options.lastActiveAt,
    createdAt: now,
  });
  await db.insert(users).values({
    id: userId,
    workspaceId,
    email,
    name,
    passwordHash,
    createdAt: now,
  });

  return {
    userId,
    workspaceId,
    email,
    name,
    role,
    workspaceName: existing[0]?.name ?? workspaceName,
  };
}

// A user as above plus a session. The password hash is a placeholder that no
// sign-in accepts, unless a password is given.
export async function createSignedInUser(
  database: TestDatabase,
  options: SignedInUserOptions = {},
): Promise<SignedInUser> {
  const now = options.now ?? new Date();
  const user = await createUserWithoutSession(database, { ...options, now });
  const token = randomBytes(32).toString("base64url");
  const sessionId = randomUUID();

  await drizzle({ client: database.pool })
    .insert(sessions)
    .values({
      id: sessionId,
      workspaceId: user.workspaceId,
      userId: user.userId,
      tokenHash: hashSessionToken(token),
      createdAt: now,
      lastUsedAt: options.lastUsedAt ?? now,
      expiresAt: options.expiresAt ?? new Date(now.getTime() + 7 * DAY_MS),
    });

  return { ...user, cookie: `hs_session=${token}`, token, sessionId };
}

export interface InvitedMemberOptions {
  workspaceId: string;
  email: string;
  role?: Role;
  // A fixed member id, for tests that compare ids or order by them.
  id?: string;
  now?: Date;
}

// Inserts an invited member (a token hash, an expiry, no last_active_at, no user
// row) straight into the table. There is no invite endpoint yet. The token itself
// is thrown away: tests only need the row.
export async function createInvitedMember(
  database: TestDatabase,
  options: InvitedMemberOptions,
): Promise<{ readonly id: string; readonly tokenHash: string }> {
  const now = options.now ?? new Date();
  const id = options.id ?? randomUUID();
  const tokenHash = hashSessionToken(randomBytes(32).toString("base64url"));
  await drizzle({ client: database.pool })
    .insert(members)
    .values({
      id,
      workspaceId: options.workspaceId,
      email: options.email,
      role: options.role ?? "analyst",
      status: "invited",
      inviteTokenHash: tokenHash,
      inviteExpiresAt: new Date(now.getTime() + 7 * DAY_MS),
      lastActiveAt: null,
      createdAt: now,
    });
  return { id, tokenHash };
}

// Removes a member in the order the members service will use: user first (its
// sessions go with it), then the member. The workspace needs another admin.
export async function removeMemberLikeTheService(
  database: TestDatabase,
  user: Pick<SignedInUser, "userId" | "workspaceId">,
): Promise<void> {
  const db = drizzle({ client: database.pool });
  await db.delete(users).where(eq(users.id, user.userId));
  await db.delete(members).where(eq(members.id, user.userId));
}
