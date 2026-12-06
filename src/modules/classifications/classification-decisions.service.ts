import { Injectable } from "@nestjs/common";
import { expiryCutoff } from "../../common/classification/classification-expiry.js";
import { AppError, ValidationFailedError } from "../../common/errors/app-error.js";
import type { ValidationIssue } from "../../common/errors/app-error.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { IdGenerator } from "../../common/ids/id-generator.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import { Clock } from "../../common/time/clock.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import type { Transaction } from "../../database/transaction.js";
import { MembersService } from "../members/members.service.js";
import { ReviewRulesService } from "../review-rules/review-rules.service.js";
import { TariffService } from "../tariff/tariff.service.js";
import { WorkspacesService } from "../workspaces/workspaces.service.js";
import type { DecisionInput } from "./classification-decisions.schemas.js";
import { ClassificationRepository } from "./classifications.repository.js";
import type { ClassificationRow } from "./classifications.repository.js";
import {
  classificationResponseSchema,
  toClassificationResponse,
} from "./classifications.schemas.js";
import type { ClassificationResponse } from "./classifications.schemas.js";
import { requireWellFormedId } from "./classifications.service.js";
import { applyDecision } from "./decision-rules.js";
import type { ValidatedDecision } from "./decision-rules.js";

// POST /classifications/:id/decision (contract, Decision rules). Reviewer and admin
// only, which the controller states. Order: 422 for the shape (the pipe), 404, the
// 422 that depends on the record, 409. One transaction holds the row lock from the
// read to the commit, so two decisions of one record queue and the later one sees
// the result of the earlier one (the undo snapshot always points at the state
// right before the decision that wrote it). The lock is on the record only, never
// on the workspace row.
@Injectable()
export class ClassificationDecisionsService {
  constructor(
    private readonly repository: ClassificationRepository,
    private readonly runner: TransactionRunner,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly tariff: TariffService,
    private readonly workspaces: WorkspacesService,
    private readonly reviewRules: ReviewRulesService,
    private readonly members: MembersService,
  ) {}

  async decide(
    user: AuthenticatedUser,
    id: string,
    input: DecisionInput,
  ): Promise<ClassificationResponse> {
    requireWellFormedId(id);
    const now = this.clock.now();
    const workspaceId = user.workspaceId;
    const { limits } = await this.workspaces.getPlanLimits(workspaceId);
    const retentionDays = limits.auditRetentionDays;
    // Read before the transaction, so the connection of the transaction is not held
    // for it. Only an override needs the rule.
    const isReasonRequired =
      input.action === "override" &&
      (await this.reviewRules.get(workspaceId)).requireOverrideReason;

    const stored = await this.runner.run(async (tx) => {
      const current = await this.repository.findById(
        workspaceId,
        id,
        { lock: true, createdAfter: expiryCutoff(now, retentionDays) },
        tx,
      );
      if (current === undefined) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      const decision = await this.validate(user, current, input, isReasonRequired, tx);
      if (current.suggestedCode === "") {
        throw new AppError(409, "invalid_state", "The classification is still being processed");
      }

      // The pure rules are synchronous, so the tariff lines the paths need are
      // loaded first (plain reads on the same connection, no extra lock).
      const pathFor = await this.tariff.pathResolver(
        current.jurisdiction,
        [
          current.suggestedCode,
          ...("code" in decision && decision.code !== undefined ? [decision.code] : []),
        ].filter((code) => code !== ""),
        tx,
      );
      const result = applyDecision({
        current: {
          status: current.status,
          finalCode: current.finalCode,
          overridden: current.overridden,
          path: current.path,
        },
        snapshot: current.snapshot,
        suggestedCode: current.suggestedCode,
        decision,
        pathFor,
      });
      if (result.kind === "nothing_to_undo") {
        throw new AppError(409, "nothing_to_undo", "There is no decision to undo");
      }
      const { outcome } = result;

      const changed = await this.repository.updateDecision(
        workspaceId,
        id,
        { next: outcome.next, snapshot: outcome.snapshot, now },
        tx,
      );
      if (changed === 0) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      await this.repository.insertAuditEntry(
        workspaceId,
        {
          id: this.ids.newId(),
          classificationId: id,
          at: now,
          actor: user.name,
          action: outcome.audit.action,
          detail: outcome.audit.detail,
        },
        tx,
      );
      const row = await this.repository.findById(workspaceId, id, {}, tx);
      if (row === undefined) {
        throw new Error("A locked classification disappeared inside its own transaction");
      }
      const auditTrail = await this.repository.listAuditEntries(workspaceId, id, tx);
      return { row, auditTrail };
    });

    return classificationResponseSchema.parse(
      toClassificationResponse({ ...stored, retentionDays }),
    );
  }

  // The checks that need the stored record: the code against the length of the
  // record's own destination, the reason rule of the workspace, and an assignee
  // who must be an active member of the same workspace. Every problem of one
  // request is reported together.
  private async validate(
    user: AuthenticatedUser,
    current: ClassificationRow,
    input: DecisionInput,
    isReasonRequired: boolean,
    tx: Transaction,
  ): Promise<ValidatedDecision> {
    switch (input.action) {
      case "approve": {
        if (input.code === undefined) {
          return { action: "approve" };
        }
        return {
          action: "approve",
          code: await this.checkedCode(current.jurisdiction, input.code, tx),
        };
      }
      case "override": {
        const issues: ValidationIssue[] = [];
        const code = await this.checkCode(current.jurisdiction, input.code, issues, tx);
        if (isReasonRequired && input.reason === undefined) {
          issues.push({ path: "reason", message: "Reason is required" });
        }
        if (issues.length > 0 || code === undefined) {
          throw new ValidationFailedError(issues);
        }
        return { action: "override", code, reason: input.reason };
      }
      case "reject":
        return { action: "reject", reason: input.reason };
      case "request_info": {
        const assigneeName = await this.members.findActiveMemberName(
          user.workspaceId,
          input.assigneeId,
          tx,
        );
        if (assigneeName === undefined) {
          throw new ValidationFailedError([
            { path: "assigneeId", message: "Must be an active member of this workspace" },
          ]);
        }
        return { action: "request_info", assigneeName, note: input.note };
      }
      case "undo":
        return { action: "undo" };
    }
  }

  private async checkedCode(
    jurisdiction: Jurisdiction,
    input: string,
    tx: Transaction,
  ): Promise<string> {
    const issues: ValidationIssue[] = [];
    const code = await this.checkCode(jurisdiction, input, issues, tx);
    if (code === undefined) {
      throw new ValidationFailedError(issues);
    }
    return code;
  }

  // The length rule of the record's own destination and, for a destination with
  // imported tariff data, the tariff itself (leaf lines only), for every decision
  // that carries a code. A plain read on the transaction's connection.
  private async checkCode(
    jurisdiction: Jurisdiction,
    input: string,
    issues: ValidationIssue[],
    tx: Transaction,
  ): Promise<string | undefined> {
    const check = await this.tariff.checkImportCode(jurisdiction, input, tx);
    if (!check.isValid) {
      issues.push({ path: "code", message: check.message });
      return undefined;
    }
    return check.digits;
  }
}
