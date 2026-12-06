import { Inject, Injectable } from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { JURISDICTIONS } from "../../common/jurisdictions/jurisdiction.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { batches } from "../../database/schema/batches.table.js";
import { executorOf } from "../../database/transaction.js";
import type { Transaction } from "../../database/transaction.js";

export interface NewBatch {
  readonly id: string;
  readonly filename: string;
  readonly jurisdiction: Jurisdiction;
  readonly total: number;
  readonly createdBy: string;
  readonly now: Date;
}

export interface BatchRow {
  readonly id: string;
  readonly filename: string;
  readonly jurisdiction: Jurisdiction;
  readonly total: number;
  readonly classified: number;
  readonly failed: number;
  readonly isPaused: boolean;
  readonly startedAt: Date;
}

function toJurisdiction(value: string): Jurisdiction {
  const jurisdiction = JURISDICTIONS.find((candidate) => candidate === value);
  if (jurisdiction === undefined) {
    // The table has a CHECK, so this is a bug, not a client problem.
    throw new Error("Unknown destination in the database");
  }
  return jurisdiction;
}

function toBatchRow(row: typeof batches.$inferSelect): BatchRow {
  return {
    id: row.id,
    filename: row.filename,
    jurisdiction: toJurisdiction(row.jurisdiction),
    total: row.total,
    classified: row.classified,
    failed: row.failed,
    isPaused: row.isPaused,
    startedAt: row.startedAt,
  };
}

// Owner of the batches table (docs/architecture.md, section 4, rule 7). Every method
// takes the workspace id first.
@Injectable()
export class BatchRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async insert(workspaceId: WorkspaceId, batch: NewBatch, tx?: Transaction): Promise<void> {
    await executorOf(this.db, tx).insert(batches).values({
      id: batch.id,
      workspaceId,
      filename: batch.filename,
      jurisdiction: batch.jurisdiction,
      total: batch.total,
      createdBy: batch.createdBy,
      startedAt: batch.now,
      updatedAt: batch.now,
    });
  }

  // An unknown id and another workspace's id are the same undefined.
  async findById(
    workspaceId: WorkspaceId,
    id: string,
    tx?: Transaction,
  ): Promise<BatchRow | undefined> {
    const rows = await executorOf(this.db, tx)
      .select()
      .from(batches)
      .where(and(eq(batches.workspaceId, workspaceId), eq(batches.id, id)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? undefined : toBatchRow(row);
  }

  // The batch row locked FOR UPDATE. With skipLocked a batch that another request
  // holds is returned as undefined, like a missing one (the processor then does
  // nothing). Without it the call waits for the holder, which is a chunk of the
  // processor at most.
  async lock(
    workspaceId: WorkspaceId,
    id: string,
    options: { readonly skipLocked: boolean },
    tx: Transaction,
  ): Promise<BatchRow | undefined> {
    const query = executorOf(this.db, tx)
      .select()
      .from(batches)
      .where(and(eq(batches.workspaceId, workspaceId), eq(batches.id, id)))
      .limit(1);
    const rows = await query.for("update", options.skipLocked ? { skipLocked: true } : {});
    const row = rows[0];
    return row === undefined ? undefined : toBatchRow(row);
  }

  async addClassified(
    workspaceId: WorkspaceId,
    id: string,
    amount: number,
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx)
      .update(batches)
      .set({ classified: sql`${batches.classified} + ${amount}`, updatedAt: now })
      .where(and(eq(batches.workspaceId, workspaceId), eq(batches.id, id)));
  }

  async setPaused(
    workspaceId: WorkspaceId,
    id: string,
    isPaused: boolean,
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx)
      .update(batches)
      .set({ isPaused, updatedAt: now })
      .where(and(eq(batches.workspaceId, workspaceId), eq(batches.id, id)));
  }

  // The cleanup: batches of the workspace that no classification points at any more
  // (every row deleted or expired and removed), at most `limit`, skipping locked
  // rows. The ids are picked once as a materialized CTE.
  async deleteEmpty(workspaceId: WorkspaceId, limit: number, tx?: Transaction): Promise<number> {
    const result = await executorOf(this.db, tx).execute<{ removed: number }>(sql`
      with empty as materialized (
        select b.id from batches b
        where b.workspace_id = ${workspaceId}
          and not exists (
            select 1 from classifications c
            where c.workspace_id = b.workspace_id and c.batch_id = b.id
          )
        order by b.started_at
        limit ${limit}
        for update of b skip locked
      ), deleted as (
        delete from batches
        where workspace_id = ${workspaceId} and id = any(array(select id from empty))
        returning id
      )
      select count(*)::int as removed from deleted`);
    return result.rows[0]?.removed ?? 0;
  }
}
