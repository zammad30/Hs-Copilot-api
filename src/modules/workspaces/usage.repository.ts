import { Inject, Injectable } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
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
// Read only for now: the atomic increment comes with the first endpoint that
// creates something (Phase 5).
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
}
