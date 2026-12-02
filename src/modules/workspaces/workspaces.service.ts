import { Injectable } from "@nestjs/common";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import type { Transaction } from "../../database/transaction.js";
import { WorkspaceRepository } from "./workspaces.repository.js";

// A new workspace starts on the free plan with United States as the default
// destination (contract, Auth and sessions).
export const NEW_WORKSPACE_PLAN = "free";
export const NEW_WORKSPACE_JURISDICTION = "US_HTS";

@Injectable()
export class WorkspacesService {
  constructor(private readonly repository: WorkspaceRepository) {}

  // The name is already final. The transaction is only passed on.
  async createFree(
    workspaceId: WorkspaceId,
    name: string,
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    await this.repository.insert(
      workspaceId,
      {
        name,
        defaultJurisdiction: NEW_WORKSPACE_JURISDICTION,
        plan: NEW_WORKSPACE_PLAN,
        createdAt: now,
      },
      tx,
    );
  }
}
