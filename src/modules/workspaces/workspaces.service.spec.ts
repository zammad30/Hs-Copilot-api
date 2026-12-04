import { AppError } from "../../common/errors/app-error.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Clock } from "../../common/time/clock.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import type { MembersService } from "../members/members.service.js";
import { PlanCatalog } from "../plans/plan-catalog.js";
import type { UsageRepository } from "./usage.repository.js";
import { WorkspacesService } from "./workspaces.service.js";
import type { WorkspaceRepository, WorkspaceRow } from "./workspaces.repository.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NOW = new Date("2026-03-01T12:00:00.000Z");

interface Setup {
  row?: WorkspaceRow | undefined;
  now?: Date;
  counts?: { classificationsUsed: number; batchUploadsUsed: number };
  seats?: number;
  updated?: WorkspaceRow | undefined;
}

function harness(setup: Setup = {}) {
  const row: WorkspaceRow | undefined =
    "row" in setup
      ? setup.row
      : { id: WORKSPACE_ID, name: "Acme", defaultJurisdiction: "US_HTS", plan: "team" };
  const repository = {
    insert: vi.fn().mockResolvedValue(undefined),
    findById: vi.fn().mockResolvedValue(row),
    update: vi.fn().mockResolvedValue(setup.updated ?? row),
  };
  const usage = {
    read: vi
      .fn()
      .mockResolvedValue(setup.counts ?? { classificationsUsed: 0, batchUploadsUsed: 0 }),
  };
  const members = { countSeats: vi.fn().mockResolvedValue(setup.seats ?? 0) };
  const clock = { now: () => setup.now ?? NOW } as unknown as Clock;
  const service = new WorkspacesService(
    repository as unknown as WorkspaceRepository,
    usage as unknown as UsageRepository,
    members as unknown as MembersService,
    new PlanCatalog(),
    clock,
  );
  return { service, repository, usage, members };
}

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("WorkspacesService", () => {
  it("creates a workspace on the free plan with United States as the destination", async () => {
    const h = harness();
    const tx = openTransaction({} as Database);

    await h.service.createFree(WORKSPACE_ID, "Mina's workspace", NOW, tx);

    expect(h.repository.insert).toHaveBeenCalledTimes(1);
    expect(h.repository.insert).toHaveBeenCalledWith(
      WORKSPACE_ID,
      {
        name: "Mina's workspace",
        defaultJurisdiction: "US_HTS",
        plan: "free",
        createdAt: NOW,
      },
      tx,
    );
  });

  it("lets a repository failure through unchanged", async () => {
    const h = harness();
    const failure = new Error("insert failed");
    h.repository.insert.mockRejectedValue(failure);

    await expect(
      h.service.createFree(WORKSPACE_ID, "A", NOW, openTransaction({} as Database)),
    ).rejects.toBe(failure);
  });
});

describe("WorkspacesService.update", () => {
  const RENAMED: WorkspaceRow = {
    id: WORKSPACE_ID,
    name: "New name",
    defaultJurisdiction: "TR_GTIP",
    plan: "solo",
  };

  it("writes once with the time of the clock and returns the same body as GET", async () => {
    const h = harness({ updated: RENAMED, seats: 1 });

    const result = await h.service.update(WORKSPACE_ID, {
      name: "New name",
      defaultJurisdiction: "TR_GTIP",
    });

    expect(h.repository.update).toHaveBeenCalledTimes(1);
    expect(h.repository.update).toHaveBeenCalledWith(
      WORKSPACE_ID,
      { name: "New name", defaultJurisdiction: "TR_GTIP" },
      NOW,
    );
    expect(result).toMatchObject({
      id: WORKSPACE_ID,
      name: "New name",
      defaultJurisdiction: "TR_GTIP",
      plan: "solo",
      usage: { periodEnd: "2026-04-01T00:00:00.000Z", seatsUsed: 1 },
    });
    expect(h.usage.read).toHaveBeenCalledWith(WORKSPACE_ID, "2026-03");
  });

  it("writes only the field that was sent", async () => {
    const h = harness({ updated: RENAMED });
    await h.service.update(WORKSPACE_ID, { name: "New name" });
    expect(h.repository.update).toHaveBeenCalledWith(WORKSPACE_ID, { name: "New name" }, NOW);
  });

  it("writes nothing for an empty body and answers like GET", async () => {
    const h = harness();

    const result = await h.service.update(WORKSPACE_ID, {});

    expect(h.repository.update).not.toHaveBeenCalled();
    expect(h.repository.findById).toHaveBeenCalledWith(WORKSPACE_ID);
    expect(result.name).toBe("Acme");
  });

  it("answers not_found when the row is gone, for a write and for an empty body", async () => {
    const gone = harness({ updated: undefined, row: undefined });
    for (const input of [{ name: "X" }, {}]) {
      const error = await errorOf(gone.service.update(WORKSPACE_ID, input));
      expect(error).toMatchObject({ status: 404, code: "not_found" });
    }
  });
});

