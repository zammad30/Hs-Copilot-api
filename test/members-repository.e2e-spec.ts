import { drizzle } from "drizzle-orm/node-postgres";
import { readDatabaseErrorCode } from "../src/common/errors/error-code.js";
import { parseWorkspaceId } from "../src/common/ids/workspace-id.js";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import { MemberRepository } from "../src/modules/members/members.repository.js";
import { WorkspaceRepository } from "../src/modules/workspaces/workspaces.repository.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const OTHER_WORKSPACE_ID = parseWorkspaceId("5d1c3a77-2b4e-4f60-8a19-9c7e0b6d4e33");
const MISSING_WORKSPACE_ID = parseWorkspaceId("9a8b7c6d-1e2f-4a3b-9c4d-5e6f7a8b9c0d");
const MEMBER_ID = "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11";
const OTHER_MEMBER_ID = "2e9d1c4b-6a53-4b87-8d21-4f6a9c0e1b55";
const NOW = new Date("2026-03-01T12:00:00.000Z");

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

interface MemberRow {
  id: string;
  workspace_id: string;
  email: string;
  role: string;
  status: string;
  invite_token_hash: string | null;
  invite_expires_at: Date | null;
  last_active_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

describe("MemberRepository (real Postgres)", () => {
  let database: TestDatabase;
  let repository: MemberRepository;
  let workspaces: WorkspaceRepository;
  let runner: TransactionRunner;

  beforeAll(async () => {
    database = await createTestDatabase();
    const db = drizzle({ client: database.pool });
    repository = new MemberRepository(db);
    workspaces = new WorkspaceRepository(db);
    runner = new TransactionRunner(database.pool);
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    for (const id of [WORKSPACE_ID, OTHER_WORKSPACE_ID]) {
      await workspaces.insert(id, {
        name: "Workspace",
        defaultJurisdiction: "US_HTS",
        plan: "free",
        createdAt: NOW,
      });
    }
  });

  afterEach(async () => {
    await database.reset();
  });

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  async function rows(): Promise<MemberRow[]> {
    const result = await database.pool.query<MemberRow>("SELECT * FROM members ORDER BY email");
    return result.rows;
  }

  const admin = {
    id: MEMBER_ID,
    email: "mina@example.test",
    role: "admin",
    now: NOW,
  } as const;

  it("inserts an active admin with last_active_at and no invite columns", async () => {
    await repository.insertActive(WORKSPACE_ID, admin);

    expect(await rows()).toEqual([
      {
        id: MEMBER_ID,
        workspace_id: WORKSPACE_ID,
        email: "mina@example.test",
        role: "admin",
        status: "active",
        invite_token_hash: null,
        invite_expires_at: null,
        last_active_at: NOW,
        created_at: NOW,
        updated_at: NOW,
      },
    ]);
  });

  it("stores the role it is given", async () => {
    await repository.insertActive(WORKSPACE_ID, { ...admin, role: "analyst" });
    expect((await rows())[0]?.role).toBe("analyst");
  });

  it("keeps the row after a commit and leaves none after a rollback", async () => {
    await runner.run((tx) => repository.insertActive(WORKSPACE_ID, admin, tx));
    expect(await rows()).toHaveLength(1);

    const failure = new Error("work failed");
    const error = await errorOf(
      runner.run(async (tx) => {
        await repository.insertActive(
          WORKSPACE_ID,
          { ...admin, id: OTHER_MEMBER_ID, email: "b@example.test" },
          tx,
        );
        throw failure;
      }),
    );
    expect(error).toBe(failure);
    expect(await rows()).toHaveLength(1);
  });

  it("rejects a member of a workspace that does not exist (23503)", async () => {
    const error = await errorOf(repository.insertActive(MISSING_WORKSPACE_ID, admin));
    expect(readDatabaseErrorCode(error)).toBe("23503");
    expect(await rows()).toHaveLength(0);
  });

  it("rejects the same email twice in one workspace (23505)", async () => {
    await repository.insertActive(WORKSPACE_ID, admin);
    const error = await errorOf(
      repository.insertActive(WORKSPACE_ID, { ...admin, id: OTHER_MEMBER_ID }),
    );
    expect(readDatabaseErrorCode(error)).toBe("23505");
    expect(await rows()).toHaveLength(1);
  });

  it("allows the same email in two workspaces", async () => {
    await repository.insertActive(WORKSPACE_ID, admin);
    await repository.insertActive(OTHER_WORKSPACE_ID, { ...admin, id: OTHER_MEMBER_ID });
    expect(await rows()).toHaveLength(2);
  });

  it("rejects a repeated member id (23505)", async () => {
    await repository.insertActive(WORKSPACE_ID, admin);
    const error = await errorOf(
      repository.insertActive(OTHER_WORKSPACE_ID, { ...admin, email: "other@example.test" }),
    );
    expect(readDatabaseErrorCode(error)).toBe("23505");
  });

  it("rejects an email that is not lowercase and trimmed (23514)", async () => {
    for (const email of ["Mina@Example.test", " mina@example.test", ""]) {
      const error = await errorOf(repository.insertActive(WORKSPACE_ID, { ...admin, email }));
      expect(readDatabaseErrorCode(error)).toBe("23514");
    }
    expect(await rows()).toHaveLength(0);
  });

  it("rejects an unknown role (23514)", async () => {
    const error = await errorOf(
      repository.insertActive(WORKSPACE_ID, { ...admin, role: "owner" as "admin" }),
    );
    expect(readDatabaseErrorCode(error)).toBe("23514");
  });

  it("throws when the transaction has already ended", async () => {
    let ended: Parameters<typeof repository.insertActive>[2];
    await runner.run((tx) => {
      ended = tx;
      return Promise.resolve();
    });
    await expect(repository.insertActive(WORKSPACE_ID, admin, ended)).rejects.toThrow("not active");
    expect(await rows()).toHaveLength(0);
  });
});
