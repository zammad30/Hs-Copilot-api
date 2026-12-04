import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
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

// The columns GET /workspace needs. The plan and the destination are plain text
// here: the service checks them against the closed lists.
export interface WorkspaceRow {
  readonly id: string;
  readonly name: string;
  readonly defaultJurisdiction: string;
  readonly plan: string;
}

// Owner of the workspaces table.
@Injectable()
export class WorkspaceRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  // The workspace id is the key, so this is always the signed-in session's own
  // workspace. A plain read: no lock, no write.
  async findById(workspaceId: WorkspaceId, tx?: Transaction): Promise<WorkspaceRow | undefined> {
    const rows = await executorOf(this.db, tx)
      .select({
        id: workspaces.id,
        name: workspaces.name,
        defaultJurisdiction: workspaces.defaultJurisdiction,
        plan: workspaces.plan,
      })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    return rows[0];
  }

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
