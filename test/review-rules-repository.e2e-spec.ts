import { drizzle } from "drizzle-orm/node-postgres";
import { readDatabaseErrorCode } from "../src/common/errors/error-code.js";
import { parseWorkspaceId } from "../src/common/ids/workspace-id.js";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import { ReviewRulesRepository } from "../src/modules/review-rules/review-rules.repository.js";
import { DEFAULT_REVIEW_RULES } from "../src/modules/review-rules/review-rules.service.js";
import { WorkspaceRepository } from "../src/modules/workspaces/workspaces.repository.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const OTHER_WORKSPACE_ID = parseWorkspaceId("5d1c3a77-2b4e-4f60-8a19-9c7e0b6d4e33");
const MISSING_WORKSPACE_ID = parseWorkspaceId("9a8b7c6d-1e2f-4a3b-9c4d-5e6f7a8b9c0d");
const NOW = new Date("2026-03-01T12:00:00.000Z");

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

interface RulesRow {
  workspace_id: string;
  highlight_above: number;
  require_review_below: number;
  require_clarifying_question: boolean;
  require_override_reason: boolean;
  second_approver_chapters: string[];
  created_at: Date;
  updated_at: Date;
}

describe("ReviewRulesRepository (real Postgres)", () => {
  let database: TestDatabase;
  let repository: ReviewRulesRepository;
  let runner: TransactionRunner;

  beforeAll(async () => {
    database = await createTestDatabase();
    const db = drizzle({ client: database.pool });
    repository = new ReviewRulesRepository(db);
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

  async function rows(): Promise<RulesRow[]> {
    const result = await database.pool.query<RulesRow>(
      "SELECT * FROM review_rules ORDER BY workspace_id",
    );
    return result.rows;
  }

  it("inserts the default rules with the given time", async () => {
    await repository.insert(WORKSPACE_ID, DEFAULT_REVIEW_RULES, NOW);

    expect(await rows()).toEqual([
      {
        workspace_id: WORKSPACE_ID,
        highlight_above: 90,
        require_review_below: 80,
        require_clarifying_question: true,
        require_override_reason: true,
        second_approver_chapters: [],
        created_at: NOW,
        updated_at: NOW,
      },
    ]);
  });

  it("stores other values as given, including a chapter list", async () => {
    await repository.insert(
      WORKSPACE_ID,
      {
        highlightAbove: 70.5,
        requireReviewBelow: 40,
        requireClarifyingQuestion: false,
        requireOverrideReason: false,
        secondApproverChapters: ["01", "85", "97"],
      },
      NOW,
    );

    const [row] = await rows();
    expect(row?.highlight_above).toBe(70.5);
    expect(row?.require_review_below).toBe(40);
    expect(row?.require_clarifying_question).toBe(false);
    expect(row?.require_override_reason).toBe(false);
    expect(row?.second_approver_chapters).toEqual(["01", "85", "97"]);
  });

  it("keeps the row after a commit and leaves none after a rollback", async () => {
    await runner.run((tx) => repository.insert(WORKSPACE_ID, DEFAULT_REVIEW_RULES, NOW, tx));
    expect(await rows()).toHaveLength(1);

    const failure = new Error("work failed");
    const error = await errorOf(
      runner.run(async (tx) => {
        await repository.insert(OTHER_WORKSPACE_ID, DEFAULT_REVIEW_RULES, NOW, tx);
        throw failure;
      }),
    );
    expect(error).toBe(failure);
    expect(await rows()).toHaveLength(1);
  });

  it("allows one row per workspace and rejects a second (23505)", async () => {
    await repository.insert(WORKSPACE_ID, DEFAULT_REVIEW_RULES, NOW);
    await repository.insert(OTHER_WORKSPACE_ID, DEFAULT_REVIEW_RULES, NOW);
    const error = await errorOf(repository.insert(WORKSPACE_ID, DEFAULT_REVIEW_RULES, NOW));
    expect(readDatabaseErrorCode(error)).toBe("23505");
    expect(await rows()).toHaveLength(2);
  });

  it("rejects rules of a workspace that does not exist (23503)", async () => {
    const error = await errorOf(repository.insert(MISSING_WORKSPACE_ID, DEFAULT_REVIEW_RULES, NOW));
    expect(readDatabaseErrorCode(error)).toBe("23503");
    expect(await rows()).toHaveLength(0);
  });

  it("rejects thresholds that break the CHECK (23514)", async () => {
    const bad = [
      { highlightAbove: 101 },
      { requireReviewBelow: -1 },
      { highlightAbove: 50, requireReviewBelow: 60 },
    ];
    for (const change of bad) {
      const error = await errorOf(
        repository.insert(WORKSPACE_ID, { ...DEFAULT_REVIEW_RULES, ...change }, NOW),
      );
      expect(readDatabaseErrorCode(error)).toBe("23514");
    }
    expect(await rows()).toHaveLength(0);
  });

  it("rejects a chapter outside 01 to 97 (23514)", async () => {
    for (const chapter of ["00", "98", "1", "abc"]) {
      const error = await errorOf(
        repository.insert(
          WORKSPACE_ID,
          { ...DEFAULT_REVIEW_RULES, secondApproverChapters: [chapter] },
          NOW,
        ),
      );
      expect(readDatabaseErrorCode(error)).toBe("23514");
    }
  });

  it("throws when the transaction has already ended", async () => {
    let ended: Parameters<typeof repository.insert>[3];
    await runner.run((tx) => {
      ended = tx;
      return Promise.resolve();
    });
    await expect(repository.insert(WORKSPACE_ID, DEFAULT_REVIEW_RULES, NOW, ended)).rejects.toThrow(
      "not active",
    );
    expect(await rows()).toHaveLength(0);
  });
});
