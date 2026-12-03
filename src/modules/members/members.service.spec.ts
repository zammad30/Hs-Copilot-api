import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import type { Clock } from "../../common/time/clock.js";
import type { TransactionRunner } from "../../database/transaction-runner.js";
import { AppError } from "../../common/errors/app-error.js";
import type { AuthService } from "../auth/auth.service.js";
import type { IdGenerator } from "../../common/ids/id-generator.js";
import type { TokenGenerator } from "../../common/tokens/token-generator.js";
import { PlanCatalog } from "../plans/plan-catalog.js";
import { MembersService } from "./members.service.js";
import type { MemberRepository, MemberRow } from "./members.repository.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const MEMBER_ID = "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11";
const NOW = new Date("2026-03-01T12:00:00.000Z");

// A runner that runs the work at once with an open handle, and records when the
// work has ended, so a test can tell whether an error was mapped after it.
function fakeRunner() {
  const tx = openTransaction({} as Database);
  const events: string[] = [];
  const run = vi.fn(async (work: (transaction: typeof tx) => Promise<unknown>) => {
    try {
      return await work(tx);
    } finally {
      events.push("run-ended");
    }
  });
  return { runner: { run } as unknown as TransactionRunner, run, tx, events };
}

const CLOCK = { now: () => NOW } as unknown as Clock;

function serviceOf(
  repository: object,
  runner: TransactionRunner = fakeRunner().runner,
  auth: object = {},
) {
  return new MembersService(
    repository as unknown as MemberRepository,
    runner,
    CLOCK,
    auth as unknown as AuthService,
    {} as unknown as IdGenerator,
    {} as unknown as TokenGenerator,
    new PlanCatalog(),
  );
}

