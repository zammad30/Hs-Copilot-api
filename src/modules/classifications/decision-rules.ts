import type {
  AuditAction,
  ClassificationStatus,
  PathLevel,
} from "../../common/classification/classification-constants.js";
import { formatHsCode } from "../../common/hs-code/hs-code.js";

// The part of a classification that a decision changes, and that the one step
// undo snapshot holds (contract, Decision rules).
export interface DecisionState {
  readonly status: ClassificationStatus;
  readonly finalCode: string | null;
  readonly overridden: boolean;
  readonly path: readonly PathLevel[] | null;
}

// A decision after the service validated it. Codes are digits only and already
// checked against the destination. The assignee is already resolved to a name.
export type ValidatedDecision =
  | { readonly action: "approve"; readonly code?: string | undefined }
  | { readonly action: "reject"; readonly reason: string }
  | { readonly action: "override"; readonly code: string; readonly reason?: string | undefined }
  | {
      readonly action: "request_info";
      readonly assigneeName: string;
      readonly note?: string | undefined;
    }
  | { readonly action: "undo" };

export interface AuditDraft {
  readonly action: AuditAction;
  readonly detail: string;
}

export interface DecisionOutcome {
  readonly next: DecisionState;
  // What the next undo restores: the state before this decision. After an undo
  // there is nothing left to undo, so it is null.
  readonly snapshot: DecisionState | null;
  readonly audit: AuditDraft;
}

export type DecisionResult =
  | { readonly kind: "applied"; readonly outcome: DecisionOutcome }
  | { readonly kind: "nothing_to_undo" };

export interface ApplyDecisionInput {
  readonly current: DecisionState;
  readonly snapshot: DecisionState | null;
  // The suggested code of the record, digits only.
  readonly suggestedCode: string;
  readonly decision: ValidatedDecision;
  // The path of an effective code (the tariff module), computed by the caller.
  readonly pathFor: (digits: string) => readonly PathLevel[];
}

function withReason(text: string, reason: string | undefined): string {
  return reason === undefined || reason === "" ? text : `${text}. Reason: ${reason}`;
}

// The transitions of the contract (Decision rules), as one pure function. The
// caller has already checked what depends on data (the code format, the reason
// rule, the assignee, a finished run) and holds the row lock. Any decision is
// allowed from any status. Every outcome carries exactly one audit entry.
export function applyDecision(input: ApplyDecisionInput): DecisionResult {
  const { current, decision, suggestedCode, pathFor } = input;

  if (decision.action === "undo") {
    if (input.snapshot === null) {
      return { kind: "nothing_to_undo" };
    }
    return {
      kind: "applied",
      outcome: {
        next: input.snapshot,
        snapshot: null,
        audit: { action: "undone", detail: "Undid the last decision" },
      },
    };
  }

  const snapshot = current;

  if (decision.action === "approve") {
    const finalCode = decision.code ?? suggestedCode;
    return {
      kind: "applied",
      outcome: {
        next: { status: "approved", finalCode, overridden: false, path: pathFor(finalCode) },
        snapshot,
        audit: {
          action: "approved",
          detail:
            decision.code === undefined
              ? `Approved the suggested code ${formatHsCode(finalCode)}`
              : `Approved with code ${formatHsCode(finalCode)}`,
        },
      },
    };
  }

  if (decision.action === "override") {
    return {
      kind: "applied",
      outcome: {
        next: {
          status: "approved",
          finalCode: decision.code,
          overridden: true,
          path: pathFor(decision.code),
        },
        snapshot,
        audit: {
          action: "overridden",
          detail: withReason(
            `Overridden with code ${formatHsCode(decision.code)}`,
            decision.reason,
          ),
        },
      },
    };
  }

  if (decision.action === "reject") {
    return {
      kind: "applied",
      outcome: {
        // No final code, so the effective code is the suggested one again.
        next: {
          status: "rejected",
          finalCode: null,
          overridden: false,
          path: suggestedCode === "" ? null : pathFor(suggestedCode),
        },
        snapshot,
        audit: { action: "rejected", detail: withReason("Rejected", decision.reason) },
      },
    };
  }

  const note =
    decision.note === undefined || decision.note === "" ? "" : `. Note: ${decision.note}`;
  return {
    kind: "applied",
    outcome: {
      next: { ...current, status: "pending" },
      snapshot,
      audit: {
        action: "info_requested",
        detail: `Information requested from ${decision.assigneeName}${note}`,
      },
    },
  };
}
