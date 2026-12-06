import { Injectable } from "@nestjs/common";
import { QUEUED_RUN_STEPS } from "../../common/classification/classification-constants.js";
import type {
  AgentRunStep,
  PathLevel,
} from "../../common/classification/classification-constants.js";
import { expiryCutoff } from "../../common/classification/classification-expiry.js";
import { formatHsCode } from "../../common/hs-code/hs-code.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { IdGenerator } from "../../common/ids/id-generator.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import type { Transaction } from "../../database/transaction.js";
import { AgentRunsService } from "../agent-runs/agent-runs.service.js";
import { TariffService } from "../tariff/tariff.service.js";
import type { PathResolver } from "../tariff/tariff.service.js";
import { WorkspacesService } from "../workspaces/workspaces.service.js";
import { ClassificationRepository } from "./classifications.repository.js";
import type {
  NewAuditEntry,
  NewClassification,
  PendingBatchRowData,
} from "./classifications.repository.js";
import type { CandidateResult, EvidenceResult } from "../agent-runs/classification-engine.js";
import { applyDecision } from "./decision-rules.js";
import type { NewAgentRun } from "../agent-runs/agent-runs.repository.js";

// One row of an uploaded CSV, already checked by the batches module.
export interface PendingBatchRow {
  // The row number as a spreadsheet shows it (the header is row 1).
  readonly row: number;
  readonly description: string;
  readonly sku: string | undefined;
  readonly material: string | undefined;
}

// A placeholder record that waits for its result.
export type PendingBatchRecord = PendingBatchRowData;

// What the engine gave for one row (the shape of ClassificationResult).
export interface BatchRowResult {
  readonly suggestedCode: string;
  readonly confidence: number;
  readonly candidates: readonly CandidateResult[];
  readonly evidence: readonly EvidenceResult[];
  readonly model: { readonly version: string; readonly isSample: boolean };
  readonly steps: readonly AgentRunStep[];
}

const AI_AGENT_ACTOR = "AI agent";

// The classification side of a batch (docs/architecture.md, Phase 6). The batches
// module is above this one, so it asks through this exported service and never
// touches the classifications repository.
@Injectable()
export class ClassificationBatchRowsService {
  constructor(
    private readonly repository: ClassificationRepository,
    private readonly agentRuns: AgentRunsService,
    private readonly ids: IdGenerator,
    private readonly tariff: TariffService,
    private readonly workspaces: WorkspacesService,
  ) {}

  // Creates the placeholder records of a batch (contract, Classification while the
  // run works), each with its `created` audit entry and a run that has not
  // started, as three multi-row statements. Runs in the caller's transaction, which
  // also writes the batch row first (the foreign key) and the usage last.
  async createPending(
    user: AuthenticatedUser,
    batch: { readonly id: string; readonly jurisdiction: Jurisdiction },
    rows: readonly PendingBatchRow[],
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    const records: NewClassification[] = [];
    const entries: NewAuditEntry[] = [];
    const runs: NewAgentRun[] = [];
    for (const row of rows) {
      const id = this.ids.newId();
      records.push({
        id,
        description: row.description,
        sku: row.sku,
        material: row.material,
        jurisdiction: batch.jurisdiction,
        suggestedCode: "",
        confidence: 0,
        status: "pending",
        candidates: [],
        evidence: [],
        path: null,
        model: null,
        createdBy: user.name,
        now,
        batchId: batch.id,
        batchRow: row.row,
      });
      entries.push({
        id: this.ids.newId(),
        classificationId: id,
        at: now,
        actor: user.name,
        action: "created",
        detail: "Classification created",
      });
      runs.push({ id: this.ids.newId(), classificationId: id, steps: QUEUED_RUN_STEPS, now });
    }
    await this.repository.insertMany(user.workspaceId, records, tx);
    await this.repository.insertAuditEntries(user.workspaceId, entries, tx);
    await this.agentRuns.recordRuns(user.workspaceId, runs, tx);
  }

  // The next pending rows of a batch, locked with SKIP LOCKED, inside the caller's
  // transaction. Expired rows are not claimed (the cleanup removes them).
  async claimPending(
    workspaceId: WorkspaceId,
    batchId: string,
    limit: number,
    now: Date,
    tx: Transaction,
  ): Promise<PendingBatchRecord[]> {
    const { limits } = await this.workspaces.getPlanLimits(workspaceId);
    return this.repository.lockPendingBatchRows(
      workspaceId,
      batchId,
      expiryCutoff(now, limits.auditRetentionDays),
      limit,
      tx,
    );
  }

