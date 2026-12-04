import type { AgentRunStep } from "../../common/classification/classification-constants.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";

export interface ClassifyInput {
  readonly description: string;
  readonly attributes: {
    readonly material?: string | undefined;
    readonly intendedUse?: string | undefined;
    readonly origin?: string | undefined;
  };
  readonly jurisdiction: Jurisdiction;
}

// A ranked candidate. The code is digits only: the API formats it (contract,
// Conventions).
export interface CandidateResult {
  readonly code: string;
  readonly title: string;
  readonly confidence: number;
  readonly reasoning: readonly { readonly title: string; readonly body: string }[];
}

export interface EvidenceResult {
  readonly kind: "tariff_text" | "ruling";
  readonly title: string;
  readonly reference: string;
  readonly excerpt: string;
  readonly sourceUrl?: string;
  readonly isSample: boolean;
}

export interface ClassificationResult {
  // The first candidate, ranked first. Digits only.
  readonly suggestedCode: string;
  readonly confidence: number;
  readonly candidates: readonly CandidateResult[];
  readonly evidence: readonly EvidenceResult[];
  readonly model: { readonly version: string; readonly isSample: boolean };
  // The steps of the finished run.
  readonly steps: readonly AgentRunStep[];
}

// The seam to the AI service (docs/decisions.md, Phase 5). Phase 5 binds the
// stub implementation. Phase 8 binds a client of the FastAPI service behind the
// same method, and changes creation to "create pending, run asynchronously" with
// the same agent_runs table. Nothing above this class knows which one it is.
export abstract class ClassificationEngine {
  abstract classify(input: ClassifyInput): Promise<ClassificationResult>;
}
