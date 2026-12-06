// The closed lists of the classification types in the contract (Types, Decision
// rules). The tables (CHECKs) and the modules both use them, so a value cannot
// exist in one place only. The schema files cannot import from a module.
export const CLASSIFICATION_STATUSES = ["approved", "rejected", "needs_review", "pending"] as const;

export type ClassificationStatus = (typeof CLASSIFICATION_STATUSES)[number];

export const AUDIT_ACTIONS = [
  "created",
  "details_confirmed",
  "research_completed",
  "approved",
  "overridden",
  "rejected",
  "info_requested",
  "undone",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

// Field limits of the contract (Endpoints, POST /classifications). Counted in
// UTF-16 units like every limit (Conventions).
export const DESCRIPTION_MAX = 1000;
export const SKU_MAX = 100;
export const ATTRIBUTE_MAX = 200;

// Decision text limits (contract, Decision rules), counted after trimming.
export const DECISION_REASON_MAX = 1000;
export const DECISION_NOTE_MAX = 500;
// The longest code input that is looked at: the limit of normalizeHsCode.
export const DECISION_CODE_INPUT_MAX = 64;

export const AGENT_STEP_STATES = ["done", "active", "paused", "waiting", "failed"] as const;

export type AgentStepState = (typeof AGENT_STEP_STATES)[number];

export interface AgentRunStep {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly state: AgentStepState;
}

// A level of the classification path (contract, Classification path). The code
// is in the dotted form.
export interface PathLevel {
  readonly level: "chapter" | "heading" | "subheading" | "national";
  readonly code: string;
  readonly title: string;
  readonly isSample?: boolean;
}

// Batch limits of the contract (Batches and CSV). A file over 500 data rows is 403
// batch_rows on every plan.
export const BATCH_MAX_ROWS = 500;
export const BATCH_FILENAME_MAX = 255;
export const BATCH_STATUSES = ["processing", "throttled", "paused", "complete"] as const;

export type BatchStatus = (typeof BATCH_STATUSES)[number];

// The steps of a run that has not started, one per step of the contract (Agent
// runs). A batch row has this run until the processor completes it.
export const QUEUED_RUN_STEPS: readonly AgentRunStep[] = [
  {
    id: "extract",
    title: "Extract product attributes",
    detail: "Waiting to start",
    state: "waiting",
  },
  { id: "search", title: "Search tariff headings", detail: "Waiting to start", state: "waiting" },
  { id: "notes", title: "Apply heading notes", detail: "Waiting to start", state: "waiting" },
  { id: "rank", title: "Rank candidates", detail: "Waiting to start", state: "waiting" },
];