  // Completes one claimed row like POST /classifications completes a record: the
  // result, the path of the suggested code, the research_completed entry and the
  // finished run. A row that was completed meanwhile is a bug (the claim holds the
  // lock), so it throws and the chunk rolls back.
  async complete(
    workspaceId: WorkspaceId,
    row: PendingBatchRecord,
    result: BatchRowResult,
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    const resolve = await this.tariff.pathResolver(row.jurisdiction, [result.suggestedCode], tx);
    const path: PathLevel[] = resolve(result.suggestedCode);
    const changed = await this.repository.completeBatchRow(
      workspaceId,
      row.id,
      {
        suggestedCode: result.suggestedCode,
        confidence: result.confidence,
        candidates: result.candidates,
        evidence: result.evidence,
        path,
        model: result.model,
      },
      now,
      tx,
    );
    if (changed !== 1) {
      throw new Error("A claimed batch row was not a placeholder");
    }
    await this.repository.insertAuditEntry(
      workspaceId,
      {
        id: this.ids.newId(),
        classificationId: row.id,
        at: now,
        actor: AI_AGENT_ACTOR,
        action: "research_completed",
        detail: `Research completed. Top candidate ${formatHsCode(result.suggestedCode)} at ${result.confidence.toFixed(1)}%`,
      },
      tx,
    );
    await this.agentRuns.completeRun(workspaceId, row.id, result.steps, now, tx);
  }

  // The bulk approve of a batch (contract, Batches and CSV): every non-expired record
  // is locked in id order, and each one that is `needs_review` with a result and a
  // confidence at or above the minimum is approved with its suggested code, one
  // approved entry each, with the one step undo snapshot. The others are counted as
  // skipped. The values are read after the lock, so a record decided at the same
  // moment is judged as it is then.
  async approveBatchRows(
    user: AuthenticatedUser,
    batchId: string,
    minConfidence: number,
    now: Date,
    tx: Transaction,
  ): Promise<{ approved: number; skipped: number }> {
    const workspaceId = user.workspaceId;
    const { limits } = await this.workspaces.getPlanLimits(workspaceId);
    const rows = await this.repository.lockBatchRows(
      workspaceId,
      batchId,
      expiryCutoff(now, limits.auditRetentionDays),
      tx,
    );
    const isApprovable = (row: (typeof rows)[number]): boolean =>
      row.status === "needs_review" && row.suggestedCode !== "" && row.confidence >= minConfidence;
    // The pure rules are synchronous, so the path lines of every record that will be
    // approved are loaded first, one query per destination for the whole batch.
    const codesByJurisdiction = new Map<Jurisdiction, string[]>();
    for (const row of rows.filter(isApprovable)) {
      codesByJurisdiction.set(row.jurisdiction, [
        ...(codesByJurisdiction.get(row.jurisdiction) ?? []),
        row.suggestedCode,
      ]);
    }
    const resolvers = new Map<Jurisdiction, PathResolver>();
    for (const [jurisdiction, codes] of codesByJurisdiction) {
      resolvers.set(jurisdiction, await this.tariff.pathResolver(jurisdiction, codes, tx));
    }
    let approved = 0;
    for (const row of rows) {
      const pathFor = resolvers.get(row.jurisdiction);
      if (!isApprovable(row) || pathFor === undefined) {
        continue;
      }
      const result = applyDecision({
        current: {
          status: row.status,
          finalCode: row.finalCode,
          overridden: row.overridden,
          path: row.path,
        },
        snapshot: row.snapshot,
        suggestedCode: row.suggestedCode,
        decision: { action: "approve" },
        pathFor,
      });
      if (result.kind !== "applied") {
        throw new Error("An approve is always applied");
      }
      const { outcome } = result;
      await this.repository.updateDecision(
        workspaceId,
        row.id,
        { next: outcome.next, snapshot: outcome.snapshot, now },
        tx,
      );
      await this.repository.insertAuditEntry(
        workspaceId,
        {
          id: this.ids.newId(),
          classificationId: row.id,
          at: now,
          actor: user.name,
          action: outcome.audit.action,
          detail: `Approved in bulk at ${minConfidence}% or higher`,
        },
        tx,
      );
      approved += 1;
    }
    return { approved, skipped: rows.length - approved };
  }
}
