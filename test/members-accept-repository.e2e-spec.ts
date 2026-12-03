import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { parseWorkspaceId } from "../src/common/ids/workspace-id.js";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import { MemberRepository } from "../src/modules/members/members.repository.js";
import { WorkspaceRepository } from "../src/modules/workspaces/workspaces.repository.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const OTHER_WORKSPACE_ID = parseWorkspaceId("5d1c3a77-2b4e-4f60-8a19-9c7e0b6d4e33");
const NOW = new Date("2026-03-01T12:00:00.000Z");
const LATER = new Date("2026-03-08T12:00:00.000Z");
const ACCEPT_AT = new Date("2026-03-02T09:30:00.000Z");
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);

const IDS = {
  active: "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11",
  invited: "2e9d1c4b-6a53-4b87-8d21-4f6a9c0e1b55",
  other: "4c1d8e2f-3b6a-4d9e-8f10-5a7b9c2d3e66",
} as const;

interface MemberDbRow {
  id: string;
  role: string;
  status: string;
  invite_token_hash: string | null;
  invite_expires_at: Date | null;
  last_active_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

describe("MemberRepository accept-invite methods (real Postgres)", () => {
  let database: TestDatabase;
  let repository: MemberRepository;
  let workspaces: WorkspaceRepository;
  let runner: TransactionRunner;
  // A second pool for the test client itself (lock holders, polling, reads). The
  // pool of the test database has only 2 connections, and the code under test
  // uses them while it waits for a lock.
  let control: Pool;

  beforeAll(async () => {
    database = await createTestDatabase();
    const db = drizzle({ client: database.pool });
    repository = new MemberRepository(db);
    workspaces = new WorkspaceRepository(db);
    runner = new TransactionRunner(database.pool);
    control = new Pool({ connectionString: database.url, max: 4 });
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    for (const [id, name] of [
      [WORKSPACE_ID, "First workspace"],
      [OTHER_WORKSPACE_ID, "Second workspace"],
    ] as const) {
      await workspaces.insert(id, {
        name,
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
    await control.end();
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  async function rowOf(id: string): Promise<MemberDbRow | undefined> {
    const result = await control.query<MemberDbRow>(
      `SELECT id, role, status, invite_token_hash, invite_expires_at, last_active_at,
              created_at, updated_at FROM members WHERE id = $1`,
      [id],
    );
    return result.rows[0];
  }

  async function addInvited(
    workspaceId: typeof WORKSPACE_ID,
    id: string,
    email: string,
    expiresAt: Date,
    tokenHash: string,
    role: "admin" | "reviewer" | "analyst" = "reviewer",
  ) {
    await repository.insertInvited(workspaceId, {
      id,
      email,
      role,
      tokenHash,
      expiresAt,
      now: NOW,
    });
  }

  async function waitForLockWaiters(expected: number): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const result = await control.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (result.rows[0]?.waiting === expected) {
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Expected ${expected} statements to wait for a lock`);
  }

  describe("findInviteByTokenHash", () => {
    it("finds an unexpired invite by the hash alone and returns the workspace", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);

      const found = await repository.findInviteByTokenHash(HASH_A, NOW, { lock: false });

      expect(found).toEqual({
        memberId: IDS.invited,
        workspaceId: WORKSPACE_ID,
        email: "new@example.test",
        role: "reviewer",
        workspaceName: "First workspace",
      });
    });

    it("finds the invite of another workspace by its own hash (the token is the key)", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "one@example.test", LATER, HASH_A);
      await addInvited(OTHER_WORKSPACE_ID, IDS.other, "two@example.test", LATER, HASH_B);

      const found = await repository.findInviteByTokenHash(HASH_B, NOW, { lock: false });

      expect(found?.memberId).toBe(IDS.other);
      expect(found?.workspaceId).toBe(OTHER_WORKSPACE_ID);
      expect(found?.workspaceName).toBe("Second workspace");
    });

    it("returns undefined for an unknown hash", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);

      expect(await repository.findInviteByTokenHash(HASH_C, NOW, { lock: false })).toBeUndefined();
    });

    it("treats an invite that expires exactly now as expired, and one that expires a millisecond later as valid", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);

      expect(
        await repository.findInviteByTokenHash(HASH_A, LATER, { lock: false }),
      ).toBeUndefined();
      expect(
        await repository.findInviteByTokenHash(HASH_A, new Date(LATER.getTime() - 1), {
          lock: false,
        }),
      ).toBeDefined();
    });

    it("does not match an active member", async () => {
      await repository.insertActive(WORKSPACE_ID, {
        id: IDS.active,
        email: "active@example.test",
        role: "analyst",
        now: NOW,
      });

      expect(await repository.findInviteByTokenHash(HASH_A, NOW, { lock: false })).toBeUndefined();
    });

    it("does not wait for a row lock when lock is false", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);
      const holder = await control.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE", [IDS.invited]);

        const found = await repository.findInviteByTokenHash(HASH_A, NOW, { lock: false });

        expect(found?.memberId).toBe(IDS.invited);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });

    it("waits for a held member row when lock is true, then finds nothing if the invite was used meanwhile", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);
      const holder = await control.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE", [IDS.invited]);
        const pending = runner.run((tx) =>
          repository.findInviteByTokenHash(HASH_A, NOW, { lock: true }, tx),
        );
        await waitForLockWaiters(1);
        await holder.query(
          `UPDATE members SET status = 'active', invite_token_hash = NULL,
             invite_expires_at = NULL, last_active_at = now() WHERE id = $1`,
          [IDS.invited],
        );
        await holder.query("COMMIT");

        expect(await pending).toBeUndefined();
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });

    it("finds nothing after a wait when the token was replaced meanwhile", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);
      const holder = await control.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE", [IDS.invited]);
        const pending = runner.run((tx) =>
          repository.findInviteByTokenHash(HASH_A, NOW, { lock: true }, tx),
        );
        await waitForLockWaiters(1);
        await holder.query("UPDATE members SET invite_token_hash = $2 WHERE id = $1", [
          IDS.invited,
          HASH_B,
        ]);
        await holder.query("COMMIT");

        expect(await pending).toBeUndefined();
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });

    it("finds the invite after the wait when nothing changed it", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);
      const holder = await control.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE", [IDS.invited]);
        const pending = runner.run((tx) =>
          repository.findInviteByTokenHash(HASH_A, NOW, { lock: true }, tx),
        );
        await waitForLockWaiters(1);
        await holder.query("COMMIT");

        expect((await pending)?.memberId).toBe(IDS.invited);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });

    it("locks the member row and not the workspace row", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);
      const holder = await control.connect();
      const inTransaction = await control.connect();
      try {
        // A workspace lock of the kind an invite or the last-admin trigger takes
        // does not stop the locked lookup.
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM workspaces WHERE id = $1 FOR NO KEY UPDATE", [
          WORKSPACE_ID,
        ]);
        const found = await runner.run(async (tx) => {
          const invite = await repository.findInviteByTokenHash(HASH_A, NOW, { lock: true }, tx);
          // The member row is locked now: another session cannot take it.
          await inTransaction.query("BEGIN");
          const second = await inTransaction
            .query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE NOWAIT", [IDS.invited])
            .then(
              () => "got the lock",
              (error: unknown) => (error instanceof Error ? error.message : "failed"),
            );
          await inTransaction.query("ROLLBACK");
          return { invite, second };
        });

        expect(found.invite?.memberId).toBe(IDS.invited);
        expect(found.second).toContain("could not obtain lock");
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
        inTransaction.release();
      }
    });
  });

  describe("activateInvited", () => {
    it("makes the member active, clears the token and the expiry, sets last_active_at", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);

      const changed = await repository.activateInvited(WORKSPACE_ID, IDS.invited, ACCEPT_AT);

      expect(changed).toBe(1);
      expect(await rowOf(IDS.invited)).toEqual({
        id: IDS.invited,
        role: "reviewer",
        status: "active",
        invite_token_hash: null,
        invite_expires_at: null,
        last_active_at: ACCEPT_AT,
        created_at: NOW,
        updated_at: ACCEPT_AT,
      });
    });

    it("lets an invited admin become an active admin (the last-admin trigger does not act)", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "boss@example.test", LATER, HASH_A, "admin");

      expect(await repository.activateInvited(WORKSPACE_ID, IDS.invited, ACCEPT_AT)).toBe(1);

      expect((await rowOf(IDS.invited))?.role).toBe("admin");
    });

    it("changes nothing for an active member or another workspace", async () => {
      await repository.insertActive(WORKSPACE_ID, {
        id: IDS.active,
        email: "active@example.test",
        role: "analyst",
        now: NOW,
      });
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);

      expect(await repository.activateInvited(WORKSPACE_ID, IDS.active, ACCEPT_AT)).toBe(0);
      expect(await repository.activateInvited(OTHER_WORKSPACE_ID, IDS.invited, ACCEPT_AT)).toBe(0);
      expect((await rowOf(IDS.invited))?.status).toBe("invited");
    });

    it("is undone by a rollback", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);

      await runner
        .run(async (tx) => {
          await repository.activateInvited(WORKSPACE_ID, IDS.invited, ACCEPT_AT, tx);
          throw new Error("rollback");
        })
        .catch(() => undefined);

      const row = await rowOf(IDS.invited);
      expect(row?.status).toBe("invited");
      expect(row?.invite_token_hash).toBe(HASH_A);
    });
  });
});