describe("WorkspacesService.getPlanLimits", () => {
  it.each([
    ["free", 5, false],
    ["solo", 500, false],
    ["team", 1300, true],
  ])("gives the plan and the limits of the %s workspace", async (plan, limit, secondApprover) => {
    const h = harness({
      row: { id: WORKSPACE_ID, name: "A", defaultJurisdiction: "US_HTS", plan },
    });
    const result = await h.service.getPlanLimits(WORKSPACE_ID);
    expect(result.plan).toBe(plan);
    expect(result.limits.classifications.limit).toBe(limit);
    expect(result.limits.secondApprover).toBe(secondApprover);
    expect(h.repository.findById).toHaveBeenCalledWith(WORKSPACE_ID);
    expect(h.usage.read).not.toHaveBeenCalled();
  });

  it("answers not_found when the row is missing", async () => {
    const error = await errorOf(harness({ row: undefined }).service.getPlanLimits(WORKSPACE_ID));
    expect(error).toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("WorkspacesService.get", () => {
  it("reads the lifetime row for the free plan and gives no periodEnd", async () => {
    const h = harness({
      row: { id: WORKSPACE_ID, name: "Acme", defaultJurisdiction: "EU_CN", plan: "free" },
      counts: { classificationsUsed: 3, batchUploadsUsed: 0 },
      seats: 1,
    });

    const result = await h.service.get(WORKSPACE_ID);

    expect(h.usage.read).toHaveBeenCalledWith(WORKSPACE_ID, "lifetime");
    expect(result.plan).toBe("free");
    expect(result.defaultJurisdiction).toBe("EU_CN");
    expect(result.usage).toEqual({ classificationsUsed: 3, batchUploadsUsed: 0, seatsUsed: 1 });
    expect(result.limits.classifications).toEqual({ limit: 5, period: "lifetime" });
  });

  it.each(["solo", "team"])(
    "reads the UTC month row of the clock for the %s plan and gives the periodEnd",
    async (plan) => {
      const h = harness({
        row: { id: WORKSPACE_ID, name: "Acme", defaultJurisdiction: "US_HTS", plan },
        now: new Date("2026-12-31T23:59:59.999Z"),
        counts: { classificationsUsed: 7, batchUploadsUsed: 2 },
        seats: 4,
      });

      const result = await h.service.get(WORKSPACE_ID);

      expect(h.usage.read).toHaveBeenCalledWith(WORKSPACE_ID, "2026-12");
      expect(result.usage).toEqual({
        classificationsUsed: 7,
        batchUploadsUsed: 2,
        seatsUsed: 4,
        periodEnd: "2027-01-01T00:00:00.000Z",
      });
    },
  );

  it("gets the seat count from MembersService with the time of the clock", async () => {
    const h = harness({ seats: 3 });
    await h.service.get(WORKSPACE_ID);
    expect(h.members.countSeats).toHaveBeenCalledTimes(1);
    expect(h.members.countSeats).toHaveBeenCalledWith(WORKSPACE_ID, NOW);
  });

  it("uses the workspace id it was given for every read", async () => {
    const h = harness();
    await h.service.get(WORKSPACE_ID);
    expect(h.repository.findById).toHaveBeenCalledWith(WORKSPACE_ID);
    expect(h.usage.read.mock.calls[0]?.[0]).toBe(WORKSPACE_ID);
  });

  it("answers not_found when the workspace row is missing, and reads nothing else", async () => {
    const h = harness({ row: undefined });
    const error = await errorOf(h.service.get(WORKSPACE_ID));
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 404, code: "not_found" });
    expect(h.usage.read).not.toHaveBeenCalled();
    expect(h.members.countSeats).not.toHaveBeenCalled();
  });

  it("treats a plan or destination outside the lists as an internal error", async () => {
    for (const row of [
      { id: WORKSPACE_ID, name: "A", defaultJurisdiction: "US_HTS", plan: "enterprise" },
      { id: WORKSPACE_ID, name: "A", defaultJurisdiction: "XX_NONE", plan: "free" },
    ]) {
      const error = await errorOf(harness({ row }).service.get(WORKSPACE_ID));
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(AppError);
    }
  });

  it("lets a repository failure through unchanged", async () => {
    const h = harness();
    const failure = new Error("read failed");
    h.usage.read.mockRejectedValue(failure);
    await expect(h.service.get(WORKSPACE_ID)).rejects.toBe(failure);
  });
});
