import { Injectable } from "@nestjs/common";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import type { Transaction } from "../../database/transaction.js";
import { AgentRunRepository } from "./agent-runs.repository.js";
import type { AgentRunRecord, NewAgentRun } from "./agent-runs.repository.js";

// The thin service other modules use: the repository stays private. The routes
// (GET /agent-runs/:id) come with task 5c.
@Injectable()
export class AgentRunsService {
  constructor(private readonly repository: AgentRunRepository) {}

  // The transaction is only passed on. A classification creates its run in its own
  // transaction, so a run never exists without its classification.
  async recordRun(workspaceId: WorkspaceId, run: NewAgentRun, tx: Transaction): Promise<void> {
    await this.repository.insert(workspaceId, run, tx);
  }

  find(workspaceId: WorkspaceId, id: string): Promise<AgentRunRecord | undefined> {
    return this.repository.findById(workspaceId, id);
  }
}
