import type { Database } from "./database.tokens.js";

interface TransactionState {
  readonly executor: Database;
  isActive: boolean;
}

const STATES = new WeakMap<Transaction, TransactionState>();

// The handle a service passes from TransactionRunner.run to repository methods.
// It has no members: a service cannot reach Drizzle or the schema through it.
// Only repositories (through executorOf) and TransactionRunner (through
// openTransaction and closeTransaction) read the state kept in STATES.
export class Transaction {
  // Makes the type nominal, so a plain object cannot stand in for a Transaction.
  declare private readonly nominal: never;
}

export function openTransaction(executor: Database): Transaction {
  const transaction = new Transaction();
  STATES.set(transaction, { executor, isActive: true });
  return transaction;
}

export function closeTransaction(transaction: Transaction): void {
  const state = STATES.get(transaction);
  if (state !== undefined) {
    state.isActive = false;
  }
}

// Repositories call this with their own handle and the optional transaction.
// Without a transaction the plain handle is used. A transaction that already
// ended (or was not opened by TransactionRunner) is a bug, so it throws.
export function executorOf(db: Database, transaction?: Transaction): Database {
  if (transaction === undefined) {
    return db;
  }
  const state = STATES.get(transaction);
  if (state === undefined || !state.isActive) {
    throw new Error("Transaction is not active: it has ended or was not opened by run()");
  }
  return state.executor;
}
