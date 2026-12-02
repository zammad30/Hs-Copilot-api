import { Injectable } from "@nestjs/common";
import type { Role } from "../../common/decorators/roles.decorator.js";
import { AppError } from "../../common/errors/app-error.js";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import { buildListResponse, toOffset } from "../../common/http/pagination.js";
import type { PageQuery } from "../../common/http/pagination.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { isUuidV4 } from "../../common/ids/uuid.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { Clock } from "../../common/time/clock.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import type { Transaction } from "../../database/transaction.js";
import { AuthService } from "../auth/auth.service.js";
import { MemberRepository } from "./members.repository.js";
import {
  memberListResponseSchema,
  memberResponseSchema,
  toMemberResponse,
} from "./members.schemas.js";
import type { MemberListResponse, MemberResponse } from "./members.schemas.js";

export interface FirstAdmin {
  readonly memberId: string;
  readonly email: string;
}

// Checked in the service and not in a pipe: Nest resolves a @Param pipe before
// the @Body schema, which would put the 404 of a malformed id before the 422 of
// a bad body (the contract wants 422 first). An id that cannot be one of ours is
// the same 404 as an unknown id.
function requireWellFormedId(memberId: string): void {
  if (!isUuidV4(memberId)) {
    throw new AppError(404, "not_found", "Resource not found");
  }
}

@Injectable()
export class MembersService {
  constructor(
    private readonly repository: MemberRepository,
    private readonly runner: TransactionRunner,
    private readonly clock: Clock,
    private readonly auth: AuthService,
  ) {}

  // PATCH /members/:id. Self first, before any query: the id of the signed-in
  // user always exists, and the contract gives cannot_modify_self for every PATCH
  // on your own id, also with the same role and also for the only admin. The row
  // is locked for the read and the write, so nothing changes it in between. The
  // same role is a success without a write. The last-admin trigger decides when
  // two admins act on each other at the same moment (HS001). The catch is outside
  // run(), so the rollback is finished before the error is mapped.
  async changeRole(
    actor: AuthenticatedUser,
    memberId: string,
    role: Role,
  ): Promise<MemberResponse> {
    requireWellFormedId(memberId);
    if (memberId === actor.userId) {
      throw new AppError(409, "cannot_modify_self", "You cannot change your own role");
    }
    try {
      const member = await this.runner.run(async (tx) => {
        const current = await this.repository.findById(
          actor.workspaceId,
          memberId,
          { lock: true },
          tx,
        );
        if (current === undefined) {
          throw new AppError(404, "not_found", "Resource not found");
        }
        if (current.role === role) {
          return current;
        }
        await this.repository.updateRole(actor.workspaceId, memberId, role, this.clock.now(), tx);
        return { ...current, role };
      });
      return memberResponseSchema.parse(toMemberResponse(member));
    } catch (error) {
      if (readDatabaseErrorCode(error) === "HS001") {
        throw new AppError(409, "last_admin", "The workspace needs at least one admin");
      }
      throw error;
    }
  }

  // DELETE /members/:id. Same order of checks as changeRole. One transaction: an
  // active member's user row goes first (its sessions go with it by cascade),
  // then the member row, because users has a foreign key to members without
  // cascade. An invited member has no user row, only the invite row is deleted.
  // If the member delete fails (the last-admin trigger, HS001), the whole
  // transaction rolls back and the user and the sessions stay. The catch is
  // outside run(), so the rollback is finished before the error is mapped. No
  // password hashing or other slow work runs inside the transaction.
  async remove(workspaceId: WorkspaceId, currentUserId: string, memberId: string): Promise<void> {
    requireWellFormedId(memberId);
    if (memberId === currentUserId) {
      throw new AppError(409, "cannot_modify_self", "You cannot remove yourself");
    }
    try {
      await this.runner.run(async (tx) => {
        const current = await this.repository.findById(workspaceId, memberId, { lock: true }, tx);
        if (current === undefined) {
          throw new AppError(404, "not_found", "Resource not found");
        }
        if (current.status === "active") {
          await this.auth.deleteUserAndSessions(workspaceId, memberId, tx);
        }
        const deleted = await this.repository.deleteById(workspaceId, memberId, tx);
        if (deleted === 0) {
          // Removed by someone else between the lock and the delete: cannot
          // happen while the row is locked, kept so the answer is still right.
          throw new AppError(404, "not_found", "Resource not found");
        }
      });
    } catch (error) {
      if (readDatabaseErrorCode(error) === "HS001") {
        throw new AppError(409, "last_admin", "The workspace needs at least one admin");
      }
      throw error;
    }
  }

  // GET /members. Count first: a page past the end (or one whose offset is too
  // large to be a number) is an empty page and never reaches the database. The
  // count and the page are two statements, so a member added between them can
  // make the total one off for that response, which is accepted for a list this
  // small.
  async list(workspaceId: WorkspaceId, query: PageQuery): Promise<MemberListResponse> {
    const total = await this.repository.count(workspaceId);
    const offset = toOffset(query.page, query.pageSize);
    const rows =
      offset === undefined || offset >= total
        ? []
        : await this.repository.listPage(workspaceId, { limit: query.pageSize, offset });
    return memberListResponseSchema.parse(
      buildListResponse(rows.map(toMemberResponse), total, query),
    );
  }

  // The first member of a new workspace is an active admin who has just been
  // active. The transaction is only passed on.
  async createFirstAdmin(
    workspaceId: WorkspaceId,
    admin: FirstAdmin,
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    await this.repository.insertActive(
      workspaceId,
      { id: admin.memberId, email: admin.email, role: "admin", now },
      tx,
    );
  }
}
