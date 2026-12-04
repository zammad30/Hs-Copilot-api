import { randomUUID } from "node:crypto";
import type { TestDatabase } from "./test-database.js";

export interface ClassificationRowOptions {
  workspaceId: string;
  id?: string;
  description?: string;
  jurisdiction?: string;
  status?: string;
  suggestedCode?: string;
  finalCode?: string | null;
  overridden?: boolean;
  confidence?: number;
  createdAt?: Date;
  updatedAt?: Date;
  createdBy?: string;
  // Adds one audit entry and one completed run, like a created record has.
  withChildren?: boolean;
}

export interface InsertedClassification {
  readonly id: string;
  readonly runId: string | undefined;
}

// Inserts a classification straight into the table, with the values a test needs
// to control (times, status, codes). The jsonb columns keep their empty defaults.
export async function insertClassification(
  database: TestDatabase,
  options: ClassificationRowOptions,
): Promise<InsertedClassification> {
  const id = options.id ?? randomUUID();
  const createdAt = options.createdAt ?? new Date();
  await database.pool.query(
    `INSERT INTO classifications
       (id, workspace_id, description, jurisdiction, status, suggested_code, final_code,
        overridden, confidence, created_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id,
      options.workspaceId,
      options.description ?? "Wireless headphones",
      options.jurisdiction ?? "US_HTS",
      options.status ?? "needs_review",
      options.suggestedCode ?? "8518300000",
      options.finalCode ?? null,
      options.overridden ?? false,
      (options.confidence ?? 88.5).toFixed(1),
      options.createdBy ?? "Mina Lee",
      createdAt,
      options.updatedAt ?? createdAt,
    ],
  );
  if (options.withChildren !== true) {
    return { id, runId: undefined };
  }
  const runId = randomUUID();
  await database.pool.query(
    `INSERT INTO classification_audit_entries (workspace_id, classification_id, at, actor, action, detail)
     VALUES ($1, $2, $3, 'Mina Lee', 'created', 'Classification created')`,
    [options.workspaceId, id, createdAt],
  );
  await database.pool.query(
    `INSERT INTO agent_runs (id, workspace_id, classification_id, steps, created_at, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $5)`,
    [
      runId,
      options.workspaceId,
      id,
      JSON.stringify([
        { id: "extract", title: "Extract product attributes", detail: "d", state: "done" },
      ]),
      createdAt,
    ],
  );
  return { id, runId };
}
