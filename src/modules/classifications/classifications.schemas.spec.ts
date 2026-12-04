import type { ClassificationRow } from "./classifications.repository.js";
import {
  classificationResponseSchema,
  createClassificationSchema,
  toClassificationResponse,
} from "./classifications.schemas.js";

const T0 = new Date("2026-03-01T12:00:00.000Z");

describe("createClassificationSchema", () => {
  const VALID = {
    description: "Wireless headphones",
    attributes: { material: "plastic", intendedUse: "music", origin: "CN" },
    jurisdiction: "US_HTS",
  };

  function issuesOf(value: unknown): { path: string; message: string }[] {
    const result = createClassificationSchema.safeParse(value);
    return result.success
      ? []
      : result.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        }));
  }

  it("accepts a full body and trims the description", () => {
    const parsed = createClassificationSchema.parse({ ...VALID, description: "  Headphones \n" });
    expect(parsed.description).toBe("Headphones");
    expect(parsed.attributes).toEqual(VALID.attributes);
  });

  it("accepts an empty attributes object and the edges of the limits", () => {
    expect(createClassificationSchema.safeParse({ ...VALID, attributes: {} }).success).toBe(true);
    expect(
      createClassificationSchema.safeParse({
        ...VALID,
        description: "d".repeat(1000),
        attributes: { material: "m".repeat(200) },
      }).success,
    ).toBe(true);
  });

  it.each([
    ["", undefined],
    ["   ", undefined],
    ["\n\t", undefined],
    [" wood ", "wood"],
  ])("stores the attribute %j as %j (blank means absent)", (input, stored) => {
    const parsed = createClassificationSchema.parse({ ...VALID, attributes: { material: input } });
    expect(parsed.attributes.material).toBe(stored);
  });

  it.each([
    ["an unknown top level field (sku)", { ...VALID, sku: "A1" }, "sku"],
    ["an unknown attribute", { ...VALID, attributes: { colour: "red" } }, "attributes.colour"],
    ["a missing attributes object", { ...VALID, attributes: undefined }, "attributes"],
    ["a missing description", { ...VALID, description: undefined }, "description"],
    ["an empty description", { ...VALID, description: "" }, "description"],
    ["a blank description", { ...VALID, description: "   " }, "description"],
    [
      "a description of 1001 characters",
      { ...VALID, description: "d".repeat(1001) },
      "description",
    ],
    ["a NUL in the description", { ...VALID, description: "a\u0000b" }, "description"],
    [
      "an attribute of 201 characters",
      { ...VALID, attributes: { origin: "o".repeat(201) } },
      "attributes.origin",
    ],
    [
      "a NUL in an attribute",
      { ...VALID, attributes: { material: "a\u0000" } },
      "attributes.material",
    ],
    ["an unknown destination", { ...VALID, jurisdiction: "XX_NONE" }, "jurisdiction"],
    ["a missing destination", { ...VALID, jurisdiction: undefined }, "jurisdiction"],
    [
      "an attribute that is not text",
      { ...VALID, attributes: { material: 5 } },
      "attributes.material",
    ],
  ])("refuses %s", (_name, value, path) => {
    expect(issuesOf(value).some((issue) => issue.path === path)).toBe(true);
  });

  it("gives the issue message Unknown field for an unknown key", () => {
    expect(issuesOf({ ...VALID, plan: "team" })).toEqual([
      { path: "plan", message: "Unknown field" },
    ]);
  });
});

