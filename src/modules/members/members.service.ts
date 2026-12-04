import { Injectable } from "@nestjs/common";
import type { Role } from "../../common/decorators/roles.decorator.js";
import { AppError, PlanLimitReachedError } from "../../common/errors/app-error.js";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import { buildListResponse, toOffset } from "../../common/http/pagination.js";
import type { PageQuery } from "../../common/http/pagination.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { isUuidV4 } from "../../common/ids/uuid.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { PLAN_IDS } from "../../common/plans/plan-id.js";
import type { PlanId } from "../../common/plans/plan-id.js";
import { hashToken } from "../../common/tokens/opaque-token.js";
import { TokenGenerator } from "../../common/tokens/token-generator.js";
import { Clock } from "../../common/time/clock.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import type { Transaction } from "../../database/transaction.js";
import { AuthService } from "../auth/auth.service.js";
import { PlanCatalog } from "../plans/plan-catalog.js";
import { MemberRepository } from "./members.repository.js";
import type { InviteByToken, MemberRow } from "./members.repository.js";
import {
  inviteResponseSchema,
  memberListResponseSchema,
  memberResponseSchema,
  toInviteResponse,
  toMemberResponse,
} from "./members.schemas.js";
import type {
  InviteMemberInput,
  InviteResponse,
  MemberListResponse,
  MemberResponse,
} from "./members.schemas.js";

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

// One error and one message for every reason a token is refused (unknown, used,
// replaced by a resend, deleted, expired), so nothing tells which case it was.
function invalidInvite(): AppError {
  return new AppError(400, "invalid_invite", "Invalid or expired invite");
}

export type AcceptedInvite = InviteByToken;

// An invite token works for 7 days (contract, Members). A resend starts the 7
// days again.
export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export interface InviteResult {
  readonly member: InviteResponse;
  // true: a new invite (201). false: the email already belonged to a member (200).
  readonly isCreated: boolean;
}

function toPlanId(value: string | undefined): PlanId {
  const planId = PLAN_IDS.find((candidate) => candidate === value);
  if (planId === undefined) {
    // The workspace row of a signed-in session exists and its plan has a CHECK,
    // so this is a bug, not a client problem (a plain error is a 500).
    throw new Error("Unknown workspace or plan in the database");
  }
  return planId;
}

@Injectable()
export class MembersService {
  constructor(
    private readonly repository: MemberRepository,
    private readonly runner: TransactionRunner,
    private readonly clock: Clock,
    private readonly auth: AuthService,
    private readonly ids: IdGenerator,
    private readonly tokens: TokenGenerator,
    private readonly plans: PlanCatalog,
  ) {}

  // The one seat definition: active members plus invites that have not expired
  // (contract, Usage rules). The invite seat check and the seatsUsed of
  // GET /workspace both call this, so the two cannot disagree. `now` is passed in
  // so the caller's clock decides what has expired.
  countSeats(workspaceId: WorkspaceId, now: Date, tx?: Transaction): Promise<number> {
    return this.repository.countSeats(workspaceId, now, tx);
  }

  // The display name of an ACTIVE member of the workspace, or undefined for an
  // unknown id, a malformed id, an invited member and a member of another
  // workspace. Used by the request_info decision, which needs an active assignee.
  // A plain read, never a lock, so it adds no lock to the caller's transaction.
  async findActiveMemberName(
    workspaceId: WorkspaceId,
    memberId: string,
    tx?: Transaction,
  ): Promise<string | undefined> {
    if (!isUuidV4(memberId)) {
      return undefined;
    }
    const found = await this.repository.findById(workspaceId, memberId, { lock: false }, tx);
    return found?.status === "active" ? found.name : undefined;
  }

