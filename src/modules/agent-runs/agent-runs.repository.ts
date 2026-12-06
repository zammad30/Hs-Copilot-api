import { Inject, Injectable } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AGENT_STEP_STATES } from "../../common/classification/classification-constants.js";
import type { AgentRunStep } from "../../common/classification/classification-constants.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { agentRuns } from "../../database/schema/agent-runs.table.js";
import { executorOf } from "../../database/transaction.js";
import type { Transaction } from "../../database/transaction.js";

// The stored jsonb is read through these schemas, so a row that does not match
// the contract shape fails loudly instead of reaching a response.
const stepSchema = z.object({
  id: z.string(),
  title: z.string(),
  detail: z.string(),
  state: z.enum(AGENT_STEP_STATES),
});
const questionSchema = z.object({
  text: z.string(),
  options: z.array(z.object({ label: z.string(), hint: z.string() })),
});
const errorSchema = z.object({
  code: z.enum(["ai_service_unavailable", "ai_service_timeout", "internal_error"]),
  message: z.string(),
});

export interface AgentRunRecord {
  readonly id: string;
  readonly classificationId: string;
  readonly steps: AgentRunStep[];
  readonly question: z.infer<typeof questionSchema> | null;
  readonly error: z.infer<typeof errorSchema> | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewAgentRun {
  readonly id: string;
  readonly classificationId: string;
  readonly steps: readonly AgentRunStep[];
  readonly now: Date;
}

// Owner of the agent_runs table. Phase 5 writes completed runs only, with no
// question and no error.
@Injectable()
export class AgentRunRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  // The workspace id comes first. The classification must already be in the same
  // transaction, because of the composite foreign key.
  async insert(workspaceId: WorkspaceId, run: NewAgentRun, tx?: Transaction): Promise<void> {
    await executorOf(this.db, tx)
      .insert(agentRuns)
      .values({
        id: run.id,
        workspaceId,
        classificationId: run.classificationId,
        steps: [...run.steps],
        question: null,
        error: null,
        createdAt: run.now,
        updatedAt: run.now,
      });
  }

  // One multi-row statement for a batch. The classifications must already be in the
  // same transaction.
  async insertMany(
    workspaceId: WorkspaceId,
    runs: readonly NewAgentRun[],
    tx?: Transaction,
  ): Promise<void> {
    if (runs.length === 0) {
      return;
    }
    await executorOf(this.db, tx)
      .insert(agentRuns)
      .values(
        runs.map((run) => ({
          id: run.id,
          workspaceId,
          classificationId: run.classificationId,
          steps: [...run.steps],
          question: null,
          error: null,
          createdAt: run.now,
          updatedAt: run.now,
        })),
      );
  }

  // Marks the run of a classification as done with the steps the engine reported.
  async completeByClassification(
    workspaceId: WorkspaceId,
    classificationId: string,
    steps: readonly AgentRunStep[],
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx)
      .update(agentRuns)
      .set({ steps: [...steps], updatedAt: now })
      .where(
        and(
          eq(agentRuns.workspaceId, workspaceId),
          eq(agentRuns.classificationId, classificationId),
        ),
      );
  }

  async findById(
    workspaceId: WorkspaceId,
    id: string,
    tx?: Transaction,
  ): Promise<AgentRunRecord | undefined> {
    const rows = await executorOf(this.db, tx)
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.workspaceId, workspaceId), eq(agentRuns.id, id)))
      .limit(1);
    const row = rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      id: row.id,
      classificationId: row.classificationId,
      steps: z.array(stepSchema).parse(row.steps),
      question: row.question === null ? null : questionSchema.parse(row.question),
      error: row.error === null ? null : errorSchema.parse(row.error),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
