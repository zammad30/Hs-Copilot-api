import { Inject, Injectable } from "@nestjs/common";
import { and, count, eq, sql } from "drizzle-orm";
import { ROLES } from "../../common/decorators/roles.decorator.js";
import type { Role } from "../../common/decorators/roles.decorator.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { members } from "../../database/schema/members.table.js";
import { users } from "../../database/schema/users.table.js";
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
