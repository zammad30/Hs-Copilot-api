import { Inject, Injectable } from "@nestjs/common";
import { and, count, eq, gt, or, sql } from "drizzle-orm";
import { ROLES } from "../../common/decorators/roles.decorator.js";
import type { Role } from "../../common/decorators/roles.decorator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { members } from "../../database/schema/members.table.js";
import { users } from "../../database/schema/users.table.js";
import { workspaces } from "../../database/schema/workspaces.table.js";
import { executorOf } from "../../database/transaction.js";
import type { Transaction } from "../../database/transaction.js";

export interface NewActiveMember {
  // The member id, which is also the user id (contract version 3).
  readonly id: string;
  // Already trimmed and lowercase (emailSchema).
  readonly email: string;
  readonly role: Role;
  readonly now: Date;
}

export interface NewInvitedMember {
  readonly id: string;
  // Already trimmed and lowercase (emailSchema).
  readonly email: string;
  readonly role: Role;
  // SHA-256 of the invite token. The token itself never reaches the repository.
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly now: Date;
}

export interface ReissuedInvite {
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly now: Date;
}

export type MemberStatus = "active" | "invited";

// One member as the list shows it. The name is users.name for an active member
// and the email for an invited one, who has no users row yet.
export interface MemberRow {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly status: MemberStatus;
  readonly lastActiveAt: Date | null;
}

export interface InvitedMemberRow extends MemberRow {
  readonly inviteExpiresAt: Date;
}

// An invite found by its token: everything the session of the new user needs.
export interface InviteByToken {
  readonly memberId: string;
  readonly workspaceId: WorkspaceId;
  readonly email: string;
  readonly role: Role;
  readonly workspaceName: string;
}

export interface PageWindow {
  readonly limit: number;
  readonly offset: number;
}

function toRole(value: string): Role {
  const role = ROLES.find((candidate) => candidate === value);
  if (role === undefined) {
    // The members table has a CHECK, so this is a bug, not a client problem.
    throw new Error("Unknown member role in the database");
  }
  return role;
}

function toStatus(value: string): MemberStatus {
  if (value === "active" || value === "invited") {
    return value;
  }
  throw new Error("Unknown member status in the database");
}

