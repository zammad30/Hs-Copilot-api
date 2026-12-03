import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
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
const NOW = new Date("2026-03-01T12:00:00.000Z");
const LATER = new Date("2026-03-08T12:00:00.000Z");
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);

const IDS = {
  active: "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11",
  invited: "2e9d1c4b-6a53-4b87-8d21-4f6a9c0e1b55",
  other: "4c1d8e2f-3b6a-4d9e-8f10-5a7b9c2d3e66",
  third: "6d2e9f30-4c7b-4eaf-9021-6b8c0d3e4f77",
} as const;

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

interface InviteRow {
  id: string;
  role: string;
  status: string;
  invite_token_hash: string | null;
  invite_expires_at: Date | null;
  last_active_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

describe("MemberRepository invite methods (real Postgres)", () => {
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
    await control.end();
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  async function rowOf(id: string): Promise<InviteRow | undefined> {
    const result = await control.query<InviteRow>(
      `SELECT id, role, status, invite_token_hash, invite_expires_at, last_active_at,
              created_at, updated_at FROM members WHERE id = $1`,
      [id],
    );
    return result.rows[0];
  }

  async function addActive(workspaceId: typeof WORKSPACE_ID, id: string, email: string) {
    await repository.insertActive(workspaceId, { id, email, role: "analyst", now: NOW });
  }

  async function addInvited(
    workspaceId: typeof WORKSPACE_ID,
    id: string,
    email: string,
    expiresAt: Date,
    tokenHash = HASH_A,
  ) {
    await repository.insertInvited(workspaceId, {
      id,
      email,
      role: "reviewer",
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

  describe("insertInvited", () => {
    it("writes a row that satisfies members_invite_state", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);

      expect(await rowOf(IDS.invited)).toEqual({
        id: IDS.invited,
        role: "reviewer",
        status: "invited",
        invite_token_hash: HASH_A,
        invite_expires_at: LATER,
        last_active_at: null,
        created_at: NOW,
        updated_at: NOW,
      });
    });

    it("rejects a token hash that is not 64 lowercase hex characters (23514)", async () => {
      const error = await errorOf(
        addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, "NOT-A-HASH"),
      );
      expect(readDatabaseErrorCode(error)).toBe("23514");
    });

    it("rejects the same email twice in one workspace (23505)", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER);
      const error = await errorOf(
        addInvited(WORKSPACE_ID, IDS.other, "new@example.test", LATER, HASH_B),
      );
      expect(readDatabaseErrorCode(error)).toBe("23505");
    });

    it("allows the same email in two workspaces as two independent rows", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "new@example.test", LATER, HASH_A);
      await addInvited(OTHER_WORKSPACE_ID, IDS.other, "new@example.test", LATER, HASH_B);

      expect((await rowOf(IDS.invited))?.invite_token_hash).toBe(HASH_A);
      expect((await rowOf(IDS.other))?.invite_token_hash).toBe(HASH_B);
    });
  });

  describe("countSeats", () => {
    it("counts active members and unexpired invites, and not expired invites", async () => {
      await addActive(WORKSPACE_ID, IDS.active, "active@example.test");
      await addInvited(
        WORKSPACE_ID,
        IDS.invited,
        "valid@example.test",
        new Date(NOW.getTime() + 1),
        HASH_A,
      );
      await addInvited(
        WORKSPACE_ID,
        IDS.other,
        "old@example.test",
        new Date(NOW.getTime() - 1),
        HASH_B,
      );

      expect(await repository.countSeats(WORKSPACE_ID, NOW)).toBe(2);
    });

    it("treats an invite that expires exactly now as expired", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "edge@example.test", NOW, HASH_A);

      expect(await repository.countSeats(WORKSPACE_ID, NOW)).toBe(0);
      expect(await repository.countSeats(WORKSPACE_ID, new Date(NOW.getTime() - 1))).toBe(1);
    });

    it("counts an active member whatever the time", async () => {
      await addActive(WORKSPACE_ID, IDS.active, "active@example.test");
      expect(await repository.countSeats(WORKSPACE_ID, new Date("2099-01-01T00:00:00.000Z"))).toBe(
        1,
      );
    });

    it("counts only the given workspace", async () => {
      await addActive(WORKSPACE_ID, IDS.active, "active@example.test");
      await addActive(OTHER_WORKSPACE_ID, IDS.other, "active@example.test");
      await addInvited(OTHER_WORKSPACE_ID, IDS.invited, "valid@example.test", LATER, HASH_A);

      expect(await repository.countSeats(WORKSPACE_ID, NOW)).toBe(1);
      expect(await repository.countSeats(OTHER_WORKSPACE_ID, NOW)).toBe(2);
    });

    it("sees the rows of its own transaction", async () => {
      const seen = await runner.run(async (tx) => {
        await addInvitedIn(tx);
        return repository.countSeats(WORKSPACE_ID, NOW, tx);
      });
      expect(seen).toBe(1);

      async function addInvitedIn(tx: Parameters<typeof repository.countSeats>[2]) {
        await repository.insertInvited(
          WORKSPACE_ID,
          {
            id: IDS.invited,
            email: "tx@example.test",
            role: "analyst",
            tokenHash: HASH_A,
            expiresAt: LATER,
            now: NOW,
          },
          tx,
        );
      }
    });
  });

  describe("findByEmail", () => {
    it("finds an active member and an invited one, with the email as the invited name", async () => {
      await addActive(WORKSPACE_ID, IDS.active, "active@example.test");
      await addInvited(WORKSPACE_ID, IDS.invited, "invited@example.test", LATER);

      expect(await repository.findByEmail(WORKSPACE_ID, "active@example.test")).toEqual({
        id: IDS.active,
        name: "active@example.test",
        email: "active@example.test",
        role: "analyst",
        status: "active",
        lastActiveAt: NOW,
      });
      expect(await repository.findByEmail(WORKSPACE_ID, "invited@example.test")).toEqual({
        id: IDS.invited,
        name: "invited@example.test",
        email: "invited@example.test",
        role: "reviewer",
        status: "invited",
        lastActiveAt: null,
      });
    });

    it("returns undefined for an unknown email and for an email of another workspace", async () => {
      await addActive(OTHER_WORKSPACE_ID, IDS.other, "elsewhere@example.test");

      expect(await repository.findByEmail(WORKSPACE_ID, "elsewhere@example.test")).toBeUndefined();
      expect(await repository.findByEmail(WORKSPACE_ID, "nobody@example.test")).toBeUndefined();
    });

    it("keeps the same email in two workspaces apart", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "same@example.test", LATER, HASH_A);
      await addInvited(OTHER_WORKSPACE_ID, IDS.other, "same@example.test", LATER, HASH_B);

      expect((await repository.findByEmail(WORKSPACE_ID, "same@example.test"))?.id).toBe(
        IDS.invited,
      );
      expect((await repository.findByEmail(OTHER_WORKSPACE_ID, "same@example.test"))?.id).toBe(
        IDS.other,
      );
    });
  });

  describe("findInvitedByEmailForUpdate", () => {
    it("returns the invited member with its expiry, also when the invite has expired", async () => {
      const expired = new Date(NOW.getTime() - 1000);
      await addInvited(WORKSPACE_ID, IDS.invited, "old@example.test", expired);

      const found = await runner.run((tx) =>
        repository.findInvitedByEmailForUpdate(WORKSPACE_ID, "old@example.test", tx),
      );
      expect(found).toEqual({
        id: IDS.invited,
        name: "old@example.test",
        email: "old@example.test",
        role: "reviewer",
        status: "invited",
        lastActiveAt: null,
        inviteExpiresAt: expired,
      });
    });

    it("ignores an active member with the same email", async () => {
      await addActive(WORKSPACE_ID, IDS.active, "active@example.test");

      const found = await runner.run((tx) =>
        repository.findInvitedByEmailForUpdate(WORKSPACE_ID, "active@example.test", tx),
      );
      expect(found).toBeUndefined();
    });

    it("does not lock an active member's row", async () => {
      await addActive(WORKSPACE_ID, IDS.active, "active@example.test");
      const holder = await control.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE", [IDS.active]);
        const found = await runner.run((tx) =>
          repository.findInvitedByEmailForUpdate(WORKSPACE_ID, "active@example.test", tx),
        );
        expect(found).toBeUndefined();
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });

    it("does not find an invited member of another workspace", async () => {
      await addInvited(OTHER_WORKSPACE_ID, IDS.other, "same@example.test", LATER);

      const found = await runner.run((tx) =>
        repository.findInvitedByEmailForUpdate(WORKSPACE_ID, "same@example.test", tx),
      );
      expect(found).toBeUndefined();
    });

    it("waits for a lock on the invited row and then sees the committed change", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "wait@example.test", LATER, HASH_A);
      const newExpiry = new Date("2026-03-20T00:00:00.000Z");
      const holder = await control.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE", [IDS.invited]);
        const waiting = runner.run((tx) =>
          repository.findInvitedByEmailForUpdate(WORKSPACE_ID, "wait@example.test", tx),
        );
        await waitForLockWaiters(1);
        await holder.query(
          "UPDATE members SET invite_token_hash = $2, invite_expires_at = $3 WHERE id = $1",
          [IDS.invited, HASH_B, newExpiry],
        );
        await holder.query("COMMIT");

        const found = await waiting;
        expect(found?.id).toBe(IDS.invited);
        expect(found?.inviteExpiresAt).toEqual(newExpiry);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });

    it("skips the row after the wait when it became active in the meantime", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "accept@example.test", LATER, HASH_A);
      const holder = await control.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE", [IDS.invited]);
        const waiting = runner.run((tx) =>
          repository.findInvitedByEmailForUpdate(WORKSPACE_ID, "accept@example.test", tx),
        );
        await waitForLockWaiters(1);
        await holder.query(
          `UPDATE members SET status = 'active', invite_token_hash = NULL,
             invite_expires_at = NULL, last_active_at = $2 WHERE id = $1`,
          [IDS.invited, NOW],
        );
        await holder.query("COMMIT");

        expect(await waiting).toBeUndefined();
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });
  });

  describe("reissueInvite", () => {
    it("replaces the token hash and the expiry and keeps role, email and status", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "again@example.test", NOW, HASH_A);

      const changed = await repository.reissueInvite(WORKSPACE_ID, IDS.invited, {
        tokenHash: HASH_B,
        expiresAt: LATER,
        now: LATER,
      });

      expect(changed).toBe(1);
      expect(await rowOf(IDS.invited)).toEqual({
        id: IDS.invited,
        role: "reviewer",
        status: "invited",
        invite_token_hash: HASH_B,
        invite_expires_at: LATER,
        last_active_at: null,
        created_at: NOW,
        updated_at: LATER,
      });
    });

    it("changes nothing and returns 0 for an active member", async () => {
      await addActive(WORKSPACE_ID, IDS.active, "active@example.test");
      const before = await rowOf(IDS.active);

      const changed = await repository.reissueInvite(WORKSPACE_ID, IDS.active, {
        tokenHash: HASH_C,
        expiresAt: LATER,
        now: LATER,
      });

      expect(changed).toBe(0);
      expect(await rowOf(IDS.active)).toEqual(before);
    });

    it("changes nothing and returns 0 for a member of another workspace or an unknown id", async () => {
      await addInvited(OTHER_WORKSPACE_ID, IDS.other, "x@example.test", LATER, HASH_A);

      const invite = { tokenHash: HASH_C, expiresAt: LATER, now: LATER };
      expect(await repository.reissueInvite(WORKSPACE_ID, IDS.other, invite)).toBe(0);
      expect(await repository.reissueInvite(WORKSPACE_ID, IDS.third, invite)).toBe(0);
      expect((await rowOf(IDS.other))?.invite_token_hash).toBe(HASH_A);
    });

    it("rejects a token hash that is not 64 lowercase hex characters (23514)", async () => {
      await addInvited(WORKSPACE_ID, IDS.invited, "again@example.test", LATER, HASH_A);
      const error = await errorOf(
        repository.reissueInvite(WORKSPACE_ID, IDS.invited, {
          tokenHash: "short",
          expiresAt: LATER,
          now: LATER,
        }),
      );
      expect(readDatabaseErrorCode(error)).toBe("23514");
      expect((await rowOf(IDS.invited))?.invite_token_hash).toBe(HASH_A);
    });
  });

  describe("lockWorkspacePlan", () => {
    it("returns the plan of the workspace", async () => {
      await database.pool.query("UPDATE workspaces SET plan = 'team' WHERE id = $1", [
        WORKSPACE_ID,
      ]);

      expect(await runner.run((tx) => repository.lockWorkspacePlan(WORKSPACE_ID, tx))).toBe("team");
      expect(await runner.run((tx) => repository.lockWorkspacePlan(OTHER_WORKSPACE_ID, tx))).toBe(
        "free",
      );
    });

    it("returns undefined for an unknown workspace", async () => {
      expect(
        await runner.run((tx) => repository.lockWorkspacePlan(MISSING_WORKSPACE_ID, tx)),
      ).toBeUndefined();
    });

    it("writes nothing", async () => {
      const before = await database.pool.query("SELECT * FROM workspaces ORDER BY id");
      await runner.run((tx) => repository.lockWorkspacePlan(WORKSPACE_ID, tx));
      const after = await database.pool.query("SELECT * FROM workspaces ORDER BY id");
      expect(after.rows).toEqual(before.rows);
    });

    it("makes a second lock on the same workspace wait until the first transaction ends", async () => {
      const order: string[] = [];
      let release: () => void = () => undefined;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = runner.run(async (tx) => {
        await repository.lockWorkspacePlan(WORKSPACE_ID, tx);
        order.push("first locked");
        await hold;
        order.push("first done");
      });
      while (order.length === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      const second = runner.run(async (tx) => {
        await repository.lockWorkspacePlan(WORKSPACE_ID, tx);
        order.push("second locked");
      });
      await waitForLockWaiters(1);
      release();
      await Promise.all([first, second]);

      expect(order).toEqual(["first locked", "first done", "second locked"]);
    });

    it("does not block another workspace, and does not block a member insert", async () => {
      await runner.run(async (tx) => {
        await repository.lockWorkspacePlan(WORKSPACE_ID, tx);
        // These use other connections of the pool. If either waited for the
        // lock held above, this test would hang and fail by its timeout.
        await addActive(WORKSPACE_ID, IDS.active, "active@example.test");
        const other = await control.query<{ plan: string }>(
          "SELECT plan FROM workspaces WHERE id = $1 FOR NO KEY UPDATE",
          [OTHER_WORKSPACE_ID],
        );
        expect(other.rows[0]?.plan).toBe("free");
      });
      expect(await rowOf(IDS.active)).toBeDefined();
    });

    it("throws when the transaction has already ended", async () => {
      let ended: Parameters<typeof repository.lockWorkspacePlan>[1] | undefined;
      await runner.run((tx) => {
        ended = tx;
        return Promise.resolve();
      });
      if (ended === undefined) {
        throw new Error("The transaction handle was not captured");
      }
      await expect(repository.lockWorkspacePlan(WORKSPACE_ID, ended)).rejects.toThrow("not active");
    });
  });
});
