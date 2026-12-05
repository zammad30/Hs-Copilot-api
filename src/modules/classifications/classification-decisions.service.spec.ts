import { AppError } from "../../common/errors/app-error.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import type { IdGenerator } from "../../common/ids/id-generator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Clock } from "../../common/time/clock.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import type { TransactionRunner } from "../../database/transaction-runner.js";
import type { MembersService } from "../members/members.service.js";
import type { ReviewRulesService } from "../review-rules/review-rules.service.js";
import type { TariffRepository } from "../tariff/tariff.repository.js";
import { TariffService } from "../tariff/tariff.service.js";
import type { WorkspacesService } from "../workspaces/workspaces.service.js";
import type { DecisionInput } from "./classification-decisions.schemas.js";
import { ClassificationDecisionsService } from "./classification-decisions.service.js";
import type { ClassificationRepository, ClassificationRow } from "./classifications.repository.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NOW = new Date("2026-03-01T12:00:00.000Z");
const ID = "00000000-0000-4000-8000-0000000000aa";
const ASSIGNEE_ID = "00000000-0000-4000-8000-0000000000bb";
const USER = {
  userId: "u",
  workspaceId: WORKSPACE_ID,
  name: "Mina Patel",
  role: "reviewer",
} as unknown as AuthenticatedUser;

const ROW: ClassificationRow = {
  id: ID,
  workspaceId: WORKSPACE_ID,
  description: "Headphones",
  sku: null,
  material: null,
  intendedUse: null,
  origin: null,
  jurisdiction: "US_HTS",
  suggestedCode: "8518300000",
  finalCode: null,
  overridden: false,
  confidence: 88.5,
  status: "needs_review",
  candidates: [],
  evidence: [],
  path: null,
  model: null,
  createdBy: "Jordan",
  snapshot: null,
  createdAt: NOW,
  updatedAt: NOW,
  agentRunId: null,
};

// No imported tariff data: the sample behavior of Phase 5 (length rule only).
const noTariffData = {
  findCurrentEdition: vi.fn().mockResolvedValue(undefined),
} as unknown as TariffRepository;

function harness(
  options: {
    row?: ClassificationRow | undefined;
    isReasonRequired?: boolean;
    assignee?: string | undefined;
    tariffData?: TariffRepository;
  } = {},
) {
  const tx = openTransaction({} as Database);
  const row = "row" in options ? options.row : ROW;
  const repository = {
    findById: vi.fn().mockResolvedValue(row),
    updateDecision: vi.fn().mockResolvedValue(1),
    insertAuditEntry: vi.fn().mockResolvedValue(undefined),
    listAuditEntries: vi.fn().mockResolvedValue([]),
  };
  const run = vi.fn((work: (transaction: typeof tx) => Promise<unknown>) => work(tx));
  const reviewRules = {
    get: vi.fn().mockResolvedValue({ requireOverrideReason: options.isReasonRequired ?? true }),
  };
  const members = {
    findActiveMemberName: vi
      .fn()
      .mockResolvedValue("assignee" in options ? options.assignee : "Jordan Lee"),
  };
  const service = new ClassificationDecisionsService(
    repository as unknown as ClassificationRepository,
    { run } as unknown as TransactionRunner,
    { now: () => NOW } as unknown as Clock,
    { newId: () => "00000000-0000-4000-8000-0000000000cc" } as unknown as IdGenerator,
    new TariffService(options.tariffData ?? noTariffData),
    {
      getPlanLimits: vi.fn().mockResolvedValue({ limits: { auditRetentionDays: 30 } }),
    } as unknown as WorkspacesService,
    reviewRules as unknown as ReviewRulesService,
    members as unknown as MembersService,
  );
  return { service, repository, reviewRules, members, tx };
}

async function errorOf(action: Promise<unknown>): Promise<AppError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected an AppError");
}

function issuePaths(error: AppError): string[] {
  const details = error.details as { issues: { path: string }[] };
  return details.issues.map((issue) => issue.path);
}