// Owner of the members table.
@Injectable()
export class MemberRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  // One page of the workspace's members, invited ones included. The users join is
  // read-only (docs/architecture.md section 4, rule 1) and only supplies the name.
  // Sorted by name with the "C" collation, so the order is the same in every
  // database whatever its default locale: lowercase ASCII, then code points.
  // Accents and other non-ASCII letters sort after "z". Ties break by id.
  async listPage(
    workspaceId: WorkspaceId,
    window: PageWindow,
    tx?: Transaction,
  ): Promise<MemberRow[]> {
    const displayName = sql<string>`coalesce(${users.name}, ${members.email})`;
    const rows = await executorOf(this.db, tx)
      .select({
        id: members.id,
        name: displayName,
        email: members.email,
        role: members.role,
        status: members.status,
        lastActiveAt: members.lastActiveAt,
      })
      .from(members)
      .leftJoin(users, and(eq(users.workspaceId, members.workspaceId), eq(users.id, members.id)))
      .where(eq(members.workspaceId, workspaceId))
      .orderBy(sql`lower(${displayName} collate "C")`, members.id)
      .limit(window.limit)
      .offset(window.offset);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      role: toRole(row.role),
      status: toStatus(row.status),
      lastActiveAt: row.lastActiveAt,
    }));
  }

  // One member of the workspace, or undefined for an unknown id and for an id of
  // another workspace (the caller answers 404 for both). With lock the members
  // row is locked FOR UPDATE until the transaction ends, so a change of the same
  // row (a role change now, accept-invite in task 3l) waits for it. The lock is
  // on members only: the users side of the left join can be null, and Postgres
  // does not allow a row lock there.
  async findById(
    workspaceId: WorkspaceId,
    memberId: string,
    options: { readonly lock: boolean },
    tx?: Transaction,
  ): Promise<MemberRow | undefined> {
    const query = executorOf(this.db, tx)
      .select({
        id: members.id,
        name: sql<string>`coalesce(${users.name}, ${members.email})`,
        email: members.email,
        role: members.role,
        status: members.status,
        lastActiveAt: members.lastActiveAt,
      })
      .from(members)
      .leftJoin(users, and(eq(users.workspaceId, members.workspaceId), eq(users.id, members.id)))
      .where(and(eq(members.workspaceId, workspaceId), eq(members.id, memberId)))
      .limit(1);
    const rows = await (options.lock ? query.for("update", { of: members }) : query);
    const row = rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: toRole(row.role),
      status: toStatus(row.status),
      lastActiveAt: row.lastActiveAt,
    };
  }

  // Sets role and updated_at of one member and nothing else: an invite token and
  // its expiry stay as they are (contract, Members). The last-admin trigger can
  // refuse a demotion (SQLSTATE HS001), the service maps that. Returns the rows
  // changed.
  async updateRole(
    workspaceId: WorkspaceId,
    memberId: string,
    role: Role,
    now: Date,
    tx?: Transaction,
  ): Promise<number> {
    const changed = await executorOf(this.db, tx)
      .update(members)
      .set({ role, updatedAt: now })
      .where(and(eq(members.workspaceId, workspaceId), eq(members.id, memberId)))
      .returning({ id: members.id });
    return changed.length;
  }

  // Deletes the members row. For an active member the users row must be deleted
  // first (the foreign key has no cascade), the service does that in the same
  // transaction. The last-admin trigger can refuse (SQLSTATE HS001). Returns the
  // rows deleted.
  async deleteById(workspaceId: WorkspaceId, memberId: string, tx?: Transaction): Promise<number> {
    const deleted = await executorOf(this.db, tx)
      .delete(members)
      .where(and(eq(members.workspaceId, workspaceId), eq(members.id, memberId)))
      .returning({ id: members.id });
    return deleted.length;
  }

  // The one read of another module's table (docs/architecture.md section 4, rule
  // 1): it locks the workspace row FOR NO KEY UPDATE, the same lock the last-admin
  // trigger takes, and returns only the plan. It writes nothing. Every invite
  // takes this lock first, so seat checks of one workspace run one at a time. The
  // mode does not block the KEY SHARE that member inserts take through their
  // foreign key. Returns undefined for an unknown workspace. The transaction is
  // required: a row lock outside one is released at once.
  async lockWorkspacePlan(workspaceId: WorkspaceId, tx: Transaction): Promise<string | undefined> {
    const rows = await executorOf(this.db, tx)
      .select({ plan: workspaces.plan })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for("no key update");
    return rows[0]?.plan;
  }

  // The invited member with this email, locked FOR UPDATE, or undefined. Only
  // status invited is matched, and that is on purpose: invite holds the workspace
  // lock when it calls this, and a lock on an active admin's row could deadlock
  // with a demotion of that admin (the demotion holds the member row and waits for
  // the workspace row). An invited row never needs the workspace lock. The email
  // is already trimmed and lowercase.
  async findInvitedByEmailForUpdate(
    workspaceId: WorkspaceId,
    email: string,
    tx?: Transaction,
  ): Promise<InvitedMemberRow | undefined> {
    const rows = await executorOf(this.db, tx)
      .select({
        id: members.id,
        name: members.email,
        email: members.email,
        role: members.role,
        status: members.status,
        lastActiveAt: members.lastActiveAt,
        inviteExpiresAt: members.inviteExpiresAt,
      })
      .from(members)
      .where(
        and(
          eq(members.workspaceId, workspaceId),
          eq(members.email, email),
          eq(members.status, "invited"),
        ),
      )
      .limit(1)
      .for("update");
    const row = rows[0];
    if (row === undefined || row.inviteExpiresAt === null) {
      return undefined;
    }
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: toRole(row.role),
      status: toStatus(row.status),
      lastActiveAt: row.lastActiveAt,
      inviteExpiresAt: row.inviteExpiresAt,
    };
  }

  // Accept-invite (task 3l). The one lookup keyed by the SHA-256 of an invite
  // token and not by a workspace id: the token is the credential and the workspace
  // is the answer. The hash is globally unique (partial unique index), so at most
  // one row matches. Only an invited member whose invite has not expired matches
  // (expired means invite_expires_at <= now). The join on workspaces is read-only
  // and only supplies the name (docs/architecture.md section 4, rule 1). With lock
  // the members row is locked FOR UPDATE and the workspace row is not, so the
  // workspace lock of an invite or of the last-admin trigger is never waited for.
  // After a lock wait Postgres checks the conditions again, so a token that was
  // used or replaced in the meantime matches nothing.
  async findInviteByTokenHash(
    tokenHash: string,
    now: Date,
    options: { readonly lock: boolean },
    tx?: Transaction,
  ): Promise<InviteByToken | undefined> {
    const query = executorOf(this.db, tx)
      .select({
        memberId: members.id,
        workspaceId: members.workspaceId,
        email: members.email,
        role: members.role,
        workspaceName: workspaces.name,
      })
      .from(members)
      .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(
        and(
          eq(members.inviteTokenHash, tokenHash),
          eq(members.status, "invited"),
          gt(members.inviteExpiresAt, now),
        ),
      )
      .limit(1);
    const rows = await (options.lock ? query.for("update", { of: members }) : query);
    const row = rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      memberId: row.memberId,
      workspaceId: parseWorkspaceId(row.workspaceId),
      email: row.email,
      role: toRole(row.role),
      workspaceName: row.workspaceName,
    };
  }

  // Turns an invited member into an active one: no token hash, no expiry
  // (members_invite_state), last_active_at set now (contract, Members). The
  // last-admin trigger does not act on it, because it only watches active admins.
  // Matches only status invited and returns the rows changed.
  async activateInvited(
    workspaceId: WorkspaceId,
    memberId: string,
    now: Date,
    tx?: Transaction,
  ): Promise<number> {
    const changed = await executorOf(this.db, tx)
      .update(members)
      .set({
        status: "active",
        inviteTokenHash: null,
        inviteExpiresAt: null,
        lastActiveAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(members.workspaceId, workspaceId),
          eq(members.id, memberId),
          eq(members.status, "invited"),
        ),
      )
      .returning({ id: members.id });
    return changed.length;
  }

  // The member with this email in the workspace, active or invited, with no lock.
  async findByEmail(
    workspaceId: WorkspaceId,
    email: string,
    tx?: Transaction,
  ): Promise<MemberRow | undefined> {
    const rows = await executorOf(this.db, tx)
      .select({
        id: members.id,
        name: sql<string>`coalesce(${users.name}, ${members.email})`,
        email: members.email,
        role: members.role,
        status: members.status,
        lastActiveAt: members.lastActiveAt,
      })
      .from(members)
      .leftJoin(users, and(eq(users.workspaceId, members.workspaceId), eq(users.id, members.id)))
      .where(and(eq(members.workspaceId, workspaceId), eq(members.email, email)))
      .limit(1);
    const row = rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: toRole(row.role),
      status: toStatus(row.status),
      lastActiveAt: row.lastActiveAt,
    };
  }

  // Seats in use at a given time: active members plus invites that have not
  // expired. An invite is expired when invite_expires_at is at or before now (the
  // token works only while the expiry is after now). One definition for the
  // invite check and, in Phase 4, for usage.seatsUsed.
  async countSeats(workspaceId: WorkspaceId, now: Date, tx?: Transaction): Promise<number> {
    const rows = await executorOf(this.db, tx)
      .select({ total: count() })
      .from(members)
      .where(
        and(
          eq(members.workspaceId, workspaceId),
          or(
            eq(members.status, "active"),
            and(eq(members.status, "invited"), gt(members.inviteExpiresAt, now)),
          ),
        ),
      );
    return rows[0]?.total ?? 0;
  }

  // An invited member has a token hash and an expiry and no last_active_at (the
  // members_invite_state CHECK). Only the hash of the token is stored.
  async insertInvited(
    workspaceId: WorkspaceId,
    member: NewInvitedMember,
    tx?: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx).insert(members).values({
      id: member.id,
      workspaceId,
      email: member.email,
      role: member.role,
      status: "invited",
      inviteTokenHash: member.tokenHash,
      inviteExpiresAt: member.expiresAt,
      lastActiveAt: null,
      createdAt: member.now,
      updatedAt: member.now,
    });
  }

  // Replaces the token hash and the expiry of an invited member, so the old token
  // stops working. Role and email stay. Matches only status invited and returns
  // the rows changed (0 when the member is not invited).
  async reissueInvite(
    workspaceId: WorkspaceId,
    memberId: string,
    invite: ReissuedInvite,
    tx?: Transaction,
  ): Promise<number> {
    const changed = await executorOf(this.db, tx)
      .update(members)
      .set({
        inviteTokenHash: invite.tokenHash,
        inviteExpiresAt: invite.expiresAt,
        updatedAt: invite.now,
      })
      .where(
        and(
          eq(members.workspaceId, workspaceId),
          eq(members.id, memberId),
          eq(members.status, "invited"),
        ),
      )
      .returning({ id: members.id });
    return changed.length;
  }

  // Every member of the workspace, invited ones included (same set as listPage).
  async count(workspaceId: WorkspaceId, tx?: Transaction): Promise<number> {
    const rows = await executorOf(this.db, tx)
      .select({ total: count() })
      .from(members)
      .where(eq(members.workspaceId, workspaceId));
    return rows[0]?.total ?? 0;
  }

  // An active member has no invite token and no invite expiry (the
  // members_invite_state CHECK). last_active_at is set at creation (contract,
  // Members).
  async insertActive(
    workspaceId: WorkspaceId,
    member: NewActiveMember,
    tx?: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx).insert(members).values({
      id: member.id,
      workspaceId,
      email: member.email,
      role: member.role,
      status: "active",
      lastActiveAt: member.now,
      createdAt: member.now,
      updatedAt: member.now,
    });
  }
}
