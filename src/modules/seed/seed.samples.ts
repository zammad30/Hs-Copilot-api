import type {
  AgentRunStep,
  AuditAction,
  ClassificationStatus,
  PathLevel,
} from "../../common/classification/classification-constants.js";
import { formatHsCode } from "../../common/hs-code/hs-code.js";
import type { IdGenerator } from "../../common/ids/id-generator.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import type { CandidateResult, EvidenceResult } from "../agent-runs/classification-engine.js";

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

// The decision of one sample step. The code is digits only and valid for the
// destination of the sample.
type SampleStep =
  | { readonly by: string; readonly action: "approve" }
  | {
      readonly by: string;
      readonly action: "override";
      readonly code: string;
      readonly reason: string;
    }
  | { readonly by: string; readonly action: "reject"; readonly reason: string }
  | {
      readonly by: string;
      readonly action: "request_info";
      readonly assignee: string;
      readonly note: string;
    }
  | { readonly by: string; readonly action: "undo" };

export interface SampleSpec {
  readonly description: string;
  readonly material?: string;
  readonly intendedUse?: string;
  readonly origin?: string;
  readonly jurisdiction: Jurisdiction;
  // The display name of the creator, a demo person.
  readonly createdBy: string;
  // How long before "now" the record was created. At least 5 hours, so every step
  // (90 minutes after creation, then 30 minutes apart) is in the past.
  readonly ageHours: number;
  readonly steps: readonly SampleStep[];
}

// Invented products. The codes and everything else about the results come from the
// stub engine, so they stay sample data (`isSample`), never real tariff codes
// (CLAUDE.md, section 13). All four statuses, one override, one pending record
// from request_info and one undo are covered.
export const SAMPLE_SPECS: readonly SampleSpec[] = Object.freeze([
  {
    description: "Wireless Bluetooth headphones with a charging case",
    material: "ABS plastic",
    intendedUse: "Personal audio",
    origin: "CN",
    jurisdiction: "US_HTS",
    createdBy: "Jordan Lee",
    ageHours: 6,
    steps: [],
  },
  {
    description: "Smartphone, 128 GB, OLED display",
    intendedUse: "Consumer communication",
    jurisdiction: "US_HTS",
    createdBy: "Jordan Lee",
    ageHours: 30,
    steps: [{ by: "Mina Patel", action: "approve" }],
  },
  {
    description: "Running sneakers with a mesh textile upper",
    material: "Textile and rubber",
    jurisdiction: "US_HTS",
    createdBy: "Alex Morgan",
    ageHours: 52,
    steps: [
      {
        by: "Alex Morgan",
        action: "override",
        code: "6404190000",
        reason: "The outer sole is rubber, so the other footwear line fits better (sample reason)",
      },
    ],
  },
  {
    description: "Laptop computer, 14 inch, 16 GB memory",
    jurisdiction: "US_HTS",
    createdBy: "Jordan Lee",
    ageHours: 76,
    steps: [
      {
        by: "Sam Rivera",
        action: "reject",
        reason: "The product is a tablet with a detachable keyboard (sample reason)",
      },
    ],
  },
  {
    description: "Roasted coffee beans, 1 kg bag",
    intendedUse: "Retail",
    origin: "BR",
    jurisdiction: "EU_CN",
    createdBy: "Jordan Lee",
    ageHours: 100,
    steps: [
      {
        by: "Mina Patel",
        action: "request_info",
        assignee: "Jordan Lee",
        note: "Please confirm whether the beans are decaffeinated",
      },
    ],
  },
  {
    description: "Stainless steel insulated water bottle",
    material: "Stainless steel",
    jurisdiction: "US_HTS",
    createdBy: "Alex Morgan",
    ageHours: 124,
    steps: [],
  },
  {
    description: "Cotton crew neck T-shirt",
    material: "Cotton",
    jurisdiction: "UK_UKGT",
    createdBy: "Jordan Lee",
    ageHours: 148,
    steps: [
      { by: "Mina Patel", action: "approve" },
      { by: "Mina Patel", action: "undo" },
    ],
  },
  {
    description: "Smartphone, refurbished, 5G",
    jurisdiction: "TR_GTIP",
    createdBy: "Alex Morgan",
    ageHours: 172,
    steps: [{ by: "Mina Patel", action: "approve" }],
  },
]);

