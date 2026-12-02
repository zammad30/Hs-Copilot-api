import { drizzle } from "drizzle-orm/node-postgres";
import { readDatabaseErrorCode } from "../src/common/errors/error-code.js";
import { parseWorkspaceId } from "../src/common/ids/workspace-id.js";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import { SessionRepository } from "../src/modules/auth/session.repository.js";
import { MemberRepository } from "../src/modules/members/members.repository.js";
import { WorkspaceRepository } from "../src/modules/workspaces/workspaces.repository.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const OTHER_WORKSPACE_ID = parseWorkspaceId("5d1c3a77-2b4e-4f60-8a19-9c7e0b6d4e33");
const MEMBER_ID = "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11";
const OTHER_MEMBER_ID = "2e9d1c4b-6a53-4b87-8d21-4f6a9c0e1b55";
const NOW = new Date("2026-03-01T12:00:00.000Z");
const EMAIL = "mina@example.test";
const HASH = "$scrypt$ln=10,r=8,p=1$c2FsdA$aGFzaA";

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

interface UserRow {
  id: string;
  workspace_id: string;
  email: string;
  name: string;
  password_hash: string;
  created_at: Date;
  updated_at: Date;
}

describe("SessionRepository.insertUser (real Postgres)", () => {
  let database: TestDatabase;
  let repository: SessionRepository;
  let members: MemberRepository;
  let runner: TransactionRunner;

  beforeAll(async () => {
    database = await createTestDatabase();
    const db = drizzle({ client: database.pool });
    repository = new SessionRepository(db);
    members = new MemberRepository(db);
    runner = new TransactionRunner(database.pool);
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    const workspaces = new WorkspaceRepository(drizzle({ client: database.pool }));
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

  async function rows(): Promise<UserRow[]> {
    const result = await database.pool.query<UserRow>("SELECT * FROM users ORDER BY email");
    return result.rows;
  }

  function user(overrides: Partial<Parameters<SessionRepository["insertUser"]>[1]> = {}) {
    return {
      id: MEMBER_ID,
      email: EMAIL,
      name: "Mina",
      passwordHash: HASH,
      createdAt: NOW,
      ...overrides,
    };
  }

  async function addMember(
    workspaceId: typeof WORKSPACE_ID,
    id: string,
    email: string,
  ): Promise<void> {
    await members.insertActive(workspaceId, { id, email, role: "admin", now: NOW });
  }

  it("inserts the user of an existing member with the same id and email", async () => {
    await addMember(WORKSPACE_ID, MEMBER_ID, EMAIL);
    await repository.insertUser(WORKSPACE_ID, user());

    expect(await rows()).toEqual([
      {
        id: MEMBER_ID,
        workspace_id: WORKSPACE_ID,
        email: EMAIL,
        name: "Mina",
        password_hash: HASH,
        created_at: NOW,
        updated_at: NOW,
      },
    ]);
  });

  it("rejects a user without a member row (23503)", async () => {
    const error = await errorOf(repository.insertUser(WORKSPACE_ID, user()));
    expect(readDatabaseErrorCode(error)).toBe("23503");
    expect(await rows()).toHaveLength(0);
  });

  it("rejects a user whose email differs from the member's (23503)", async () => {
    await addMember(WORKSPACE_ID, MEMBER_ID, EMAIL);
    const error = await errorOf(
      repository.insertUser(WORKSPACE_ID, user({ email: "other@example.test" })),
    );
    expect(readDatabaseErrorCode(error)).toBe("23503");
  });

  it("rejects a user that points at the member of another workspace (23503)", async () => {
    await addMember(OTHER_WORKSPACE_ID, MEMBER_ID, EMAIL);
    const error = await errorOf(repository.insertUser(WORKSPACE_ID, user()));
    expect(readDatabaseErrorCode(error)).toBe("23503");
  });

  it("keeps the email unique across workspaces (23505 on users_email_key)", async () => {
    await addMember(WORKSPACE_ID, MEMBER_ID, EMAIL);
    await addMember(OTHER_WORKSPACE_ID, OTHER_MEMBER_ID, EMAIL);
    await repository.insertUser(WORKSPACE_ID, user());

    const error = await errorOf(
      repository.insertUser(OTHER_WORKSPACE_ID, user({ id: OTHER_MEMBER_ID })),
    );
    expect(readDatabaseErrorCode(error)).toBe("23505");
    expect(await rows()).toHaveLength(1);
  });

  it("rejects a name that is empty after trimming or over 100 characters (23514)", async () => {
    await addMember(WORKSPACE_ID, MEMBER_ID, EMAIL);
    for (const name of ["", "   ", "a".repeat(101)]) {
      const error = await errorOf(repository.insertUser(WORKSPACE_ID, user({ name })));
      expect(readDatabaseErrorCode(error)).toBe("23514");
    }
    await repository.insertUser(WORKSPACE_ID, user({ name: "a".repeat(100) }));
    expect(await rows()).toHaveLength(1);
  });

  it("rejects an empty password hash (23514)", async () => {
    await addMember(WORKSPACE_ID, MEMBER_ID, EMAIL);
    const error = await errorOf(repository.insertUser(WORKSPACE_ID, user({ passwordHash: "" })));
    expect(readDatabaseErrorCode(error)).toBe("23514");
  });

  it("rolls back with the member in one transaction", async () => {
    const failure = new Error("work failed");
    const error = await errorOf(
      runner.run(async (tx) => {
        await members.insertActive(
          WORKSPACE_ID,
          { id: MEMBER_ID, email: EMAIL, role: "admin", now: NOW },
          tx,
        );
        await repository.insertUser(WORKSPACE_ID, user(), tx);
        throw failure;
      }),
    );
    expect(error).toBe(failure);
    expect(await rows()).toHaveLength(0);
    const left = await database.pool.query("SELECT 1 FROM members");
    expect(left.rowCount).toBe(0);
  });

  it("commits the member and the user together", async () => {
    await runner.run(async (tx) => {
      await members.insertActive(
        WORKSPACE_ID,
        { id: MEMBER_ID, email: EMAIL, role: "admin", now: NOW },
        tx,
      );
      await repository.insertUser(WORKSPACE_ID, user(), tx);
    });
    expect(await rows()).toHaveLength(1);
  });

  it("throws when the transaction has already ended", async () => {
    await addMember(WORKSPACE_ID, MEMBER_ID, EMAIL);
    let ended: Parameters<typeof repository.insertUser>[2];
    await runner.run((tx) => {
      ended = tx;
      return Promise.resolve();
    });
    await expect(repository.insertUser(WORKSPACE_ID, user(), ended)).rejects.toThrow("not active");
    expect(await rows()).toHaveLength(0);
  });
});
