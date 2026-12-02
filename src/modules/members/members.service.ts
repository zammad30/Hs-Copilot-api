import { Injectable } from "@nestjs/common";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import type { Transaction } from "../../database/transaction.js";
import { MemberRepository } from "./members.repository.js";

export interface FirstAdmin {
  readonly memberId: string;
  readonly email: string;
}

@Injectable()
export class MembersService {
  constructor(private readonly repository: MemberRepository) {}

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