describe("toClassificationResponse", () => {
  const ROW: ClassificationRow = {
    id: "a1b2c3d4-0000-4000-8000-000000000001",
    workspaceId: "w-1",
    description: "Headphones",
    sku: null,
    material: "plastic",
    intendedUse: null,
    origin: null,
    jurisdiction: "US_HTS",
    suggestedCode: "8518300000",
    finalCode: "8517130000",
    overridden: true,
    confidence: 88.5,
    status: "approved",
    candidates: [
      {
        code: "8518300000",
        title: "Headphones (sample)",
        confidence: 88.5,
        reasoning: [{ title: "Why", body: "Because" }],
      },
    ],
    evidence: [{ kind: "ruling", title: "R", reference: "S-1", excerpt: "x", isSample: true }],
    path: [{ level: "chapter", code: "85", title: "Chapter 85", isSample: true }],
    model: { version: "stub-1", isSample: true },
    createdBy: "Mina Lee",
    snapshot: null,
    createdAt: T0,
    updatedAt: new Date(T0.getTime() + 1000),
    agentRunId: "run-1",
  };
  const AUDIT = [
    {
      id: "e1",
      at: T0,
      actor: "Mina Lee",
      action: "created" as const,
      detail: "Classification created",
    },
  ];

  it("builds the full record: dotted codes, the audit trail, the path and expiresAt", () => {
    const body = classificationResponseSchema.parse(
      toClassificationResponse({ row: ROW, auditTrail: AUDIT, retentionDays: 30 }),
    );
    expect(body).toMatchObject({
      suggestedCode: "8518.30.0000",
      finalCode: "8517.13.0000",
      overridden: true,
      confidence: 88.5,
      attributes: { material: "plastic" },
      createdAt: "2026-03-01T12:00:00.000Z",
      updatedAt: "2026-03-01T12:00:01.000Z",
      expiresAt: "2026-03-31T12:00:00.000Z",
      model: { version: "stub-1", isSample: true },
      agentRunId: "run-1",
    });
    expect(body.candidates[0]?.code).toBe("8518.30.0000");
    expect(body.auditTrail).toEqual([
      {
        id: "e1",
        at: "2026-03-01T12:00:00.000Z",
        actor: "Mina Lee",
        action: "created",
        detail: "Classification created",
      },
    ]);
    expect(body.path).toHaveLength(1);
    expect("sku" in body).toBe(false);
    expect("intendedUse" in body.attributes).toBe(false);
  });

  it("moves expiresAt with the retention of the plan", () => {
    const body = (days: number) =>
      classificationResponseSchema.parse(
        toClassificationResponse({ row: ROW, auditTrail: [], retentionDays: days }),
      ).expiresAt;
    expect(body(30)).toBe("2026-03-31T12:00:00.000Z");
    expect(body(365)).toBe("2027-03-01T12:00:00.000Z");
  });

  it("builds a summary without an audit trail: empty arrays and no path", () => {
    const body = classificationResponseSchema.parse(
      toClassificationResponse({ row: ROW, auditTrail: undefined, retentionDays: 30 }),
    );
    expect(body.candidates).toEqual([]);
    expect(body.evidence).toEqual([]);
    expect(body.auditTrail).toEqual([]);
    expect("path" in body).toBe(false);
    expect(body.suggestedCode).toBe("8518.30.0000");
  });

  it("keeps the placeholder of a working run: an empty code, no final code, no model, no path", () => {
    const working: ClassificationRow = {
      ...ROW,
      suggestedCode: "",
      finalCode: null,
      overridden: false,
      confidence: 0,
      status: "pending",
      candidates: [],
      evidence: [],
      path: null,
      model: null,
    };
    const body = classificationResponseSchema.parse(
      toClassificationResponse({ row: working, auditTrail: [], retentionDays: 30 }),
    );
    expect(body.suggestedCode).toBe("");
    expect("finalCode" in body).toBe(false);
    expect("model" in body).toBe(false);
    expect("path" in body).toBe(false);
  });

  it("omits agentRunId when the record has no run", () => {
    const body = classificationResponseSchema.parse(
      toClassificationResponse({
        row: { ...ROW, agentRunId: null },
        auditTrail: [],
        retentionDays: 30,
      }),
    );
    expect("agentRunId" in body).toBe(false);
  });
});