  // POST /members/invite. The token, its hash, the id and the times are made
  // before the transaction, so nothing slow runs while it holds a connection. The
  // raw token goes only into the response, a repository gets the hash. In one
  // transaction: lock the workspace row (this also gives the plan), then look the
  // email up. An invited row is locked, an active member is only read (lock order
  // in docs/architecture.md, section 4, rule 2). The role of the request is used
  // only for a new email: an existing member keeps theirs (role changes use
  // PATCH). The seat check runs only when a seat would be taken: a new email or
  // an expired invite (an expired row is not counted). An active member and an
  // unexpired invite never count against the limit. Two requests for one new
  // email wait on the lock, so the second finds the first's row and acts as a
  // resend.
  async invite(actor: AuthenticatedUser, input: InviteMemberInput): Promise<InviteResult> {
    const now = this.clock.now();
    const token = this.tokens.newToken();
    const tokenHash = hashToken(token);
    const expiresAt = new Date(now.getTime() + INVITE_LIFETIME_MS);
    const newMemberId = this.ids.newId();
    const workspaceId = actor.workspaceId;

    const result = await this.runner.run(async (tx) => {
      const planId = toPlanId(await this.repository.lockWorkspacePlan(workspaceId, tx));
      const seatLimit = this.plans.get(planId).limits.seats;

      const checkSeat = async (): Promise<void> => {
        const used = await this.countSeats(workspaceId, now, tx);
        if (used >= seatLimit) {
          throw new PlanLimitReachedError("seats", seatLimit, used);
        }
      };

      const invited = await this.repository.findInvitedByEmailForUpdate(
        workspaceId,
        input.email,
        tx,
      );
      if (invited !== undefined) {
        if (invited.inviteExpiresAt.getTime() <= now.getTime()) {
          await checkSeat();
        }
        const changed = await this.repository.reissueInvite(
          workspaceId,
          invited.id,
          { tokenHash, expiresAt, now },
          tx,
        );
        if (changed !== 1) {
          throw new Error("The invited member disappeared while it was locked");
        }
        return { member: toInviteResponse(invited, token), isCreated: false };
      }

      const existing = await this.repository.findByEmail(workspaceId, input.email, tx);
      if (existing !== undefined) {
        if (existing.status !== "active") {
          throw new Error("An invited member appeared while the workspace was locked");
        }
        return { member: toInviteResponse(existing), isCreated: false };
      }

      await checkSeat();
      await this.repository.insertInvited(
        workspaceId,
        {
          id: newMemberId,
          email: input.email,
          role: input.role,
          tokenHash,
          expiresAt,
          now,
        },
        tx,
      );
      const created: MemberRow = {
        id: newMemberId,
        name: input.email,
        email: input.email,
        role: input.role,
        status: "invited",
        lastActiveAt: null,
      };
      return { member: toInviteResponse(created, token), isCreated: true };
    });
    return { member: inviteResponseSchema.parse(result.member), isCreated: result.isCreated };
  }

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

  // Accept-invite, step 1: an unlocked check, so a token that is unknown, used,
  // replaced, deleted or expired is refused before the caller hashes a password.
  // It is only an optimization: activateInvite checks again under the lock.
  async assertInviteUsable(token: string, now: Date): Promise<void> {
    const found = await this.repository.findInviteByTokenHash(hashToken(token), now, {
      lock: false,
    });
    if (found === undefined) {
      throw invalidInvite();
    }
  }

  // Accept-invite, step 2, inside the caller's transaction: locks the member row
  // FOR UPDATE (never the workspace row, docs/architecture.md section 4, rule 2),
  // checks the token again, and makes the member active. Two accepts of one token,
  // or an accept and a resend or a removal, queue on that row, and the one that
  // waits finds no matching row afterwards. The raw token never reaches the
  // repository, only its hash.
  async activateInvite(token: string, now: Date, tx: Transaction): Promise<AcceptedInvite> {
    const invite = await this.repository.findInviteByTokenHash(
      hashToken(token),
      now,
      { lock: true },
      tx,
    );
    if (invite === undefined) {
      throw invalidInvite();
    }
    const changed = await this.repository.activateInvited(
      invite.workspaceId,
      invite.memberId,
      now,
      tx,
    );
    if (changed !== 1) {
      throw new Error("The invited member disappeared while it was locked");
    }
    return invite;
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
