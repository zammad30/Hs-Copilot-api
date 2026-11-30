import { AsyncLocalStorage } from "node:async_hooks";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool, PoolClient } from "pg";
import { readErrorCode } from "../common/errors/error-code.js";
import { DATABASE_POOL } from "./database.tokens.js";
import { closeTransaction, openTransaction } from "./transaction.js";
import type { Transaction } from "./transaction.js";

// Runs work in one database transaction on one pooled connection.
//
// BEGIN and COMMIT are written here, not delegated to Drizzle's transaction():
// that helper never releases the connection when BEGIN fails, loses the original
// error when ROLLBACK fails, and puts a broken connection back into the pool.
//
// No retry: a blind retry of a write is not safe (docs/decisions.md).
// Do not hash passwords or call slow services inside work. The transaction holds
// one connection of a small pool for as long as work runs.
@Injectable()
export class TransactionRunner {
  private readonly logger = new Logger(TransactionRunner.name);
  // Only used to detect run() inside run(). Repositories never read it.
  private readonly activeRun = new AsyncLocalStorage<true>();

  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool) {}

  async run<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    if (this.activeRun.getStore() === true) {
      // Without this check the inner call would silently open a second,
      // independent transaction on another connection.
      throw new Error(
        "Nested transaction: pass the Transaction to the repository instead of calling run again",
      );
    }

    const client = await this.pool.connect();
    let shouldDiscard = false;
    // While a client is checked out the pool has no error listener on it. An
    // error between two queries would otherwise crash the process.
    const onClientError = (error: Error): void => {
      shouldDiscard = true;
      this.logger.warn(
        `Database client error during a transaction (${readErrorCode(error) ?? "no code"})`,
      );
    };
    client.on("error", onClientError);

    try {
      try {
        await client.query("BEGIN");
      } catch (error) {
        shouldDiscard = true;
        throw error;
      }

      const transaction = openTransaction(drizzle({ client }));
      try {
        const result = await this.activeRun.run(true, () => work(transaction));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        if (await this.hasRollbackFailed(client)) {
          shouldDiscard = true;
        }
        throw error;
      } finally {
        closeTransaction(transaction);
      }
    } finally {
      client.removeListener("error", onClientError);
      // true makes the pool discard the client instead of reusing it.
      client.release(shouldDiscard);
    }
  }

  private async hasRollbackFailed(client: PoolClient): Promise<boolean> {
    try {
      await client.query("ROLLBACK");
      return false;
    } catch (error) {
      // The original error is the one the caller needs. This one is only logged.
      this.logger.warn(`Rollback failed (${readErrorCode(error) ?? "no code"})`);
      return true;
    }
  }
}
