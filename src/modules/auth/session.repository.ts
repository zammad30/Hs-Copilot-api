import { Inject, Injectable } from "@nestjs/common";
import { and, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { ROLES } from "../../common/decorators/roles.decorator.js";
import type { Role } from "../../common/decorators/roles.decorator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { executorOf } from "../../database/transaction.js";
import type { Transaction } from "../../database/transaction.js";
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

// The user a sign-in found by email, WITH the stored password hash. The hash is
// only for AuthService to verify. It must never go into AuthenticatedUser, a
// response or a log.
export interface SignInCandidateWithPasswordHash {
  readonly userId: string;
  readonly workspaceId: WorkspaceId;
  readonly email: string;
  readonly name: string;
  readonly workspaceName: string;
  readonly role: Role;
  readonly passwordHash: string;
}

export interface NewSession {
  readonly id: string;
  readonly tokenHash: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface NewUser {
  // The member id (contract version 3).
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly createdAt: Date;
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
// deleteByTokenHash. The same holds for findSignInCandidateByEmail: sign-in has
// no workspace yet, and users.email is unique across all workspaces. And for
// deleteExpired, the sweep over the whole table. Every other method takes
// workspaceId.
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

  // The email must already be lowercase and trimmed (emailSchema). The members
  // and workspaces joins are read-only. An invited member has no user row and a
  // removed member has none either, so neither can sign in.
  async findSignInCandidateByEmail(
    email: string,
  ): Promise<SignInCandidateWithPasswordHash | undefined> {
    const rows = await this.db
      .select({
        userId: users.id,
        workspaceId: users.workspaceId,
        email: users.email,
        name: users.name,
        passwordHash: users.passwordHash,
        role: members.role,
        workspaceName: workspaces.name,
      })
      .from(users)
      .innerJoin(
        members,
        and(
          eq(members.workspaceId, users.workspaceId),
          eq(members.id, users.id),
          eq(members.status, "active"),
        ),
      )
      .innerJoin(workspaces, eq(workspaces.id, users.workspaceId))
      .where(eq(users.email, email))
      .limit(1);
    const row = rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      userId: row.userId,
      workspaceId: parseWorkspaceId(row.workspaceId),
      email: row.email,
      name: row.name,
      workspaceName: row.workspaceName,
      role: toRole(row.role),
      passwordHash: row.passwordHash,
    };
  }

  // Inserts a session row of this user. Takes an optional transaction, so
  // sign-up and accept-invite can create theirs inside their own.
  async createSession(
    workspaceId: WorkspaceId,
    userId: string,
    session: NewSession,
    tx?: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx).insert(sessions).values({
      id: session.id,
      workspaceId,
      userId,
      tokenHash: session.tokenHash,
      createdAt: session.createdAt,
      lastUsedAt: session.createdAt,
      expiresAt: session.expiresAt,
    });
  }

  // Inserts the users row of a member (same id, same email: the composite
  // foreign key needs the member row to exist first). The hash is opaque here and
  // never logged. Takes an optional transaction, so sign-up and accept-invite can
  // create it inside their own.
  async insertUser(workspaceId: WorkspaceId, user: NewUser, tx?: Transaction): Promise<void> {
    await executorOf(this.db, tx).insert(users).values({
      id: user.id,
      workspaceId,
      email: user.email,
      name: user.name,
      passwordHash: user.passwordHash,
      createdAt: user.createdAt,
      updatedAt: user.createdAt,
    });
  }

  // Compare and set: the row changes only while it still holds the hash that
  // was verified, so a password changed in the meantime is never overwritten.
  async updatePasswordHash(
    workspaceId: WorkspaceId,
    userId: string,
    oldHash: string,
    newHash: string,
    now: Date,
  ): Promise<number> {
    const changed = await this.db
      .update(users)
      .set({ passwordHash: newHash, updatedAt: now })
      .where(
        and(
          eq(users.workspaceId, workspaceId),
          eq(users.id, userId),
          eq(users.passwordHash, oldHash),
        ),
      )
      .returning({ id: users.id });
    return changed.length;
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

  // Removing a member (DELETE /members/:id). Deletes the users row of this one
  // user, and its sessions go with it (ON DELETE CASCADE). Takes an optional
  // transaction: the caller deletes the member row right after, in the same one.
  // Returns the rows deleted.
  async deleteUser(workspaceId: WorkspaceId, userId: string, tx?: Transaction): Promise<number> {
    const deleted = await executorOf(this.db, tx)
      .delete(users)
      .where(and(eq(users.workspaceId, workspaceId), eq(users.id, userId)))
      .returning({ id: users.id });
    return deleted.length;
  }

  // The sweep: removes at most `limit` sessions whose expiry has passed. A
  // table-wide delete without workspaceId (docs/architecture.md section 4, rule
  // 1): it reads no tenant data, and the rows it removes could not be used
  // anyway. Rows that another statement holds are skipped, so it never waits.
  async deleteExpired(now: Date, limit: number): Promise<number> {
    // The ids are picked once, as a materialized CTE, and then deleted. A plain
    // `IN (select ... limit ... for update skip locked)` lets Postgres run the
    // subquery again for each row, which can remove more rows than the limit (found
    // in ClassificationRepository.deleteExpired).
    const result = await this.db.execute<{ removed: number }>(sql`
      with doomed as materialized (
        select id from sessions
        where expires_at <= ${now.toISOString()}::timestamptz
        order by expires_at
        limit ${limit}
        for update skip locked
      ), deleted as (
        delete from sessions where id = any(array(select id from doomed)) returning id
      )
      select count(*)::int as removed from deleted`);
    return result.rows[0]?.removed ?? 0;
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
