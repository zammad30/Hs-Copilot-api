import { z } from "zod";
import {
  ATTRIBUTE_MAX,
  AUDIT_ACTIONS,
  CLASSIFICATION_STATUSES,
  DESCRIPTION_MAX,
} from "../../common/classification/classification-constants.js";
import { expiresAtOf } from "../../common/classification/classification-expiry.js";
import { formatHsCode } from "../../common/hs-code/hs-code.js";
import { JURISDICTIONS } from "../../common/jurisdictions/jurisdiction.js";
import { strictObject } from "../../common/pipes/strict-object.js";
import { textSchema } from "../../common/pipes/text-schema.js";
import type { ClassificationRow, StoredAuditEntry } from "./classifications.repository.js";

const NUL = "\0";

// An attribute that is blank after trimming is the same as no attribute (contract,
// Endpoints, POST /classifications), so it is stored as absent.
const optionalAttribute = z
  .string()
  .trim()
  .max(ATTRIBUTE_MAX)
  .refine((value) => !value.includes(NUL), { error: "Invalid character" })
  .transform((value) => (value === "" ? undefined : value))
  .optional();

// Body of POST /classifications. `attributes` is required, an empty object is
// fine. Any other field (sku is set by batch upload only) is 422.
export const createClassificationSchema = strictObject({
  description: textSchema({ max: DESCRIPTION_MAX }),
  attributes: strictObject({
    material: optionalAttribute,
    intendedUse: optionalAttribute,
    origin: optionalAttribute,
  }),
  jurisdiction: z.enum(JURISDICTIONS),
});

export type CreateClassificationInput = z.infer<typeof createClassificationSchema>;

export const createClassificationResponseSchema = z.strictObject({
  classificationId: z.string(),
  agentRunId: z.string(),
});

export type CreateClassificationResponse = z.infer<typeof createClassificationResponseSchema>;

const pathLevelResponseSchema = z.strictObject({
  level: z.enum(["chapter", "heading", "subheading", "national"]),
  code: z.string(),
  title: z.string(),
  isSample: z.boolean().optional(),
});

// The Classification of the contract (Types). Strict, so an extra field fails
// instead of reaching a client.
export const classificationResponseSchema = z.strictObject({
  id: z.string(),
  workspaceId: z.string(),
  description: z.string(),
  sku: z.string().optional(),
  attributes: z.strictObject({
    material: z.string().optional(),
    intendedUse: z.string().optional(),
    origin: z.string().optional(),
  }),
  jurisdiction: z.enum(JURISDICTIONS),
  suggestedCode: z.string(),
  finalCode: z.string().optional(),
  overridden: z.boolean(),
  confidence: z.number(),
  status: z.enum(CLASSIFICATION_STATUSES),
  candidates: z.array(
    z.strictObject({
      code: z.string(),
      title: z.string(),
      confidence: z.number(),
      reasoning: z.array(z.strictObject({ title: z.string(), body: z.string() })),
    }),
  ),
  evidence: z.array(
    z.strictObject({
      kind: z.enum(["tariff_text", "ruling"]),
      title: z.string(),
      reference: z.string(),
      excerpt: z.string(),
      sourceUrl: z.string().optional(),
      isSample: z.boolean().optional(),
    }),
  ),
  auditTrail: z.array(
    z.strictObject({
      id: z.string(),
      at: z.iso.datetime(),
      actor: z.string(),
      action: z.enum(AUDIT_ACTIONS),
      detail: z.string(),
    }),
  ),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  createdBy: z.string(),
  model: z.strictObject({ version: z.string(), isSample: z.boolean().optional() }).optional(),
  expiresAt: z.iso.datetime(),
  path: z.array(pathLevelResponseSchema).optional(),
  agentRunId: z.string().optional(),
});

export type ClassificationResponse = z.infer<typeof classificationResponseSchema>;

function orAbsent<K extends string>(key: K, value: string | null) {
  return value === null ? {} : { [key]: value };
}

export interface ClassificationView {
  readonly row: ClassificationRow;
  // The audit trail for the full record, or undefined for a list summary: empty
  // candidates, evidence and audit trail, and no path (contract, Lists).
  readonly auditTrail: readonly StoredAuditEntry[] | undefined;
  // The retention of the workspace's current plan, which moves expiresAt.
  readonly retentionDays: number;
}

// Builds the response from a row. Codes are digits in the database and dotted in
// the API (contract, Conventions). The output still goes through the strict
// schema in the service.
export function toClassificationResponse(view: ClassificationView): unknown {
  const { row, auditTrail } = view;
  const isFull = auditTrail !== undefined;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    description: row.description,
    ...orAbsent("sku", row.sku),
    attributes: {
      ...orAbsent("material", row.material),
      ...orAbsent("intendedUse", row.intendedUse),
      ...orAbsent("origin", row.origin),
    },
    jurisdiction: row.jurisdiction,
    suggestedCode: row.suggestedCode === "" ? "" : formatHsCode(row.suggestedCode),
    ...(row.finalCode === null ? {} : { finalCode: formatHsCode(row.finalCode) }),
    overridden: row.overridden,
    confidence: row.confidence,
    status: row.status,
    candidates: isFull
      ? row.candidates.map((candidate) => ({ ...candidate, code: formatHsCode(candidate.code) }))
      : [],
    evidence: isFull ? row.evidence : [],
    auditTrail: (auditTrail ?? []).map((entry) => ({
      id: entry.id,
      at: entry.at.toISOString(),
      actor: entry.actor,
      action: entry.action,
      detail: entry.detail,
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.createdBy,
    ...(row.model === null ? {} : { model: row.model }),
    expiresAt: expiresAtOf(row.createdAt, view.retentionDays).toISOString(),
    ...(isFull && row.path !== null ? { path: row.path } : {}),
    ...(row.agentRunId === null ? {} : { agentRunId: row.agentRunId }),
  };
}
