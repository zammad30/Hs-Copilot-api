import { Inject, Injectable } from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { usageCounters } from "../../database/schema/usage-counters.table.js";
import { executorOf } from "../../database/transaction.js";
import type { Transaction } from "../../database/transaction.js";

export interface UsageCounts {
  readonly classificationsUsed: number;
  readonly batchUploadsUsed: number;
}

const NO_USAGE: UsageCounts = { classificationsUsed: 0, batchUploadsUsed: 0 };

// Owner of the usage_counters table (docs/architecture.md, section 4, rule 7).
// The two write methods are each one statement and are meant to run inside the
// transaction of the creation they count, so the counter and the record stand or
// fall together (contract, Limit errors).
@Injectable()
export class UsageRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  // The counts of one period. A period without a row has used nothing yet.
  async read(workspaceId: WorkspaceId, periodKey: string, tx?: Transaction): Promise<UsageCounts> {
    const rows = await executorOf(this.db, tx)
      .select({
        classificationsUsed: usageCounters.classificationsUsed,
        batchUploadsUsed: usageCounters.batchUploadsUsed,
      })
      .from(usageCounters)
      .where(
        and(eq(usageCounters.workspaceId, workspaceId), eq(usageCounters.periodKey, periodKey)),
      )
      .limit(1);
    return rows[0] ?? NO_USAGE;
  }

  // Adds `amount` to the classification counter of one period only when the
  // result stays at or below `limit`, in one atomic statement: the upsert locks
  // the row, a second request waits for it and then judges the committed value,
  // so two requests can never both pass the last unit. Returns the new count, or
  // undefined when the limit would be passed (nothing changes). The caller makes
  // sure `amount` is at most `limit`, because the first insert of a period has no
  // condition to judge.
  async addClassificationsWithin(
    workspaceId: WorkspaceId,
    periodKey: string,
    amount: number,
    limit: number,
    tx: Transaction,
  ): Promise<number | undefined> {
    const rows = await executorOf(this.db, tx)
      .insert(usageCounters)
      .values({ workspaceId, periodKey, classificationsUsed: amount })
      .onConflictDoUpdate({
        target: [usageCounters.workspaceId, usageCounters.periodKey],
        set: { classificationsUsed: sql`${usageCounters.classificationsUsed} + ${amount}` },
        setWhere: sql`${usageCounters.classificationsUsed} + ${amount} <= ${limit}`,
      })
      .returning({ used: usageCounters.classificationsUsed });
    return rows[0]?.used;
  }

  // Adds `amount` to the classification counter of one period with no condition
  // (the period that the plan does not judge). Same upsert, same row lock.
  async addClassifications(
    workspaceId: WorkspaceId,
    periodKey: string,
    amount: number,
    tx: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx)
      .insert(usageCounters)
      .values({ workspaceId, periodKey, classificationsUsed: amount })
      .onConflictDoUpdate({
        target: [usageCounters.workspaceId, usageCounters.periodKey],
        set: { classificationsUsed: sql`${usageCounters.classificationsUsed} + ${amount}` },
      });
  }

  // A batch upload counts `rows` classifications and one upload in one period
  // row, in one atomic statement (the same lock as above). A limit that is given
  // is judged on the result: the classification limit for the row of the plan's
  // classification period, the upload limit for the month row. A period without a
  // limit is added with no condition. Returns false when a judged limit would be
  // passed (nothing changes). The caller makes sure the first insert of a period
  // is within the given limits, because an insert has no condition to judge.
  async addBatch(
    workspaceId: WorkspaceId,
    periodKey: string,
    rows: number,
    limits: { readonly classifications?: number; readonly uploads?: number },
    tx: Transaction,
  ): Promise<boolean> {
    const conditions = [];
    if (limits.classifications !== undefined) {
      conditions.push(
        sql`${usageCounters.classificationsUsed} + ${rows} <= ${limits.classifications}`,
      );
    }
    if (limits.uploads !== undefined) {
      conditions.push(sql`${usageCounters.batchUploadsUsed} + 1 <= ${limits.uploads}`);
    }
    const setWhere = conditions.length === 0 ? undefined : sql.join(conditions, sql` and `);
    const result = await executorOf(this.db, tx)
      .insert(usageCounters)
      .values({ workspaceId, periodKey, classificationsUsed: rows, batchUploadsUsed: 1 })
      .onConflictDoUpdate({
        target: [usageCounters.workspaceId, usageCounters.periodKey],
        set: {
          classificationsUsed: sql`${usageCounters.classificationsUsed} + ${rows}`,
          batchUploadsUsed: sql`${usageCounters.batchUploadsUsed} + 1`,
        },
        ...(setWhere === undefined ? {} : { setWhere }),
      })
      .returning({ used: usageCounters.classificationsUsed });
    return result.length > 0;
  }
}
