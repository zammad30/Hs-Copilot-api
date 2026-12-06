import { Inject, Injectable } from "@nestjs/common";
import { and, asc, count, desc, eq, gt, ilike, inArray, like, lt, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  AUDIT_ACTIONS,
  CLASSIFICATION_STATUSES,
} from "../../common/classification/classification-constants.js";
import type {
  AuditAction,
  ClassificationStatus,
  PathLevel,
} from "../../common/classification/classification-constants.js";
import { JURISDICTIONS } from "../../common/jurisdictions/jurisdiction.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { agentRuns } from "../../database/schema/agent-runs.table.js";
import { classificationAuditEntries } from "../../database/schema/classification-audit-entries.table.js";
import { classifications } from "../../database/schema/classifications.table.js";
import { executorOf } from "../../database/transaction.js";
import type { Transaction } from "../../database/transaction.js";
import type { DecisionState } from "./decision-rules.js";

// The stored jsonb is read through these schemas, so a row that does not match
// the contract shape fails loudly instead of reaching a response. Codes in
// candidates are digits only, the API formats them.
const pathLevelSchema = z.object({
  level: z.enum(["chapter", "heading", "subheading", "national"]),
  code: z.string(),
  title: z.string(),
  isSample: z.boolean().optional(),
});
const pathSchema = z.array(pathLevelSchema);
const candidateSchema = z.object({
  code: z.string(),
  title: z.string(),
  confidence: z.number(),
  reasoning: z.array(z.object({ title: z.string(), body: z.string() })),
});
const evidenceSchema = z.object({
  kind: z.enum(["tariff_text", "ruling"]),
  title: z.string(),
  reference: z.string(),
  excerpt: z.string(),
  sourceUrl: z.string().optional(),
  isSample: z.boolean().optional(),
});

export type StoredCandidate = z.infer<typeof candidateSchema>;
export type StoredEvidence = z.infer<typeof evidenceSchema>;

export interface NewClassification {
  readonly id: string;
  readonly description: string;
  readonly sku?: string | undefined;
  readonly material?: string | undefined;
  readonly intendedUse?: string | undefined;
  readonly origin?: string | undefined;
  readonly jurisdiction: Jurisdiction;
  // Digits only, or '' while a run works.
  readonly suggestedCode: string;
  readonly confidence: number;
  readonly status: ClassificationStatus;
  readonly candidates: readonly StoredCandidate[];
  readonly evidence: readonly StoredEvidence[];
  readonly path: readonly PathLevel[] | null;
  readonly model: { readonly version: string; readonly isSample: boolean } | null;
  readonly createdBy: string;
  readonly now: Date;
  // Set only for a row made by a batch upload.
  readonly batchId?: string | undefined;
  readonly batchRow?: number | undefined;
}

export interface ClassificationRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly description: string;
  readonly sku: string | null;
  readonly material: string | null;
  readonly intendedUse: string | null;
  readonly origin: string | null;
  readonly jurisdiction: Jurisdiction;
  readonly suggestedCode: string;
  readonly finalCode: string | null;
  readonly overridden: boolean;
  readonly confidence: number;
  readonly status: ClassificationStatus;
  readonly candidates: StoredCandidate[];
  readonly evidence: StoredEvidence[];
  readonly path: PathLevel[] | null;
  readonly model: { readonly version: string; readonly isSample: boolean } | null;
  readonly createdBy: string;
  // The undo snapshot, or null when there is nothing to undo.
  readonly snapshot: DecisionState | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  // The id of the run of this classification (a read-only join on agent_runs,
  // owned by a lower module), or null when it has none.
  readonly agentRunId: string | null;
}

export interface NewAuditEntry {
  readonly id: string;
  readonly classificationId: string;
  readonly at: Date;
  readonly actor: string;
  readonly action: AuditAction;
  readonly detail: string;
}

export interface StoredAuditEntry {
  readonly id: string;
  readonly at: Date;
  readonly actor: string;
  readonly action: AuditAction;
  readonly detail: string;
}