export const SAMPLE_COUNT = SAMPLE_SPECS.length;

// What the engine gave for one sample (the shape of ClassificationResult).
export interface SampleResult {
  readonly suggestedCode: string;
  readonly confidence: number;
  readonly candidates: readonly CandidateResult[];
  readonly evidence: readonly EvidenceResult[];
  readonly model: { readonly version: string; readonly isSample: boolean };
  readonly steps: readonly AgentRunStep[];
}

interface DecisionState {
  readonly status: ClassificationStatus;
  readonly finalCode: string | null;
  readonly overridden: boolean;
  readonly path: readonly PathLevel[] | null;
}

export interface SeedClassificationRow {
  readonly id: string;
  readonly description: string;
  readonly material: string | null;
  readonly intendedUse: string | null;
  readonly origin: string | null;
  readonly jurisdiction: Jurisdiction;
  readonly suggestedCode: string;
  readonly finalCode: string | null;
  readonly overridden: boolean;
  readonly confidence: number;
  readonly status: ClassificationStatus;
  readonly candidates: readonly CandidateResult[];
  readonly evidence: readonly EvidenceResult[];
  readonly path: readonly PathLevel[] | null;
  readonly model: { readonly version: string; readonly isSample: boolean };
  readonly createdBy: string;
  readonly snapshot: DecisionState | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface SeedAuditEntryRow {
  readonly id: string;
  readonly classificationId: string;
  readonly at: Date;
  readonly actor: string;
  readonly action: AuditAction;
  readonly detail: string;
}

export interface SeedRunRow {
  readonly id: string;
  readonly classificationId: string;
  readonly steps: readonly AgentRunStep[];
  readonly createdAt: Date;
}

export interface SampleRecord {
  readonly classification: SeedClassificationRow;
  readonly auditEntries: readonly SeedAuditEntryRow[];
  readonly run: SeedRunRow;
}

export interface SampleInput {
  readonly now: Date;
  readonly ids: Pick<IdGenerator, "newId">;
  // One engine result per spec, in the order of SAMPLE_SPECS.
  readonly results: readonly SampleResult[];
  readonly pathFor: (jurisdiction: Jurisdiction, digits: string) => readonly PathLevel[];
}

const AI_AGENT = "AI agent";

function withReason(text: string, reason: string): string {
  return `${text}. Reason: ${reason}`;
}

interface AppliedStep {
  readonly next: DecisionState;
  readonly snapshot: DecisionState | null;
  readonly action: AuditAction;
  readonly detail: string;
}

// The transitions of the contract (Decision rules) for the sample steps. The
// production rules are pure functions of the classifications module, which this
// module cannot import (no deep imports), so the few transitions the samples need
// are written here. The sample steps are fixed and valid, so there are no checks.
function applyStep(
  current: DecisionState,
  snapshot: DecisionState | null,
  suggestedCode: string,
  step: SampleStep,
  pathFor: (digits: string) => readonly PathLevel[],
): AppliedStep {
  switch (step.action) {
    case "approve":
      return {
        next: {
          status: "approved",
          finalCode: suggestedCode,
          overridden: false,
          path: pathFor(suggestedCode),
        },
        snapshot: current,
        action: "approved",
        detail: `Approved the suggested code ${formatHsCode(suggestedCode)}`,
      };
    case "override":
      return {
        next: {
          status: "approved",
          finalCode: step.code,
          overridden: true,
          path: pathFor(step.code),
        },
        snapshot: current,
        action: "overridden",
        detail: withReason(`Overridden with code ${formatHsCode(step.code)}`, step.reason),
      };
    case "reject":
      return {
        next: {
          status: "rejected",
          finalCode: null,
          overridden: false,
          path: pathFor(suggestedCode),
        },
        snapshot: current,
        action: "rejected",
        detail: withReason("Rejected", step.reason),
      };
    case "request_info":
      return {
        next: { ...current, status: "pending" },
        snapshot: current,
        action: "info_requested",
        detail: `Information requested from ${step.assignee}. Note: ${step.note}`,
      };
    case "undo": {
      if (snapshot === null) {
        throw new Error("A sample undo needs an earlier decision");
      }
      return {
        next: snapshot,
        snapshot: null,
        action: "undone",
        detail: "Undid the last decision",
      };
    }
  }
}

// Pure: no clock, no random, no database. Ids are made in a fixed order (the
// record, its run, then its audit entries). Dates are relative to `now`, the
// creation `ageHours` earlier, the engine entry one minute after it, the first
// decision 90 minutes after creation and the next ones 30 minutes apart. The
// record is in the state its steps lead to, with the undo snapshot the real route
// would have written.
export function buildSampleRecords(input: SampleInput): SampleRecord[] {
  if (input.results.length !== SAMPLE_SPECS.length) {
    throw new Error("The seed samples need one engine result per sample");
  }
  return SAMPLE_SPECS.map((spec, index) => {
    const result = input.results[index];
    if (result === undefined) {
      throw new Error("The seed samples need one engine result per sample");
    }
    const id = input.ids.newId();
    const runId = input.ids.newId();
    const createdAt = new Date(input.now.getTime() - spec.ageHours * HOUR_MS);
    const pathFor = (digits: string) => input.pathFor(spec.jurisdiction, digits);

    const entries: SeedAuditEntryRow[] = [
      {
        id: input.ids.newId(),
        classificationId: id,
        at: createdAt,
        actor: spec.createdBy,
        action: "created",
        detail: "Classification created",
      },
      {
        id: input.ids.newId(),
        classificationId: id,
        at: new Date(createdAt.getTime() + MINUTE_MS),
        actor: AI_AGENT,
        action: "research_completed",
        detail: `Research completed. Top candidate ${formatHsCode(result.suggestedCode)} at ${result.confidence.toFixed(1)}%`,
      },
    ];

    let state: DecisionState = {
      status: "needs_review",
      finalCode: null,
      overridden: false,
      path: pathFor(result.suggestedCode),
    };
    let snapshot: DecisionState | null = null;
    let updatedAt = new Date(createdAt.getTime() + MINUTE_MS);
    for (const [stepIndex, step] of spec.steps.entries()) {
      const applied = applyStep(state, snapshot, result.suggestedCode, step, pathFor);
      const at = new Date(createdAt.getTime() + 90 * MINUTE_MS + stepIndex * 30 * MINUTE_MS);
      entries.push({
        id: input.ids.newId(),
        classificationId: id,
        at,
        actor: step.by,
        action: applied.action,
        detail: applied.detail,
      });
      state = applied.next;
      snapshot = applied.snapshot;
      updatedAt = at;
    }

    return {
      classification: {
        id,
        description: spec.description,
        material: spec.material ?? null,
        intendedUse: spec.intendedUse ?? null,
        origin: spec.origin ?? null,
        jurisdiction: spec.jurisdiction,
        suggestedCode: result.suggestedCode,
        finalCode: state.finalCode,
        overridden: state.overridden,
        confidence: result.confidence,
        status: state.status,
        candidates: result.candidates,
        evidence: result.evidence,
        path: state.path,
        model: result.model,
        createdBy: spec.createdBy,
        snapshot,
        createdAt,
        updatedAt,
      },
      auditEntries: entries,
      run: { id: runId, classificationId: id, steps: result.steps, createdAt },
    };
  });
}
