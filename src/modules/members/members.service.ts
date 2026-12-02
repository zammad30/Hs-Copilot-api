import { Injectable } from "@nestjs/common";
import { buildListResponse, toOffset } from "../../common/http/pagination.js";
import type { PageQuery } from "../../common/http/pagination.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import type { Transaction } from "../../database/transaction.js";
import { MemberRepository } from "./members.repository.js";
import { memberListResponseSchema, toMemberResponse } from "./members.schemas.js";
import type { MemberListResponse } from "./members.schemas.js";

export interface FirstAdmin {
  readonly memberId: string;
  readonly email: string;
}

@Injectable()
export class MembersService {
  constructor(private readonly repository: MemberRepository) {}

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
