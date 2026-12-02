import { Inject, Injectable } from "@nestjs/common";
import type { Role } from "../../common/decorators/roles.decorator.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { members } from "../../database/schema/members.table.js";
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

// Owner of the members table. Only what sign-up needs for now.
@Injectable()
export class MemberRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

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
