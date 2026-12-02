import { Inject, Injectable } from "@nestjs/common";
import { and, eq, gt, isNull, lte, or } from "drizzle-orm";
import { ROLES } from "../../common/decorators/roles.decorator.js";
import type { Role } from "../../common/decorators/roles.decorator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { members } from "../../database/schema/members.table.js";
import { sessions } from "../../database/schema/sessions.table.js";
import { users } from "../../database/schema/users.table.js";
import { workspaces } from "../../database/schema/workspaces.table.js";

export interface SessionLookup {
  readonly sessionId: string;
  readonly workspaceId: WorkspaceId;
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly workspaceName: string;
  readonly role: Role;
  readonly lastUsedAt: Date;
  readonly lastActiveAt: Date | null;
}

function toRole(value: string): Role {
  const role = ROLES.find((candidate) => candidate === value);
  if (role === undefined) {
    // The members table has a CHECK, so this is a bug, not a client problem.
    throw new Error("Unknown member role in the database");
  }
  return role;
}

// Owner of the sessions table (and users, see docs/architecture.md section 4).
// Documented exceptions to the workspaceId rule, because the token hash is the
// credential and the workspace is the answer: findByTokenHash and
// deleteByTokenHash. Every other method takes workspaceId.
@Injectable()
export class SessionRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  // One query for the whole request. The joins are read-only on tables of lower
  // modules: members (role, status) and workspaces (name). A removed member has
  // no user row and no session row, and an invited member has no user row, so
  // neither can match. The role is read here on every request, so a role change
  // applies at once.
  async findByTokenHash(tokenHash: string, now: Date): Promise<SessionLookup | undefined> {
    const rows = await this.db
      .select({
        sessionId: sessions.id,
        workspaceId: sessions.workspaceId,
        userId: sessions.userId,
        lastUsedAt: sessions.lastUsedAt,
        email: users.email,
        name: users.name,
        role: members.role,
        lastActiveAt: members.lastActiveAt,
        workspaceName: workspaces.name,
      })
      .from(sessions)
      .innerJoin(
        users,
        and(eq(users.workspaceId, sessions.workspaceId), eq(users.id, sessions.userId)),
      )
      .innerJoin(
        members,
        and(
          eq(members.workspaceId, users.workspaceId),
          eq(members.id, users.id),
          eq(members.status, "active"),
        ),
      )
      .innerJoin(workspaces, eq(workspaces.id, sessions.workspaceId))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
      .limit(1);
    const row = rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      sessionId: row.sessionId,
      workspaceId: parseWorkspaceId(row.workspaceId),
      userId: row.userId,
      email: row.email,
      name: row.name,
      workspaceName: row.workspaceName,
      role: toRole(row.role),
      lastUsedAt: row.lastUsedAt,
      lastActiveAt: row.lastActiveAt,
    };
  }

  // The sliding expiry. The last_used_at condition is what makes concurrent
  // requests write once: the first UPDATE changes the row, the others re-check
  // the condition after its lock and match nothing. Returns the rows changed.
  async touchSession(
    workspaceId: WorkspaceId,
    sessionId: string,
    now: Date,
    staleBefore: Date,
    newExpiresAt: Date,
  ): Promise<number> {
    const changed = await this.db
      .update(sessions)
      .set({ expiresAt: newExpiresAt, lastUsedAt: now })
      .where(
        and(
          eq(sessions.id, sessionId),
          eq(sessions.workspaceId, workspaceId),
          lte(sessions.lastUsedAt, staleBefore),
          gt(sessions.expiresAt, now),
        ),
      )
      .returning({ id: sessions.id });
    return changed.length;
  }

  // The one write to a table of another module (docs/architecture.md section 4,
  // rule 1). It sets last_active_at and no other column, not even updated_at,
  // and only for the active member of the session itself.
  async touchMemberActivity(
    workspaceId: WorkspaceId,
    memberId: string,
    now: Date,
    staleBefore: Date,
  ): Promise<number> {
    const changed = await this.db
      .update(members)
      .set({ lastActiveAt: now })
      .where(
        and(
          eq(members.workspaceId, workspaceId),
          eq(members.id, memberId),
          eq(members.status, "active"),
          or(isNull(members.lastActiveAt), lte(members.lastActiveAt, staleBefore)),
        ),
      )
      .returning({ id: members.id });
    return changed.length;
  }

  // PATCH /me. Sets name and updated_at of this one user and nothing else.
  async updateUserName(
    workspaceId: WorkspaceId,
    userId: string,
    name: string,
    now: Date,
  ): Promise<number> {
    const changed = await this.db
      .update(users)
      .set({ name, updatedAt: now })
      .where(and(eq(users.workspaceId, workspaceId), eq(users.id, userId)))
      .returning({ id: users.id });
    return changed.length;
  }

  // Sign-out. It also removes a session that has already expired.
  async deleteByTokenHash(tokenHash: string): Promise<number> {
    const deleted = await this.db
      .delete(sessions)
      .where(eq(sessions.tokenHash, tokenHash))
      .returning({ id: sessions.id });
    return deleted.length;
  }
}
