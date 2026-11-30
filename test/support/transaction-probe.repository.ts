import { sql } from "drizzle-orm";
import type { Database } from "../../src/database/database.tokens.js";
import { workspaces } from "../../src/database/schema/workspaces.table.js";
import { executorOf } from "../../src/database/transaction.js";
import type { Transaction } from "../../src/database/transaction.js";

// Test-only repository that shows the pattern: the optional transaction is the
// last parameter, and executorOf picks the plain handle or the transaction's.
// Real repositories keep workspaceId as a required parameter before it.
export class TransactionProbeRepository {
  constructor(private readonly db: Database) {}

  async insertWorkspace(id: string, name: string, transaction?: Transaction): Promise<void> {
    await executorOf(this.db, transaction).insert(workspaces).values({ id, name });
  }

  async countWorkspaces(transaction?: Transaction): Promise<number> {
    const rows = await executorOf(this.db, transaction)
      .select({ count: sql<number>`count(*)::int` })
      .from(workspaces);
    return rows[0]?.count ?? 0;
  }
}
