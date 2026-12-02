import { Inject, Injectable } from "@nestjs/common";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import type { PlanId } from "../../common/plans/plan-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { workspaces } from "../../database/schema/workspaces.table.js";
import { executorOf } from "../../database/transaction.js";
import type { Transaction } from "../../database/transaction.js";

export interface NewWorkspace {
  readonly name: string;
  readonly defaultJurisdiction: string;
  readonly plan: PlanId;
  readonly createdAt: Date;
}

// Owner of the workspaces table. Only what sign-up needs for now.
@Injectable()
export class WorkspaceRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  // The workspace id is the primary key of the row it creates. updated_at starts
  // equal to created_at, so the time comes from the Clock and not the database.
  async insert(workspaceId: WorkspaceId, workspace: NewWorkspace, tx?: Transaction): Promise<void> {
    await executorOf(this.db, tx).insert(workspaces).values({
      id: workspaceId,
      name: workspace.name,
      defaultJurisdiction: workspace.defaultJurisdiction,
      plan: workspace.plan,
      createdAt: workspace.createdAt,
      updatedAt: workspace.createdAt,
    });
  }
}
