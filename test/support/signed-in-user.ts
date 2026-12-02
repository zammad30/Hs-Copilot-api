import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Role } from "../../src/common/decorators/roles.decorator.js";
import { members } from "../../src/database/schema/members.table.js";
import { sessions } from "../../src/database/schema/sessions.table.js";
import { users } from "../../src/database/schema/users.table.js";
import { workspaces } from "../../src/database/schema/workspaces.table.js";
import { hashSessionToken } from "../../src/modules/auth/session-token.js";
import type { TestDatabase } from "./test-database.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SignedInUserOptions {
  // The time the rows are made at. Pass the FakeClock time of the app.
  now?: Date;
  role?: Role;
  // Reuse a workspace made by an earlier call, to put a second user in it.
  workspaceId?: string;
  workspaceName?: string;
  email?: string;
  name?: string;
  lastUsedAt?: Date;
  expiresAt?: Date;
  // null is a member who never made a request.
  lastActiveAt?: Date | null;
}

export interface SignedInUser {
  readonly cookie: string;
  readonly token: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly email: string;
  readonly name: string;
  readonly role: Role;
  readonly workspaceName: string;
}

// Inserts workspace (unless given), member, user and session directly, in the
// order of the foreign keys, with no sign-up and no password hashing. The
// password hash is a placeholder that no sign-in accepts.
export async function createSignedInUser(
  database: TestDatabase,
  options: SignedInUserOptions = {},
): Promise<SignedInUser> {
  const db = drizzle({ client: database.pool });
  const now = options.now ?? new Date();
  const role = options.role ?? "admin";
  const userId = randomUUID();
  const email = options.email ?? `user-${userId}@example.test`;
  const name = options.name ?? "Test User";
  const workspaceName = options.workspaceName ?? "Test workspace";
  const token = randomBytes(32).toString("base64url");
  const sessionId = randomUUID();

  let workspaceId = options.workspaceId;
  if (workspaceId === undefined) {
    workspaceId = randomUUID();
    await db.insert(workspaces).values({ id: workspaceId, name: workspaceName, createdAt: now });
  }
  const existing = await db
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const storedWorkspaceName = existing[0]?.name ?? workspaceName;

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
    passwordHash: "not-a-real-hash",
    createdAt: now,
  });
  await db.insert(sessions).values({
    id: sessionId,
    workspaceId,
    userId,
    tokenHash: hashSessionToken(token),
    createdAt: now,
    lastUsedAt: options.lastUsedAt ?? now,
    expiresAt: options.expiresAt ?? new Date(now.getTime() + 7 * DAY_MS),
  });

  return {
    cookie: `hs_session=${token}`,
    token,
    userId,
    workspaceId,
    sessionId,
    email,
    name,
    role,
    workspaceName: storedWorkspaceName,
  };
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
