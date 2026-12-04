import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Database } from "../../database/database.tokens.js";
import { openTransaction } from "../../database/transaction.js";
import { PlanCatalog } from "../plans/plan-catalog.js";
import type { UsageRepository } from "./usage.repository.js";
import { UsageService } from "./usage.service.js";
import type { WorkspaceRepository, WorkspaceRow } from "./workspaces.repository.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NOW = new Date("2026-03-01T12:00:00.000Z");
const TX = openTransaction({} as Database);
const FREE: WorkspaceRow = {
  id: WORKSPACE_ID,
  name: "A",
  defaultJurisdiction: "US_HTS",
  plan: "free",
};

interface Setup {
  row?: WorkspaceRow | undefined;
  // What the conditional upsert answers: a new count, or undefined for a refusal.
  within?: number | undefined;
  used?: number;
}

function harness(setup: Setup = {}) {
  const row = "row" in setup ? setup.row : FREE;
  const workspaces = { findById: vi.fn().mockResolvedValue(row) };
  const usage = {
    addClassificationsWithin: vi.fn().mockResolvedValue("within" in setup ? setup.within : 1),
    addClassifications: vi.fn().mockResolvedValue(undefined),
    read: vi.fn().mockResolvedValue({ classificationsUsed: setup.used ?? 0, batchUploadsUsed: 0 }),
  };
  const service = new UsageService(
    workspaces as unknown as WorkspaceRepository,
    usage as unknown as UsageRepository,
    new PlanCatalog(),
  );
  return { service, workspaces, usage };
}

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("UsageService.consumeClassifications", () => {
  it("on a lifetime plan judges the lifetime row first, then adds to the month row", async () => {
    const h = harness({ within: 3 });
    const order: string[] = [];
    h.usage.addClassificationsWithin.mockImplementation((_w, key: string) => {
      order.push(`within ${key}`);
      return Promise.resolve(3);
    });
    h.usage.addClassifications.mockImplementation((_w, key: string) => {
      order.push(`add ${key}`);
      return Promise.resolve();
    });

    await h.service.consumeClassifications(WORKSPACE_ID, 1, NOW, TX);

    expect(order).toEqual(["within lifetime", "add 2026-03"]);
    expect(h.usage.addClassificationsWithin).toHaveBeenCalledWith(
      WORKSPACE_ID,
      "lifetime",
      1,
      5,
      TX,
    );
    expect(h.usage.addClassifications).toHaveBeenCalledWith(WORKSPACE_ID, "2026-03", 1, TX);
  });

  it.each([
    ["solo", 500],
    ["team", 1300],
  ])(
    "on the %s plan still takes the lifetime row first, adds to it, and judges the month row",
    async (plan, limit) => {
      const h = harness({ row: { ...FREE, plan } });
      const order: string[] = [];
      h.usage.addClassifications.mockImplementation((_w, key: string) => {
        order.push(`add ${key}`);
        return Promise.resolve();
      });
      h.usage.addClassificationsWithin.mockImplementation((_w, key: string) => {
        order.push(`within ${key}`);
        return Promise.resolve(1);
      });

      await h.service.consumeClassifications(WORKSPACE_ID, 2, NOW, TX);

      expect(order).toEqual(["add lifetime", "within 2026-03"]);
      expect(h.usage.addClassificationsWithin).toHaveBeenCalledWith(
        WORKSPACE_ID,
        "2026-03",
        2,
        limit,
        TX,
      );
    },
  );

  it("uses the month of the given time, also across the year boundary", async () => {
    const h = harness({ row: { ...FREE, plan: "team" } });
    await h.service.consumeClassifications(
      WORKSPACE_ID,
      1,
      new Date("2026-12-31T23:59:59.999Z"),
      TX,
    );
    expect(h.usage.addClassificationsWithin.mock.calls[0]?.[1]).toBe("2026-12");
  });

  it("refuses with plan_limit_reached and the current count of the judged period", async () => {
    const h = harness({ within: undefined, used: 5 });

    const error = await errorOf(h.service.consumeClassifications(WORKSPACE_ID, 1, NOW, TX));

    expect(error).toMatchObject({
      status: 403,
      code: "plan_limit_reached",
      details: { reason: "classifications", limit: 5, used: 5 },
    });
    expect(h.usage.read).toHaveBeenCalledWith(WORKSPACE_ID, "lifetime", TX);
    expect(h.usage.addClassifications).not.toHaveBeenCalled();
  });

  it("refuses an amount above the limit without touching a counter", async () => {
    const h = harness();
    const error = await errorOf(h.service.consumeClassifications(WORKSPACE_ID, 6, NOW, TX));
    expect(error).toMatchObject({ status: 403, details: { reason: "classifications", limit: 5 } });
    expect(h.usage.addClassificationsWithin).not.toHaveBeenCalled();
    expect(h.usage.addClassifications).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Number.NaN])(
    "refuses the amount %s as a programming error",
    async (amount) => {
      const h = harness();
      const error = await errorOf(h.service.consumeClassifications(WORKSPACE_ID, amount, NOW, TX));
      expect(error).toBeInstanceOf(RangeError);
      expect(h.workspaces.findById).not.toHaveBeenCalled();
    },
  );

  it("answers not_found when the workspace is gone", async () => {
    const h = harness({ row: undefined });
    const error = await errorOf(h.service.consumeClassifications(WORKSPACE_ID, 1, NOW, TX));
    expect(error).toMatchObject({ status: 404, code: "not_found" });
  });

  it("treats a plan outside the list as an internal error", async () => {
    const h = harness({ row: { ...FREE, plan: "enterprise" } });
    const error = await errorOf(h.service.consumeClassifications(WORKSPACE_ID, 1, NOW, TX));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toMatchObject({ status: expect.anything() });
  });

  it("reads the plan inside the caller's transaction", async () => {
    const h = harness();
    await h.service.consumeClassifications(WORKSPACE_ID, 1, NOW, TX);
    expect(h.workspaces.findById).toHaveBeenCalledWith(WORKSPACE_ID, TX);
  });
});
