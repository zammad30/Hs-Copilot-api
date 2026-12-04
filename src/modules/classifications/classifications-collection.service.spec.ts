import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Clock } from "../../common/time/clock.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import type { TransactionRunner } from "../../database/transaction-runner.js";
import type { WorkspacesService } from "../workspaces/workspaces.service.js";
import type { ClassificationRepository, ClassificationRow } from "./classifications.repository.js";
import { listClassificationsQuerySchema } from "./classifications-collection.schemas.js";
import { ClassificationsCollectionService } from "./classifications-collection.service.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NOW = new Date("2026-03-01T12:00:00.000Z");
const DAY_MS = 24 * 3600 * 1000;
const ID = "00000000-0000-4000-8000-0000000000aa";
const USER = {
  userId: "u",
  workspaceId: WORKSPACE_ID,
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
  createdBy: "Mina",
  snapshot: null,
  createdAt: NOW,
  updatedAt: NOW,
  agentRunId: null,
};

function query(raw: Record<string, unknown> = {}) {
  return listClassificationsQuerySchema.parse(raw);
}

function harness(
  options: {
    total?: number;
    rows?: ClassificationRow[];
    found?: unknown;
    deleted?: number;
    retention?: number;
  } = {},
) {
  const tx = openTransaction({} as Database);
  const repository = {
    count: vi.fn().mockResolvedValue(options.total ?? 1),
    listPage: vi.fn().mockResolvedValue(options.rows ?? [ROW]),
    findById: vi.fn().mockResolvedValue("found" in options ? options.found : ROW),
    deleteById: vi.fn().mockResolvedValue(options.deleted ?? 1),
  };
  const workspaces = {
    getPlanLimits: vi
      .fn()
      .mockResolvedValue({ limits: { auditRetentionDays: options.retention ?? 30 } }),
  };
  const run = vi.fn((work: (transaction: typeof tx) => Promise<unknown>) => work(tx));
  const service = new ClassificationsCollectionService(
    repository as unknown as ClassificationRepository,
    { run } as unknown as TransactionRunner,
    { now: () => NOW } as unknown as Clock,
    workspaces as unknown as WorkspacesService,
  );
  return { service, repository, workspaces, run, tx };
}

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("ClassificationsCollectionService.list", () => {
  it("always filters by the workspace, the expiry cutoff of the plan and the sort", async () => {
    const h = harness();
    await h.service.list(USER, query());
    expect(h.repository.count).toHaveBeenCalledWith(WORKSPACE_ID, {
      createdAfter: new Date(NOW.getTime() - 30 * DAY_MS),
      sort: { field: "updatedAt", descending: true },
    });
    expect(h.repository.listPage).toHaveBeenCalledWith(
      WORKSPACE_ID,
      expect.objectContaining({ createdAfter: new Date(NOW.getTime() - 30 * DAY_MS) }),
      { limit: 20, offset: 0 },
    );
  });

  it("uses the retention of the plan: the cutoff moves with it", async () => {
    const h = harness({ retention: 365 });
    await h.service.list(USER, query());
    expect(h.repository.count.mock.calls[0]?.[1]).toMatchObject({
      createdAfter: new Date(NOW.getTime() - 365 * DAY_MS),
    });
  });

  it("passes every filter: statuses, the search terms and the expiring window", async () => {
    const h = harness();
    await h.service.list(
      USER,
      query({
        status: "approved,pending",
        search: "8518.30",
        expiring: "true",
        sort: "-confidence",
      }),
    );
    expect(h.repository.count.mock.calls[0]?.[1]).toEqual({
      createdAfter: new Date(NOW.getTime() - 30 * DAY_MS),
      expiringUntil: new Date(NOW.getTime() - 20 * DAY_MS),
      statuses: ["approved", "pending"],
      descriptionPattern: "%8518.30%",
      codeDigits: "851830",
      sort: { field: "confidence", descending: true },
    });
  });

  it("uses a 30 day expiring window on a long plan", async () => {
    const h = harness({ retention: 365 });
    await h.service.list(USER, query({ expiring: "true" }));
    expect(h.repository.count.mock.calls[0]?.[1]).toMatchObject({
      expiringUntil: new Date(NOW.getTime() - 335 * DAY_MS),
    });
  });

  it("ignores expiring=false and an empty status", async () => {
    const h = harness();
    await h.service.list(USER, query({ expiring: "false", status: "" }));
    const filter = h.repository.count.mock.calls[0]?.[1] as Record<string, unknown>;
    expect("expiringUntil" in filter).toBe(false);
    expect("statuses" in filter).toBe(false);
  });

  it("pages with the offset and returns the envelope with summaries", async () => {
    const h = harness({ total: 45 });
    const result = await h.service.list(USER, query({ page: "3", pageSize: "10" }));
    expect(h.repository.listPage.mock.calls[0]?.[2]).toEqual({ limit: 10, offset: 20 });
    expect(result).toMatchObject({ total: 45, page: 3, pageSize: 10 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: ID,
      suggestedCode: "8518.30.0000",
      candidates: [],
      evidence: [],
      auditTrail: [],
    });
    expect("path" in (result.items[0] ?? {})).toBe(false);
  });

  it.each([
    ["a page past the end", { page: "4", pageSize: "20" }, 45],
    ["an offset that is not a safe integer", { page: "9007199254740991", pageSize: "500" }, 45],
    ["an empty result", {}, 0],
  ])("returns an empty page for %s without the page query", async (_name, raw, total) => {
    const h = harness({ total });
    const result = await h.service.list(USER, query(raw));
    expect(result.items).toEqual([]);
    expect(result.total).toBe(total);
    expect(h.repository.listPage).not.toHaveBeenCalled();
  });
});

describe("ClassificationsCollectionService.remove", () => {
  it.each(["", "abc", "00000000-0000-4000-8000-0000000000AA"])(
    "answers 404 for the malformed id %j without a query",
    async (id) => {
      const h = harness();
      expect(await errorOf(h.service.remove(USER, id))).toMatchObject({ status: 404 });
      expect(h.run).not.toHaveBeenCalled();
      expect(h.workspaces.getPlanLimits).not.toHaveBeenCalled();
    },
  );

  it("locks the record with the expiry cutoff, deletes it, in one transaction", async () => {
    const h = harness();
    await h.service.remove(USER, ID);
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.repository.findById).toHaveBeenCalledWith(
      WORKSPACE_ID,
      ID,
      { lock: true, createdAfter: new Date(NOW.getTime() - 30 * DAY_MS) },
      h.tx,
    );
    expect(h.repository.deleteById).toHaveBeenCalledWith(WORKSPACE_ID, ID, h.tx);
  });

  it("answers 404 when nothing is found, and deletes nothing", async () => {
    const h = harness({ found: undefined });
    expect(await errorOf(h.service.remove(USER, ID))).toMatchObject({
      status: 404,
      code: "not_found",
    });
    expect(h.repository.deleteById).not.toHaveBeenCalled();
  });

  it("answers 404 when the delete removed no row", async () => {
    const h = harness({ deleted: 0 });
    expect(await errorOf(h.service.remove(USER, ID))).toMatchObject({ status: 404 });
  });
});