// A placeholder row of a batch that waits for its result.
export interface PendingBatchRowData {
  readonly id: string;
  readonly description: string;
  readonly material: string | null;
  readonly jurisdiction: Jurisdiction;
}

// What a finished run writes into its record.
export interface CompletedValues {
  readonly suggestedCode: string;
  readonly confidence: number;
  // Stored as jsonb. The engine's own types are readonly, so they are not narrowed here.
  readonly candidates: readonly object[];
  readonly evidence: readonly object[];
  readonly path: readonly PathLevel[];
  readonly model: { readonly version: string; readonly isSample: boolean };
}

export interface FindOptions {
  // Locks the row FOR UPDATE OF classifications, inside a transaction.
  readonly lock?: boolean;
  // Only a record created after this instant (the expiry cutoff of the caller's
  // plan): an expired record is not found, as for any other reader.
  readonly createdAfter?: Date;
}

function toStatus(value: string): ClassificationStatus {
  const status = CLASSIFICATION_STATUSES.find((candidate) => candidate === value);
  if (status === undefined) {
    // The table has a CHECK, so this is a bug, not a client problem.
    throw new Error("Unknown classification status in the database");
  }
  return status;
}

function toJurisdiction(value: string): Jurisdiction {
  const jurisdiction = JURISDICTIONS.find((candidate) => candidate === value);
  if (jurisdiction === undefined) {
    throw new Error("Unknown destination in the database");
  }
  return jurisdiction;
}

function toAuditAction(value: string): AuditAction {
  const action = AUDIT_ACTIONS.find((candidate) => candidate === value);
  if (action === undefined) {
    throw new Error("Unknown audit action in the database");
  }
  return action;
}

// What a list asks for. `createdAfter` is the expiry cutoff of the workspace plan
// and is always set. `expiringUntil` narrows to the records that expire soon.
// `descriptionPattern` is an ILIKE pattern with the wildcards already escaped,
// `codeDigits` a digits-only term that also matches the stored codes.
export interface ClassificationFilter {
  readonly createdAfter: Date;
  // Only the rows of this batch (the items of a batch).
  readonly batchId?: string;
  readonly expiringUntil?: Date;
  readonly statuses?: readonly ClassificationStatus[];
  readonly descriptionPattern?: string;
  readonly codeDigits?: string;
  readonly sort: {
    readonly field: "updatedAt" | "createdAt" | "confidence";
    readonly descending: boolean;
  };
}

// Where the next export chunk starts: the sort key (as text) and id of the last row.
export interface ExportCursor {
  readonly sortKey: string;
  readonly id: string;
}

export interface ExportChunkRow {
  readonly row: ClassificationRow;
  readonly sortKey: string;
}

const SORT_COLUMNS = {
  updatedAt: classifications.updatedAt,
  createdAt: classifications.createdAt,
  confidence: classifications.confidence,
} as const;

function filterConditions(workspaceId: WorkspaceId, filter: ClassificationFilter) {
  const conditions = [
    eq(classifications.workspaceId, workspaceId),
    gt(classifications.createdAt, filter.createdAfter),
  ];
  if (filter.batchId !== undefined) {
    conditions.push(eq(classifications.batchId, filter.batchId));
  }
  if (filter.expiringUntil !== undefined) {
    conditions.push(lte(classifications.createdAt, filter.expiringUntil));
  }
  if (filter.statuses !== undefined && filter.statuses.length > 0) {
    conditions.push(inArray(classifications.status, [...filter.statuses]));
  }
  if (filter.descriptionPattern !== undefined) {
    const matches = [ilike(classifications.description, filter.descriptionPattern)];
    if (filter.codeDigits !== undefined) {
      const pattern = `%${filter.codeDigits}%`;
      matches.push(
        like(classifications.suggestedCode, pattern),
        like(classifications.finalCode, pattern),
      );
    }
    const combined = or(...matches);
    if (combined !== undefined) {
      conditions.push(combined);
    }
  }
  return and(...conditions);
}