describe("ClassificationDecisionsService.decide", () => {
  it("is a 404 for a malformed id without a query, and for a missing or expired record", async () => {
    const malformed = harness();
    const error = await errorOf(malformed.service.decide(USER, "nope", { action: "undo" }));
    expect([error.status, error.code]).toEqual([404, "not_found"]);
    expect(malformed.repository.findById).not.toHaveBeenCalled();

    const missing = harness({ row: undefined });
    expect((await errorOf(missing.service.decide(USER, ID, { action: "undo" }))).status).toBe(404);
    expect(missing.repository.findById).toHaveBeenCalledWith(
      WORKSPACE_ID,
      ID,
      { lock: true, createdAfter: new Date("2026-01-30T12:00:00.000Z") },
      missing.tx,
    );
  });

  it.each([
    ["approve with a short code", { action: "approve", code: "8518.30" }, ["code"]],
    ["override with a non-code", { action: "override", code: "abc", reason: "x" }, ["code"]],
    ["override without a reason", { action: "override", code: "8518.30.0000" }, ["reason"]],
    ["override with both wrong", { action: "override", code: "85" }, ["code", "reason"]],
  ] as [string, DecisionInput, string[]][])("is a 422 for %s", async (_name, input, paths) => {
    const h = harness();
    const error = await errorOf(h.service.decide(USER, ID, input));
    expect([error.status, error.code]).toEqual([422, "validation_error"]);
    expect(issuePaths(error)).toEqual(paths);
    expect(h.repository.updateDecision).not.toHaveBeenCalled();
  });

  it("accepts an override without a reason when the workspace does not require one", async () => {
    const h = harness({ isReasonRequired: false });
    await h.service.decide(USER, ID, { action: "override", code: "8518.30.0000" });
    expect(h.repository.updateDecision).toHaveBeenCalledTimes(1);
  });

  it("reads the review rules only for an override", async () => {
    const h = harness();
    await h.service.decide(USER, ID, { action: "approve" });
    expect(h.reviewRules.get).not.toHaveBeenCalled();
  });

  it("checks the code with the length of the destination of the record", async () => {
    const turkey = harness({
      row: { ...ROW, jurisdiction: "TR_GTIP", suggestedCode: "851830000000" },
    });
    const error = await errorOf(
      turkey.service.decide(USER, ID, { action: "approve", code: "8518300000" }),
    );
    expect(issuePaths(error)).toEqual(["code"]);
    await turkey.service.decide(USER, ID, { action: "approve", code: "8518.30.000000" });
    expect(turkey.repository.updateDecision).toHaveBeenCalledTimes(1);
  });

  describe("with imported tariff data", () => {
    function withData() {
      const tariffData = {
        findCurrentEdition: vi.fn().mockResolvedValue({ editionLabel: "E", source: "USITC HTS" }),
        hasLeaf: vi.fn((_jurisdiction: string, code: string) =>
          Promise.resolve(code === "8518302000"),
        ),
        findLines: vi.fn().mockResolvedValue([]),
      };
      return { tariffData, ...harness({ tariffData: tariffData as unknown as TariffRepository }) };
    }

    it.each([
      ["approve", { action: "approve", code: "8518.30.9999" }],
      ["override", { action: "override", code: "8518.30.9999", reason: "Because" }],
    ] as const)("is a 422 on `code` for an unknown code in %s", async (_name, input) => {
      const h = withData();

      const error = await errorOf(h.service.decide(USER, ID, input));

      expect(issuePaths(error)).toEqual(["code"]);
      expect(error.details).toEqual({
        issues: [{ path: "code", message: "Unknown code for this destination" }],
      });
      expect(h.repository.updateDecision).not.toHaveBeenCalled();
    });

    it("reports an unknown code and a missing reason together", async () => {
      const h = withData();

      const error = await errorOf(
        h.service.decide(USER, ID, { action: "override", code: "8518309999" }),
      );

      expect(issuePaths(error)).toEqual(["code", "reason"]);
    });

    it("accepts a code that is a leaf line and loads the path lines on the transaction", async () => {
      const h = withData();

      await h.service.decide(USER, ID, { action: "approve", code: "8518.30.2000" });

      expect(h.tariffData.hasLeaf).toHaveBeenCalledWith("US_HTS", "8518302000", h.tx);
      expect(h.tariffData.findLines).toHaveBeenCalledWith("US_HTS", expect.any(Array), h.tx);
      expect(h.repository.updateDecision).toHaveBeenCalledTimes(1);
    });

    it("does not look up a code for an approve without one, a reject or an undo", async () => {
      const h = withData();

      await h.service.decide(USER, ID, { action: "approve" });
      await h.service.decide(USER, ID, { action: "reject", reason: "No" });

      expect(h.tariffData.hasLeaf).not.toHaveBeenCalled();
    });

    it("keeps the length rule for a destination without data", async () => {
      const h = harness({
        tariffData: {
          findCurrentEdition: vi.fn().mockResolvedValue(undefined),
          hasLeaf: vi.fn(),
        } as unknown as TariffRepository,
      });

      await h.service.decide(USER, ID, { action: "approve", code: "8518.30.9999" });

      expect(h.repository.updateDecision).toHaveBeenCalledTimes(1);
    });
  });

  it("is a 422 for an assignee who is not an active member of the workspace", async () => {
    const h = harness({ assignee: undefined });
    const error = await errorOf(
      h.service.decide(USER, ID, {
        action: "request_info",
        assigneeId: ASSIGNEE_ID,
        note: undefined,
      }),
    );
    expect(issuePaths(error)).toEqual(["assigneeId"]);
    expect(h.members.findActiveMemberName).toHaveBeenCalledWith(WORKSPACE_ID, ASSIGNEE_ID, h.tx);
  });

  it("is a 409 invalid_state while the run works, after the 422 checks", async () => {
    const working = harness({ row: { ...ROW, suggestedCode: "", status: "pending" } });
    const error = await errorOf(working.service.decide(USER, ID, { action: "approve" }));
    expect([error.status, error.code]).toEqual([409, "invalid_state"]);

    const bad = harness({ row: { ...ROW, suggestedCode: "", status: "pending" } });
    const invalid = await errorOf(bad.service.decide(USER, ID, { action: "approve", code: "85" }));
    expect(invalid.status).toBe(422);
  });

  it("is a 409 nothing_to_undo without a snapshot and writes nothing", async () => {
    const h = harness();
    const error = await errorOf(h.service.decide(USER, ID, { action: "undo" }));
    expect([error.status, error.code]).toEqual([409, "nothing_to_undo"]);
    expect(h.repository.updateDecision).not.toHaveBeenCalled();
    expect(h.repository.insertAuditEntry).not.toHaveBeenCalled();
  });

  it("writes the state, the snapshot and exactly one audit entry by the actor, in the transaction", async () => {
    const h = harness();
    h.repository.findById.mockResolvedValueOnce(ROW).mockResolvedValueOnce({
      ...ROW,
      status: "approved",
      finalCode: "8518300000",
    });
    const response = await h.service.decide(USER, ID, { action: "approve" });

    expect(h.repository.updateDecision).toHaveBeenCalledWith(
      WORKSPACE_ID,
      ID,
      expect.objectContaining({
        next: expect.objectContaining({ status: "approved", finalCode: "8518300000" }),
        snapshot: expect.objectContaining({ status: "needs_review", finalCode: null }),
        now: NOW,
      }),
      h.tx,
    );
    expect(h.repository.insertAuditEntry).toHaveBeenCalledTimes(1);
    expect(h.repository.insertAuditEntry).toHaveBeenCalledWith(
      WORKSPACE_ID,
      expect.objectContaining({
        classificationId: ID,
        actor: "Mina Patel",
        action: "approved",
        at: NOW,
      }),
      h.tx,
    );
    expect(response.status).toBe("approved");
    expect(response.finalCode).toBe("8518.30.0000");
  });

  it("is a 404 when the update changes no row", async () => {
    const h = harness();
    h.repository.updateDecision.mockResolvedValue(0);
    expect((await errorOf(h.service.decide(USER, ID, { action: "approve" }))).status).toBe(404);
    expect(h.repository.insertAuditEntry).not.toHaveBeenCalled();
  });
});