describe("MembersService", () => {
  it("creates the first member as an admin with the given time", async () => {
    const insertActive = vi.fn().mockResolvedValue(undefined);
    const service = serviceOf({ insertActive });
    const tx = openTransaction({} as Database);

    await service.createFirstAdmin(
      WORKSPACE_ID,
      { memberId: MEMBER_ID, email: "mina@example.test" },
      NOW,
      tx,
    );

    expect(insertActive).toHaveBeenCalledTimes(1);
    expect(insertActive).toHaveBeenCalledWith(
      WORKSPACE_ID,
      { id: MEMBER_ID, email: "mina@example.test", role: "admin", now: NOW },
      tx,
    );
  });

  describe("list", () => {
    const ACTIVE_AT = new Date("2026-03-01T11:59:30.123Z");
    const ACTIVE_ROW: MemberRow = {
      id: MEMBER_ID,
      name: "Mina Lee",
      email: "mina@example.test",
      role: "admin",
      status: "active",
      lastActiveAt: ACTIVE_AT,
    };
    const INVITED_ROW: MemberRow = {
      id: "1d3c8a7e-5f55-4a0e-9f2b-3d7e6b1a4c22",
      name: "new@example.test",
      email: "new@example.test",
      role: "analyst",
      status: "invited",
      lastActiveAt: null,
    };
    const ROWS: MemberRow[] = [ACTIVE_ROW, INVITED_ROW];

    function serviceWith(total: number, rows: MemberRow[] = ROWS) {
      const count = vi.fn().mockResolvedValue(total);
      const listPage = vi.fn().mockResolvedValue(rows);
      const service = serviceOf({ count, listPage });
      return { service, count, listPage };
    }

    it("returns the envelope with the page numbers of the query", async () => {
      const { service, count, listPage } = serviceWith(2);

      const result = await service.list(WORKSPACE_ID, { page: 1, pageSize: 20 });

      expect(count).toHaveBeenCalledWith(WORKSPACE_ID);
      expect(listPage).toHaveBeenCalledWith(WORKSPACE_ID, { limit: 20, offset: 0 });
      expect(result).toEqual({
        items: [
          {
            id: MEMBER_ID,
            name: "Mina Lee",
            email: "mina@example.test",
            role: "admin",
            status: "active",
            lastActiveAt: "2026-03-01T11:59:30.123Z",
          },
          {
            id: "1d3c8a7e-5f55-4a0e-9f2b-3d7e6b1a4c22",
            name: "new@example.test",
            email: "new@example.test",
            role: "analyst",
            status: "invited",
          },
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      });
    });

    it("leaves lastActiveAt out for an invited member even if a value is stored", async () => {
      const invited: MemberRow = { ...INVITED_ROW, lastActiveAt: ACTIVE_AT };
      const { service } = serviceWith(1, [invited]);

      const result = await service.list(WORKSPACE_ID, { page: 1, pageSize: 20 });

      expect(result.items[0]).not.toHaveProperty("lastActiveAt");
    });

    it("skips the page query when the page is past the end", async () => {
      const { service, listPage } = serviceWith(2);

      const result = await service.list(WORKSPACE_ID, { page: 2, pageSize: 2 });

      expect(listPage).not.toHaveBeenCalled();
      expect(result).toEqual({ items: [], total: 2, page: 2, pageSize: 2 });
    });

    it("skips the page query when the offset is not a safe integer", async () => {
      const { service, listPage } = serviceWith(2);

      const result = await service.list(WORKSPACE_ID, {
        page: Number.MAX_SAFE_INTEGER,
        pageSize: 500,
      });

      expect(listPage).not.toHaveBeenCalled();
      expect(result.items).toEqual([]);
      expect(result.total).toBe(2);
    });

    it("passes the offset of a later page", async () => {
      const { service, listPage } = serviceWith(45, []);

      await service.list(WORKSPACE_ID, { page: 3, pageSize: 20 });

      expect(listPage).toHaveBeenCalledWith(WORKSPACE_ID, { limit: 20, offset: 40 });
    });

    it("returns an empty page for an empty workspace", async () => {
      const { service, listPage } = serviceWith(0, []);

      const result = await service.list(WORKSPACE_ID, { page: 1, pageSize: 20 });

      expect(listPage).not.toHaveBeenCalled();
      expect(result).toEqual({ items: [], total: 0, page: 1, pageSize: 20 });
    });

    it("lets a repository failure through unchanged", async () => {
      const failure = new Error("count failed");
      const service = serviceOf({ count: vi.fn().mockRejectedValue(failure) });

      await expect(service.list(WORKSPACE_ID, { page: 1, pageSize: 20 })).rejects.toBe(failure);
    });
  });

  describe("changeRole", () => {
    const ACTOR_ID = "5a1c9d3e-2b4f-4c6a-8e7d-9f0a1b2c3d4e";
    const TARGET_ID = "9e8d7c6b-5a49-4382-9170-6f5e4d3c2b1a";
    const ACTOR: AuthenticatedUser = {
      userId: ACTOR_ID,
      workspaceId: WORKSPACE_ID,
      email: "mina@example.test",
      name: "Mina Lee",
      role: "admin",
      workspaceName: "Mina's workspace",
    };
    const TARGET: MemberRow = {
      id: TARGET_ID,
      name: "Ravi Rao",
      email: "ravi@example.test",
      role: "reviewer",
      status: "active",
      lastActiveAt: new Date("2026-03-01T11:00:00.000Z"),
    };

    function setup(overrides: Record<string, unknown> = {}) {
      const findById = vi.fn().mockResolvedValue(TARGET);
      const updateRole = vi.fn().mockResolvedValue(1);
      const harness = fakeRunner();
      const service = serviceOf({ findById, updateRole, ...overrides }, harness.runner);
      return { service, findById, updateRole, ...harness };
    }

    function hs001(): Error {
      return Object.assign(new Error("last_admin"), { code: "HS001" });
    }

    it.each(["not-a-uuid", "", TARGET_ID.toUpperCase()])(
      "answers 404 for the id %j without a transaction or a query",
      async (memberId) => {
        const { service, findById, run } = setup();

        await expect(service.changeRole(ACTOR, memberId, "analyst")).rejects.toMatchObject({
          status: 404,
          code: "not_found",
        });

        expect(run).not.toHaveBeenCalled();
        expect(findById).not.toHaveBeenCalled();
      },
    );

    it("refuses your own id before any repository call or transaction", async () => {
      const { service, findById, updateRole, run } = setup();

      await expect(service.changeRole(ACTOR, ACTOR_ID, "admin")).rejects.toMatchObject({
        status: 409,
        code: "cannot_modify_self",
      });
      await expect(service.changeRole(ACTOR, ACTOR_ID, "analyst")).rejects.toMatchObject({
        code: "cannot_modify_self",
      });

      expect(run).not.toHaveBeenCalled();
      expect(findById).not.toHaveBeenCalled();
      expect(updateRole).not.toHaveBeenCalled();
    });

    it("locks the row of this workspace inside the transaction, then updates the role", async () => {
      const { service, findById, updateRole, tx } = setup();

      const result = await service.changeRole(ACTOR, TARGET_ID, "analyst");

      expect(findById).toHaveBeenCalledWith(WORKSPACE_ID, TARGET_ID, { lock: true }, tx);
      expect(updateRole).toHaveBeenCalledWith(WORKSPACE_ID, TARGET_ID, "analyst", NOW, tx);
      expect(result).toEqual({
        id: TARGET_ID,
        name: "Ravi Rao",
        email: "ravi@example.test",
        role: "analyst",
        status: "active",
        lastActiveAt: "2026-03-01T11:00:00.000Z",
      });
    });

    it("returns the member unchanged and writes nothing for the same role", async () => {
      const { service, updateRole } = setup();

      const result = await service.changeRole(ACTOR, TARGET_ID, "reviewer");

      expect(updateRole).not.toHaveBeenCalled();
      expect(result.role).toBe("reviewer");
    });

    it("answers 404 for a member that is not in this workspace", async () => {
      const { service, updateRole } = setup({ findById: vi.fn().mockResolvedValue(undefined) });

      await expect(service.changeRole(ACTOR, TARGET_ID, "analyst")).rejects.toMatchObject({
        status: 404,
        code: "not_found",
      });
      expect(updateRole).not.toHaveBeenCalled();
    });

    it("maps SQLSTATE HS001 from the update to 409 last_admin", async () => {
      const { service } = setup({ updateRole: vi.fn().mockRejectedValue(hs001()) });

      await expect(service.changeRole(ACTOR, TARGET_ID, "analyst")).rejects.toMatchObject({
        status: 409,
        code: "last_admin",
      });
    });

    it("maps HS001 found in the cause chain (Drizzle wraps the driver error)", async () => {
      const wrapped = new Error("Failed query", { cause: hs001() });
      const { service } = setup({ updateRole: vi.fn().mockRejectedValue(wrapped) });

      await expect(service.changeRole(ACTOR, TARGET_ID, "analyst")).rejects.toMatchObject({
        code: "last_admin",
      });
    });

    it("maps the error after run() has ended, so the rollback is finished first", async () => {
      const events: string[] = [];
      const run = vi.fn(async (work: (transaction: unknown) => Promise<unknown>) => {
        await work({});
        events.push("rolled-back");
        throw hs001();
      });
      const service = serviceOf(
        {
          findById: vi.fn().mockResolvedValue(TARGET),
          updateRole: vi.fn().mockResolvedValue(1),
        },
        { run } as unknown as TransactionRunner,
      );

      const failure: unknown = await service
        .changeRole(ACTOR, TARGET_ID, "analyst")
        .catch((e) => e);

      expect(events).toEqual(["rolled-back"]);
      expect(failure).toBeInstanceOf(AppError);
      expect(failure).toMatchObject({ code: "last_admin" });
    });

    it("rethrows any other error unchanged", async () => {
      const failure = Object.assign(new Error("deadlock"), { code: "40P01" });
      const { service } = setup({ updateRole: vi.fn().mockRejectedValue(failure) });

      await expect(service.changeRole(ACTOR, TARGET_ID, "analyst")).rejects.toBe(failure);
    });
  });

  describe("remove", () => {
    const CURRENT_ID = "5a1c9d3e-2b4f-4c6a-8e7d-9f0a1b2c3d4e";
    const TARGET_ID = "9e8d7c6b-5a49-4382-9170-6f5e4d3c2b1a";
    const ACTIVE: MemberRow = {
      id: TARGET_ID,
      name: "Ravi Rao",
      email: "ravi@example.test",
      role: "reviewer",
      status: "active",
      lastActiveAt: NOW,
    };
    const INVITED: MemberRow = {
      ...ACTIVE,
      name: "ravi@example.test",
      status: "invited",
      lastActiveAt: null,
    };

    function setup(overrides: Record<string, unknown> = {}, member: MemberRow = ACTIVE) {
      const calls: string[] = [];
      const findById = vi.fn().mockResolvedValue(member);
      const deleteById = vi.fn().mockImplementation(() => {
        calls.push("member");
        return Promise.resolve(1);
      });
      const deleteUserAndSessions = vi.fn().mockImplementation(() => {
        calls.push("user");
        return Promise.resolve();
      });
      const harness = fakeRunner();
      const service = serviceOf({ findById, deleteById, ...overrides }, harness.runner, {
        deleteUserAndSessions,
      });
      return { service, findById, deleteById, deleteUserAndSessions, calls, ...harness };
    }

    function hs001(): Error {
      return Object.assign(new Error("last_admin"), { code: "HS001" });
    }

    it.each(["not-a-uuid", "", TARGET_ID.toUpperCase()])(
      "answers 404 for the id %j without a transaction or a query",
      async (memberId) => {
        const { service, findById, run } = setup();

        await expect(service.remove(WORKSPACE_ID, CURRENT_ID, memberId)).rejects.toMatchObject({
          status: 404,
          code: "not_found",
        });

        expect(run).not.toHaveBeenCalled();
        expect(findById).not.toHaveBeenCalled();
      },
    );

    it("refuses your own id before any transaction or query", async () => {
      const { service, findById, deleteById, deleteUserAndSessions, run } = setup();

      await expect(service.remove(WORKSPACE_ID, CURRENT_ID, CURRENT_ID)).rejects.toMatchObject({
        status: 409,
        code: "cannot_modify_self",
      });

      expect(run).not.toHaveBeenCalled();
      expect(findById).not.toHaveBeenCalled();
      expect(deleteUserAndSessions).not.toHaveBeenCalled();
      expect(deleteById).not.toHaveBeenCalled();
    });

    it("deletes the user and sessions first, then the member, in one transaction", async () => {
      const { service, findById, deleteById, deleteUserAndSessions, calls, run, tx } = setup();

      await service.remove(WORKSPACE_ID, CURRENT_ID, TARGET_ID);

      expect(run).toHaveBeenCalledTimes(1);
      expect(findById).toHaveBeenCalledWith(WORKSPACE_ID, TARGET_ID, { lock: true }, tx);
      expect(deleteUserAndSessions).toHaveBeenCalledWith(WORKSPACE_ID, TARGET_ID, tx);
      expect(deleteById).toHaveBeenCalledWith(WORKSPACE_ID, TARGET_ID, tx);
      expect(calls).toEqual(["user", "member"]);
    });

    it("deletes only the member row of an invited member", async () => {
      const { service, deleteById, deleteUserAndSessions, calls } = setup({}, INVITED);

      await service.remove(WORKSPACE_ID, CURRENT_ID, TARGET_ID);

      expect(deleteUserAndSessions).not.toHaveBeenCalled();
      expect(deleteById).toHaveBeenCalledTimes(1);
      expect(calls).toEqual(["member"]);
    });

    it("answers 404 for a member that is not in this workspace and deletes nothing", async () => {
      const { service, deleteById, deleteUserAndSessions } = setup({
        findById: vi.fn().mockResolvedValue(undefined),
      });

      await expect(service.remove(WORKSPACE_ID, CURRENT_ID, TARGET_ID)).rejects.toMatchObject({
        status: 404,
        code: "not_found",
      });
      expect(deleteUserAndSessions).not.toHaveBeenCalled();
      expect(deleteById).not.toHaveBeenCalled();
    });

    it("answers 404 when the member delete removes no row", async () => {
      const { service } = setup({ deleteById: vi.fn().mockResolvedValue(0) });

      await expect(service.remove(WORKSPACE_ID, CURRENT_ID, TARGET_ID)).rejects.toMatchObject({
        status: 404,
        code: "not_found",
      });
    });

    it("maps SQLSTATE HS001 from the member delete to 409 last_admin", async () => {
      const { service } = setup({ deleteById: vi.fn().mockRejectedValue(hs001()) });

      await expect(service.remove(WORKSPACE_ID, CURRENT_ID, TARGET_ID)).rejects.toMatchObject({
        status: 409,
        code: "last_admin",
      });
    });

    it("maps HS001 found in the cause chain (Drizzle wraps the driver error)", async () => {
      const wrapped = new Error("Failed query", { cause: hs001() });
      const { service } = setup({ deleteById: vi.fn().mockRejectedValue(wrapped) });

      await expect(service.remove(WORKSPACE_ID, CURRENT_ID, TARGET_ID)).rejects.toMatchObject({
        code: "last_admin",
      });
    });

    it("maps the error after run() has ended, so the rollback is finished first", async () => {
      const events: string[] = [];
      const run = vi.fn(async (work: (transaction: unknown) => Promise<unknown>) => {
        await work({});
        events.push("rolled-back");
        throw hs001();
      });
      const service = serviceOf(
        {
          findById: vi.fn().mockResolvedValue(ACTIVE),
          deleteById: vi.fn().mockResolvedValue(1),
        },
        { run } as unknown as TransactionRunner,
        { deleteUserAndSessions: vi.fn().mockResolvedValue(undefined) },
      );

      const failure: unknown = await service
        .remove(WORKSPACE_ID, CURRENT_ID, TARGET_ID)
        .catch((error: unknown) => error);

      expect(events).toEqual(["rolled-back"]);
      expect(failure).toBeInstanceOf(AppError);
      expect(failure).toMatchObject({ code: "last_admin" });
    });

    it("rethrows any other error unchanged, also from the user delete", async () => {
      const failure = Object.assign(new Error("deadlock"), { code: "40P01" });
      const fromMember = setup({ deleteById: vi.fn().mockRejectedValue(failure) });
      await expect(fromMember.service.remove(WORKSPACE_ID, CURRENT_ID, TARGET_ID)).rejects.toBe(
        failure,
      );

      const userFailure = new Error("user delete failed");
      const findById = vi.fn().mockResolvedValue(ACTIVE);
      const deleteById = vi.fn().mockResolvedValue(1);
      const service = serviceOf({ findById, deleteById }, fakeRunner().runner, {
        deleteUserAndSessions: vi.fn().mockRejectedValue(userFailure),
      });
      await expect(service.remove(WORKSPACE_ID, CURRENT_ID, TARGET_ID)).rejects.toBe(userFailure);
      expect(deleteById).not.toHaveBeenCalled();
    });
  });

  it("lets a repository failure through unchanged", async () => {
    const failure = new Error("insert failed");
    const service = serviceOf({ insertActive: vi.fn().mockRejectedValue(failure) });

    await expect(
      service.createFirstAdmin(
        WORKSPACE_ID,
        { memberId: MEMBER_ID, email: "a@example.test" },
        NOW,
        openTransaction({} as Database),
      ),
    ).rejects.toBe(failure);
  });
});