type ClassificationTableRow = typeof classifications.$inferSelect;

// Maps a table row to the repository row. A list summary leaves out the jsonb that
// it does not show (candidates, evidence, path), so it is not read through zod.
function toClassificationRow(
  row: ClassificationTableRow,
  agentRunId: string | null,
  isSummary: boolean,
): ClassificationRow {
  const snapshot: DecisionState | null =
    row.prevStatus === null
      ? null
      : {
          status: toStatus(row.prevStatus),
          finalCode: row.prevFinalCode,
          overridden: row.prevOverridden === true,
          path: row.prevPath === null ? null : pathSchema.parse(row.prevPath),
        };
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    description: row.description,
    sku: row.sku,
    material: row.material,
    intendedUse: row.intendedUse,
    origin: row.origin,
    jurisdiction: toJurisdiction(row.jurisdiction),
    suggestedCode: row.suggestedCode,
    finalCode: row.finalCode,
    overridden: row.overridden,
    confidence: Number(row.confidence),
    status: toStatus(row.status),
    candidates: isSummary ? [] : z.array(candidateSchema).parse(row.candidates),
    evidence: isSummary ? [] : z.array(evidenceSchema).parse(row.evidence),
    path: isSummary || row.path === null ? null : pathSchema.parse(row.path),
    model:
      row.modelVersion === null || row.modelIsSample === null
        ? null
        : { version: row.modelVersion, isSample: row.modelIsSample },
    createdBy: row.createdBy,
    snapshot,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    agentRunId,
  };
}

