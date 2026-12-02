import { drizzle } from "drizzle-orm/node-postgres";
import { readDatabaseErrorCode } from "../src/common/errors/error-code.js";
import { parseWorkspaceId } from "../src/common/ids/workspace-id.js";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import { WorkspaceRepository } from "../src/modules/workspaces/workspaces.repository.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const OTHER_ID = parseWorkspaceId("5d1c3a77-2b4e-4f60-8a19-9c7e0b6d4e33");
const CREATED_AT = new Date("2026-03-01T12:00:00.000Z");

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

interface WorkspaceRow {
  id: string;
  name: string;
  default_jurisdiction: string;
  plan: string;
  created_at: Date;
  updated_at: Date;
}

describe("WorkspaceRepository (real Postgres)", () => {
  let database: TestDatabase;
  let repository: WorkspaceRepository;
  let runner: TransactionRunner;

  beforeAll(async () => {
    database = await createTestDatabase();
    repository = new WorkspaceRepository(drizzle({ client: database.pool }));
    runner = new TransactionRunner(database.pool);
  }, DATABASE_TEST_TIMEOUT_MS);

  afterEach(async () => {
    await database.reset();
  });

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  async function rows(): Promise<WorkspaceRow[]> {
    const result = await database.pool.query<WorkspaceRow>(
      "SELECT * FROM workspaces ORDER BY name",
    );
    return result.rows;
  }

  const workspace = {
    name: "Mina's workspace",
    defaultJurisdiction: "US_HTS",
    plan: "free",
    createdAt: CREATED_AT,
  } as const;

  it("inserts the row with the given id, values and time", async () => {
    await repository.insert(ID, workspace);

    expect(await rows()).toEqual([
      {
        id: ID,
        name: "Mina's workspace",
        default_jurisdiction: "US_HTS",
        plan: "free",
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
    ]);
  });

  it("stores other values as given", async () => {
    await repository.insert(ID, {
      name: "Team",
      defaultJurisdiction: "TR_GTIP",
      plan: "team",
      createdAt: CREATED_AT,
    });

    const [row] = await rows();
    expect(row?.default_jurisdiction).toBe("TR_GTIP");
    expect(row?.plan).toBe("team");
  });

  it("keeps the row after a committed transaction", async () => {
    await runner.run((tx) => repository.insert(ID, workspace, tx));
    expect(await rows()).toHaveLength(1);
  });

  it("leaves no row after a rolled back transaction", async () => {
    const failure = new Error("work failed");
    const error = await errorOf(
      runner.run(async (tx) => {
        await repository.insert(ID, workspace, tx);
        throw failure;
      }),
    );
    expect(error).toBe(failure);
    expect(await rows()).toHaveLength(0);
  });

  it("does not show an uncommitted row to another connection", async () => {
    await runner.run(async (tx) => {
      await repository.insert(ID, workspace, tx);
      expect(await rows()).toHaveLength(0);
    });
    expect(await rows()).toHaveLength(1);
  });

  it("rejects a second row with the same id (23505)", async () => {
    await repository.insert(ID, workspace);
    const error = await errorOf(repository.insert(ID, { ...workspace, name: "Other" }));
    expect(readDatabaseErrorCode(error)).toBe("23505");
    expect(await rows()).toHaveLength(1);
  });

  it("allows the same name in two workspaces", async () => {
    await repository.insert(ID, workspace);
    await repository.insert(OTHER_ID, workspace);
    expect(await rows()).toHaveLength(2);
  });

  describe("CHECK constraints (23514)", () => {
    it("accepts a name of 80 characters and rejects 81 and the empty name", async () => {
      await repository.insert(ID, { ...workspace, name: "a".repeat(80) });
      const tooLong = await errorOf(
        repository.insert(OTHER_ID, { ...workspace, name: "a".repeat(81) }),
      );
      const empty = await errorOf(repository.insert(OTHER_ID, { ...workspace, name: "" }));
      expect(readDatabaseErrorCode(tooLong)).toBe("23514");
      expect(readDatabaseErrorCode(empty)).toBe("23514");
    });

    it("counts a name in characters, not in UTF-16 units", async () => {
      await repository.insert(ID, { ...workspace, name: "\u{1F600}".repeat(80) });
      const tooLong = await errorOf(
        repository.insert(OTHER_ID, { ...workspace, name: "\u{1F600}".repeat(81) }),
      );
      expect(readDatabaseErrorCode(tooLong)).toBe("23514");
    });

    it("rejects an unknown destination", async () => {
      const error = await errorOf(
        repository.insert(ID, { ...workspace, defaultJurisdiction: "XX_NONE" }),
      );
      expect(readDatabaseErrorCode(error)).toBe("23514");
    });
  });

  it("throws when the transaction has already ended", async () => {
    let ended: Parameters<typeof repository.insert>[2];
    await runner.run((tx) => {
      ended = tx;
      return Promise.resolve();
    });
    await expect(repository.insert(ID, workspace, ended)).rejects.toThrow("not active");
    expect(await rows()).toHaveLength(0);
  });
});