// Owner of classifications and their audit entries (docs/architecture.md, section
// 4, rule 7). Every method takes the workspace id first, so a query without it does
// not compile. The numeric confidence comes back as a string from the driver and
// is converted to a number here, at the edge.
@Injectable()
export class ClassificationRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async insert(workspaceId: WorkspaceId, row: NewClassification, tx?: Transaction): Promise<void> {
    await this.insertMany(workspaceId, [row], tx);
  }

  // One multi-row statement, so a batch of 500 rows is one round trip.
  async insertMany(
    workspaceId: WorkspaceId,
    rows: readonly NewClassification[],
    tx?: Transaction,
  ): Promise<void> {
    if (rows.length === 0) {
      return;
    }
    await executorOf(this.db, tx)
      .insert(classifications)
      .values(
        rows.map((row) => ({
          id: row.id,
          workspaceId,
          description: row.description,
          sku: row.sku ?? null,
          material: row.material ?? null,
          intendedUse: row.intendedUse ?? null,
          origin: row.origin ?? null,
          jurisdiction: row.jurisdiction,
          suggestedCode: row.suggestedCode,
          confidence: row.confidence.toFixed(1),
          status: row.status,
          candidates: [...row.candidates],
          evidence: [...row.evidence],
          path: row.path === null ? null : [...row.path],
          modelVersion: row.model?.version ?? null,
          modelIsSample: row.model?.isSample ?? null,
          createdBy: row.createdBy,
          batchId: row.batchId ?? null,
          batchRow: row.batchRow ?? null,
          createdAt: row.now,
          updatedAt: row.now,
        })),
      );
  }

  async insertAuditEntries(
    workspaceId: WorkspaceId,
    entries: readonly NewAuditEntry[],
    tx?: Transaction,
  ): Promise<void> {
    if (entries.length === 0) {
      return;
    }
    await executorOf(this.db, tx)
      .insert(classificationAuditEntries)
      .values(
        entries.map((entry) => ({
          id: entry.id,
          workspaceId,
          classificationId: entry.classificationId,
          at: entry.at,
          actor: entry.actor,
          action: entry.action,
          detail: entry.detail,
        })),
      );
  }

  async insertAuditEntry(
    workspaceId: WorkspaceId,
    entry: NewAuditEntry,
    tx?: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx).insert(classificationAuditEntries).values({
      id: entry.id,
      workspaceId,
      classificationId: entry.classificationId,
      at: entry.at,
      actor: entry.actor,
      action: entry.action,
      detail: entry.detail,
    });
  }

  // Oldest first. The identity column breaks ties between entries with the same
  // instant, so the order is the order they were written.
  async listAuditEntries(
    workspaceId: WorkspaceId,
    classificationId: string,
    tx?: Transaction,
  ): Promise<StoredAuditEntry[]> {
    const rows = await executorOf(this.db, tx)
      .select({
        id: classificationAuditEntries.id,
        at: classificationAuditEntries.at,
        actor: classificationAuditEntries.actor,
        action: classificationAuditEntries.action,
        detail: classificationAuditEntries.detail,
      })
      .from(classificationAuditEntries)
      .where(
        and(
          eq(classificationAuditEntries.workspaceId, workspaceId),
          eq(classificationAuditEntries.classificationId, classificationId),
        ),
      )
      .orderBy(asc(classificationAuditEntries.at), asc(classificationAuditEntries.seq));
    return rows.map((row) => ({ ...row, action: toAuditAction(row.action) }));
  }

  async findById(
    workspaceId: WorkspaceId,
    id: string,
    options: FindOptions = {},
    tx?: Transaction,
  ): Promise<ClassificationRow | undefined> {
    const conditions = [eq(classifications.workspaceId, workspaceId), eq(classifications.id, id)];
    if (options.createdAfter !== undefined) {
      conditions.push(gt(classifications.createdAt, options.createdAfter));
    }
    const query = executorOf(this.db, tx)
      .select({ row: classifications, agentRunId: agentRuns.id })
      .from(classifications)
      .leftJoin(
        agentRuns,
        and(
          eq(agentRuns.workspaceId, classifications.workspaceId),
          eq(agentRuns.classificationId, classifications.id),
        ),
      )
      .where(and(...conditions))
      .limit(1);
    const found = await (options.lock === true
      ? query.for("update", { of: classifications })
      : query);
    const first = found[0];
    if (first === undefined) {
      return undefined;
    }
    return toClassificationRow(first.row, first.agentRunId, false);
  }

  // One page of the workspace's records, as list summaries (no candidates and no
  // evidence are read). The filter always carries the expiry cutoff, so an expired
  // record is never listed. The sort ends with the id, so the order is total and a
  // page never repeats or skips a row.
  async listPage(
    workspaceId: WorkspaceId,
    filter: ClassificationFilter,
    window: { readonly limit: number; readonly offset: number },
    tx?: Transaction,
  ): Promise<ClassificationRow[]> {
    const column = SORT_COLUMNS[filter.sort.field];
    const rows = await executorOf(this.db, tx)
      .select({ row: classifications, agentRunId: agentRuns.id })
      .from(classifications)
      .leftJoin(
        agentRuns,
        and(
          eq(agentRuns.workspaceId, classifications.workspaceId),
          eq(agentRuns.classificationId, classifications.id),
        ),
      )
      .where(filterConditions(workspaceId, filter))
      .orderBy(filter.sort.descending ? desc(column) : asc(column), asc(classifications.id))
      .limit(window.limit)
      .offset(window.offset);
    return rows.map((found) => toClassificationRow(found.row, found.agentRunId, true));
  }

  // The number of records the same filter matches, for `total`.
  async count(
    workspaceId: WorkspaceId,
    filter: ClassificationFilter,
    tx?: Transaction,
  ): Promise<number> {
    const rows = await executorOf(this.db, tx)
      .select({ total: count() })
      .from(classifications)
      .where(filterConditions(workspaceId, filter));
    return rows[0]?.total ?? 0;
  }

  // One chunk of the export, in the order of the list, after the cursor (keyset
  // paging, so a chunk costs the same however far the export is). The sort key of
  // each row comes back as text and is cast back in the next query: a Date holds
  // milliseconds and the column microseconds, so a Date cursor could skip rows.
  // Summaries only (no jsonb is read). The filter carries the expiry cutoff.
  async listExportChunk(
    workspaceId: WorkspaceId,
    filter: ClassificationFilter,
    after: ExportCursor | undefined,
    limit: number,
    tx?: Transaction,
  ): Promise<ExportChunkRow[]> {
    const column = SORT_COLUMNS[filter.sort.field];
    const conditions = [filterConditions(workspaceId, filter)];
    if (after !== undefined) {
      const key =
        filter.sort.field === "confidence"
          ? sql`${after.sortKey}::numeric`
          : sql`${after.sortKey}::timestamptz`;
      conditions.push(
        or(
          filter.sort.descending ? lt(column, key) : gt(column, key),
          and(eq(column, key), gt(classifications.id, after.id)),
        ),
      );
    }
    const rows = await executorOf(this.db, tx)
      .select({ row: classifications, sortKey: sql<string>`${column}::text` })
      .from(classifications)
      .where(and(...conditions))
      .orderBy(filter.sort.descending ? desc(column) : asc(column), asc(classifications.id))
      .limit(limit);
    return rows.map((found) => ({
      row: toClassificationRow(found.row, null, true),
      sortKey: found.sortKey,
    }));
  }

  // Writes the result of a decision: the new state, the undo snapshot (null clears
  // it) and updated_at. Returns the number of rows changed (0 when the record is
  // gone or belongs to another workspace).
  async updateDecision(
    workspaceId: WorkspaceId,
    id: string,
    change: {
      readonly next: DecisionState;
      readonly snapshot: DecisionState | null;
      readonly now: Date;
    },
    tx?: Transaction,
  ): Promise<number> {
    const { next, snapshot } = change;
    const updated = await executorOf(this.db, tx)
      .update(classifications)
      .set({
        status: next.status,
        finalCode: next.finalCode,
        overridden: next.overridden,
        path: next.path === null ? null : [...next.path],
        prevStatus: snapshot?.status ?? null,
        prevFinalCode: snapshot?.finalCode ?? null,
        prevOverridden: snapshot === null ? null : snapshot.overridden,
        prevPath: snapshot === null || snapshot.path === null ? null : [...snapshot.path],
        updatedAt: change.now,
      })
      .where(and(eq(classifications.workspaceId, workspaceId), eq(classifications.id, id)))
      .returning({ id: classifications.id });
    return updated.length;
  }

  // The audit entries and the run go with it by cascade (the hard delete of the
  // contract). A record of a batch that was still pending (no result yet) counts as
  // failed in its batch, in the same statement and so the same transaction, so the
  // batch can still complete (docs/decisions.md, 2026-12-05). This is the one place
  // this repository writes the batches table, and it writes only batches.failed
  // (docs/architecture.md, section 4, rule 1).
  async deleteById(workspaceId: WorkspaceId, id: string, tx?: Transaction): Promise<number> {
    const result = await executorOf(this.db, tx).execute<{ removed: number }>(sql`
      with deleted as (
        delete from classifications
        where workspace_id = ${workspaceId} and id = ${id}
        returning batch_id, suggested_code
      ), bumped as (
        update batches set failed = batches.failed + pending.total
        from (
          select batch_id, count(*)::int as total from deleted
          where batch_id is not null and suggested_code = ''
          group by batch_id
        ) as pending
        where batches.workspace_id = ${workspaceId} and batches.id = pending.batch_id
        returning batches.id
      )
      select count(*)::int as removed from deleted`);
    return result.rows[0]?.removed ?? 0;
  }

  // The cleanup of expired records (created_at <= cutoff) of one workspace, at
  // most `limit` rows, skipping rows that are locked. Returns how many it removed.
  // Pending rows of a batch count as failed in their batch, like a delete.
  async deleteExpired(
    workspaceId: WorkspaceId,
    cutoff: Date,
    limit: number,
    tx?: Transaction,
  ): Promise<number> {
    // The ids are picked once, as a materialized CTE, and then deleted. A plain
    // `IN (select ... limit ... for update skip locked)` lets Postgres run the
    // subquery again for each row, which removed more rows than the limit (shown by
    // the test).
    const result = await executorOf(this.db, tx).execute<{ removed: number }>(sql`
      with doomed as materialized (
        select id from classifications
        where workspace_id = ${workspaceId}
          and created_at <= ${cutoff.toISOString()}::timestamptz
        order by created_at
        limit ${limit}
        for update skip locked
      ), deleted as (
        delete from classifications
        where workspace_id = ${workspaceId} and id = any(array(select id from doomed))
        returning batch_id, suggested_code
      ), bumped as (
        update batches set failed = batches.failed + pending.total
        from (
          select batch_id, count(*)::int as total from deleted
          where batch_id is not null and suggested_code = ''
          group by batch_id
        ) as pending
        where batches.workspace_id = ${workspaceId} and batches.id = pending.batch_id
        returning batches.id
      )
      select count(*)::int as removed from deleted`);
    return result.rows[0]?.removed ?? 0;
  }

  // The next pending rows of a batch (no result yet, not expired), in file order,
  // locked FOR UPDATE SKIP LOCKED: a row that a delete or a decision holds is left
  // for the next chunk and the processor never waits for a row lock.
  async lockPendingBatchRows(
    workspaceId: WorkspaceId,
    batchId: string,
    createdAfter: Date,
    limit: number,
    tx: Transaction,
  ): Promise<PendingBatchRowData[]> {
    const rows = await executorOf(this.db, tx)
      .select({
        id: classifications.id,
        description: classifications.description,
        material: classifications.material,
        jurisdiction: classifications.jurisdiction,
      })
      .from(classifications)
      .where(
        and(
          eq(classifications.workspaceId, workspaceId),
          eq(classifications.batchId, batchId),
          eq(classifications.suggestedCode, ""),
          gt(classifications.createdAt, createdAfter),
        ),
      )
      .orderBy(asc(classifications.batchRow))
      .limit(limit)
      .for("update", { skipLocked: true });
    return rows.map((row) => ({ ...row, jurisdiction: toJurisdiction(row.jurisdiction) }));
  }

  // Writes the result of a run into its placeholder record. Only a record that is
  // still a placeholder (suggested_code = '') is changed, so a row is completed at
  // most once. Returns the rows changed.
  async completeBatchRow(
    workspaceId: WorkspaceId,
    id: string,
    result: CompletedValues,
    now: Date,
    tx: Transaction,
  ): Promise<number> {
    const updated = await executorOf(this.db, tx)
      .update(classifications)
      .set({
        suggestedCode: result.suggestedCode,
        confidence: result.confidence.toFixed(1),
        status: "needs_review",
        candidates: [...result.candidates],
        evidence: [...result.evidence],
        path: [...result.path],
        modelVersion: result.model.version,
        modelIsSample: result.model.isSample,
        updatedAt: now,
      })
      .where(
        and(
          eq(classifications.workspaceId, workspaceId),
          eq(classifications.id, id),
          eq(classifications.suggestedCode, ""),
        ),
      )
      .returning({ id: classifications.id });
    return updated.length;
  }

  // Every non-expired record of a batch, locked FOR UPDATE in id order, for the bulk
  // approve. The values are the ones after any wait for a lock, so a record that
  // was decided meanwhile is seen as decided. Single decisions lock one row and
  // never take the batch row, so there is no lock cycle with this.
  async lockBatchRows(
    workspaceId: WorkspaceId,
    batchId: string,
    createdAfter: Date,
    tx: Transaction,
  ): Promise<ClassificationRow[]> {
    const rows = await executorOf(this.db, tx)
      .select({ row: classifications })
      .from(classifications)
      .where(
        and(
          eq(classifications.workspaceId, workspaceId),
          eq(classifications.batchId, batchId),
          gt(classifications.createdAt, createdAfter),
        ),
      )
      .orderBy(asc(classifications.id))
      .for("update");
    return rows.map((found) => toClassificationRow(found.row, null, false));
  }
}
