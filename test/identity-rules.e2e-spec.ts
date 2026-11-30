import { createHash } from "node:crypto";
import { Client } from "pg";
import type { Pool } from "pg";
import { readErrorCode } from "../src/common/errors/error-code.js";
import { IdGenerator } from "../src/common/ids/id-generator.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const ids = new IdGenerator();

function hashOf(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function errorCodeOf(action: Promise<unknown>): Promise<string | undefined> {
  try {
    await action;
  } catch (error) {
    return readErrorCode(error);
  }
  return "no error";
}

interface MemberOptions {
  email?: string;
  role?: "admin" | "reviewer" | "analyst";
  status?: "active" | "invited";
}

async function insertWorkspace(pool: Pool): Promise<string> {
  const id = ids.newId();
  await pool.query("INSERT INTO workspaces (id, name) VALUES ($1, $2)", [id, "Workspace"]);
  return id;
}

async function insertMember(
  pool: Pool,
  workspaceId: string,
  options: MemberOptions = {},
): Promise<{ id: string; email: string }> {
  const id = ids.newId();
  const email = options.email ?? `${id}@example.com`;
  const status = options.status ?? "active";
  if (status === "active") {
    await pool.query(
      `INSERT INTO members (id, workspace_id, email, role, status, last_active_at)
       VALUES ($1, $2, $3, $4, 'active', now())`,
      [id, workspaceId, email, options.role ?? "reviewer"],
    );
  } else {
    await pool.query(
      `INSERT INTO members (id, workspace_id, email, role, status, invite_token_hash, invite_expires_at)
       VALUES ($1, $2, $3, $4, 'invited', $5, now() + interval '7 days')`,
      [id, workspaceId, email, options.role ?? "reviewer", hashOf(id)],
    );
  }
  return { id, email };
}

async function insertUser(
  pool: Pool,
  workspaceId: string,
  member: { id: string; email: string },
): Promise<void> {
  await pool.query(
    `INSERT INTO users (id, workspace_id, email, name, password_hash)
     VALUES ($1, $2, $3, 'Test User', 'opaque-hash')`,
    [member.id, workspaceId, member.email],
  );
}

async function insertSession(pool: Pool, workspaceId: string, userId: string): Promise<void> {
  await pool.query(
    `INSERT INTO sessions (workspace_id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + interval '7 days')`,
    [workspaceId, userId, hashOf(ids.newId())],
  );
}

// Table names here are constants from this file, never user input.
async function countRows(pool: Pool, table: string, workspaceId?: string): Promise<number> {
  const column = table === "workspaces" ? "id" : "workspace_id";
  const result =
    workspaceId === undefined
      ? await pool.query<{ count: string }>(`SELECT count(*) AS count FROM ${table}`)
      : await pool.query<{ count: string }>(
          `SELECT count(*) AS count FROM ${table} WHERE ${column} = $1`,
          [workspaceId],
        );
  return Number(result.rows[0]?.count);
}

describe("identity database rules (e2e)", () => {
  let database: TestDatabase;
  let pool: Pool;

  beforeAll(async () => {
    database = await createTestDatabase();
    pool = database.pool;
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
  });

  describe("users", () => {
    it("accepts a user that matches its member", async () => {
      const workspaceId = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceId, { role: "admin" });
      await insertUser(pool, workspaceId, member);
      expect(await countRows(pool, "users", workspaceId)).toBe(1);
    });

    it("rejects a user without a member row", async () => {
      const workspaceId = await insertWorkspace(pool);
      const code = await errorCodeOf(
        insertUser(pool, workspaceId, { id: ids.newId(), email: "nobody@example.com" }),
      );
      expect(code).toBe("23503");
    });

    it("rejects a user whose email differs from the member email", async () => {
      const workspaceId = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceId);
      const code = await errorCodeOf(
        insertUser(pool, workspaceId, { id: member.id, email: "other@example.com" }),
      );
      expect(code).toBe("23503");
    });

    it("rejects a user that points at a member of another workspace", async () => {
      const workspaceA = await insertWorkspace(pool);
      const workspaceB = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceA);
      expect(await errorCodeOf(insertUser(pool, workspaceB, member))).toBe("23503");
    });

    it("rejects deleting a member that still has a user row", async () => {
      const workspaceId = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceId, { role: "reviewer" });
      await insertUser(pool, workspaceId, member);
      expect(await errorCodeOf(pool.query("DELETE FROM members WHERE id = $1", [member.id]))).toBe(
        "23503",
      );
      expect(await countRows(pool, "members", workspaceId)).toBe(1);
    });

    it("allows deleting the member after the user row is gone", async () => {
      const workspaceId = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceId, { role: "reviewer" });
      await insertUser(pool, workspaceId, member);
      await pool.query("DELETE FROM users WHERE id = $1", [member.id]);
      await pool.query("DELETE FROM members WHERE id = $1", [member.id]);
      expect(await countRows(pool, "members", workspaceId)).toBe(0);
    });

    it("lets one email be a member in two workspaces but a user in only one", async () => {
      const workspaceA = await insertWorkspace(pool);
      const workspaceB = await insertWorkspace(pool);
      const email = "same@example.com";
      const first = await insertMember(pool, workspaceA, { email });
      const second = await insertMember(pool, workspaceB, { email });
      await insertUser(pool, workspaceA, first);
      expect(await errorCodeOf(insertUser(pool, workspaceB, second))).toBe("23505");
    });

    it("rejects an email that is not lowercase and trimmed", async () => {
      const workspaceId = await insertWorkspace(pool);
      const code = await errorCodeOf(
        pool.query(
          `INSERT INTO members (workspace_id, email, role, status, last_active_at)
           VALUES ($1, ' Mixed@Example.com', 'reviewer', 'active', now())`,
          [workspaceId],
        ),
      );
      expect(code).toBe("23514");
    });

    it("rejects a blank name and an empty password hash", async () => {
      const workspaceId = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceId);
      expect(
        await errorCodeOf(
          pool.query(
            "INSERT INTO users (id, workspace_id, email, name, password_hash) VALUES ($1, $2, $3, '   ', 'x')",
            [member.id, workspaceId, member.email],
          ),
        ),
      ).toBe("23514");
      expect(
        await errorCodeOf(
          pool.query(
            "INSERT INTO users (id, workspace_id, email, name, password_hash) VALUES ($1, $2, $3, 'Name', '')",
            [member.id, workspaceId, member.email],
          ),
        ),
      ).toBe("23514");
    });
  });

  describe("members invite state", () => {
    it("accepts an active member without lastActiveAt", async () => {
      const workspaceId = await insertWorkspace(pool);
      await pool.query(
        "INSERT INTO members (workspace_id, email, role, status) VALUES ($1, 'a@example.com', 'reviewer', 'active')",
        [workspaceId],
      );
      expect(await countRows(pool, "members", workspaceId)).toBe(1);
    });

    it("rejects an active member that still has an invite token", async () => {
      const workspaceId = await insertWorkspace(pool);
      const code = await errorCodeOf(
        pool.query(
          `INSERT INTO members (workspace_id, email, role, status, invite_token_hash, invite_expires_at)
           VALUES ($1, 'a@example.com', 'reviewer', 'active', $2, now())`,
          [workspaceId, hashOf("x")],
        ),
      );
      expect(code).toBe("23514");
    });

    it("rejects an invited member with lastActiveAt", async () => {
      const workspaceId = await insertWorkspace(pool);
      const code = await errorCodeOf(
        pool.query(
          `INSERT INTO members (workspace_id, email, role, status, invite_token_hash, invite_expires_at, last_active_at)
           VALUES ($1, 'a@example.com', 'reviewer', 'invited', $2, now(), now())`,
          [workspaceId, hashOf("x")],
        ),
      );
      expect(code).toBe("23514");
    });

    it("rejects an invited member without a token hash", async () => {
      const workspaceId = await insertWorkspace(pool);
      const code = await errorCodeOf(
        pool.query(
          `INSERT INTO members (workspace_id, email, role, status, invite_expires_at)
           VALUES ($1, 'a@example.com', 'reviewer', 'invited', now())`,
          [workspaceId],
        ),
      );
      expect(code).toBe("23514");
    });

    it("accepts a valid invited member and a valid active member", async () => {
      const workspaceId = await insertWorkspace(pool);
      await insertMember(pool, workspaceId, { status: "invited" });
      await insertMember(pool, workspaceId, { status: "active" });
      expect(await countRows(pool, "members", workspaceId)).toBe(2);
    });
  });

  describe("sessions", () => {
    it("is deleted with its user", async () => {
      const workspaceId = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceId);
      await insertUser(pool, workspaceId, member);
      await insertSession(pool, workspaceId, member.id);
      await insertSession(pool, workspaceId, member.id);
      await pool.query("DELETE FROM users WHERE id = $1", [member.id]);
      expect(await countRows(pool, "sessions", workspaceId)).toBe(0);
    });

    it("fills lastUsedAt from the database default", async () => {
      const workspaceId = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceId);
      await insertUser(pool, workspaceId, member);
      await insertSession(pool, workspaceId, member.id);
      const result = await pool.query<{ last_used_at: Date | null }>(
        "SELECT last_used_at FROM sessions WHERE workspace_id = $1",
        [workspaceId],
      );
      expect(result.rows[0]?.last_used_at).toBeInstanceOf(Date);
    });

    it("rejects a session for a user of another workspace", async () => {
      const workspaceA = await insertWorkspace(pool);
      const workspaceB = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceA);
      await insertUser(pool, workspaceA, member);
      expect(await errorCodeOf(insertSession(pool, workspaceB, member.id))).toBe("23503");
    });

    it("rejects a token hash that is not 64 lowercase hex characters", async () => {
      const workspaceId = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceId);
      await insertUser(pool, workspaceId, member);
      const code = await errorCodeOf(
        pool.query(
          "INSERT INTO sessions (workspace_id, user_id, token_hash, expires_at) VALUES ($1, $2, 'plain-token', now() + interval '1 day')",
          [workspaceId, member.id],
        ),
      );
      expect(code).toBe("23514");
    });

    it("rejects a duplicate token hash", async () => {
      const workspaceId = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceId);
      await insertUser(pool, workspaceId, member);
      const insert = (): Promise<unknown> =>
        pool.query(
          "INSERT INTO sessions (workspace_id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')",
          [workspaceId, member.id, hashOf("same")],
        );
      await insert();
      expect(await errorCodeOf(insert())).toBe("23505");
    });

    it("rejects a session that expires before it is created", async () => {
      const workspaceId = await insertWorkspace(pool);
      const member = await insertMember(pool, workspaceId);
      await insertUser(pool, workspaceId, member);
      const code = await errorCodeOf(
        pool.query(
          "INSERT INTO sessions (workspace_id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, now() - interval '1 day')",
          [workspaceId, member.id, hashOf("old")],
        ),
      );
      expect(code).toBe("23514");
    });
  });

  describe("review rules", () => {
    it("fills the contract defaults", async () => {
      const workspaceId = await insertWorkspace(pool);
      await pool.query("INSERT INTO review_rules (workspace_id) VALUES ($1)", [workspaceId]);
      const result = await pool.query<{
        highlight_above: number;
        require_review_below: number;
        require_clarifying_question: boolean;
        require_override_reason: boolean;
        second_approver_chapters: string[];
      }>("SELECT * FROM review_rules WHERE workspace_id = $1", [workspaceId]);
      expect(result.rows[0]).toMatchObject({
        highlight_above: 90,
        require_review_below: 80,
        require_clarifying_question: true,
        require_override_reason: true,
        second_approver_chapters: [],
      });
    });

    it("allows only one row per workspace", async () => {
      const workspaceId = await insertWorkspace(pool);
      await pool.query("INSERT INTO review_rules (workspace_id) VALUES ($1)", [workspaceId]);
      expect(
        await errorCodeOf(
          pool.query("INSERT INTO review_rules (workspace_id) VALUES ($1)", [workspaceId]),
        ),
      ).toBe("23505");
    });

    it("rejects a workspace that does not exist", async () => {
      expect(
        await errorCodeOf(
          pool.query("INSERT INTO review_rules (workspace_id) VALUES ($1)", [ids.newId()]),
        ),
      ).toBe("23503");
    });

    it.each([
      ["a threshold above 100", 101, 80],
      ["a negative threshold", 90, -1],
      ["requireReviewBelow above highlightAbove", 70, 80],
    ])("rejects %s", async (_label, highlight, below) => {
      const workspaceId = await insertWorkspace(pool);
      const code = await errorCodeOf(
        pool.query(
          "INSERT INTO review_rules (workspace_id, highlight_above, require_review_below) VALUES ($1, $2, $3)",
          [workspaceId, highlight, below],
        ),
      );
      expect(code).toBe("23514");
    });

    it("accepts equal thresholds and valid chapters", async () => {
      const workspaceId = await insertWorkspace(pool);
      await pool.query(
        "INSERT INTO review_rules (workspace_id, highlight_above, require_review_below, second_approver_chapters) VALUES ($1, 80, 80, ARRAY['01', '85', '97'])",
        [workspaceId],
      );
      expect(await countRows(pool, "review_rules", workspaceId)).toBe(1);
    });

    it.each([["98"], ["00"], ["8"], ["abc"]])("rejects the chapter %s", async (chapter) => {
      const workspaceId = await insertWorkspace(pool);
      const code = await errorCodeOf(
        pool.query(
          "INSERT INTO review_rules (workspace_id, second_approver_chapters) VALUES ($1, ARRAY[$2]::text[])",
          [workspaceId, chapter],
        ),
      );
      expect(code).toBe("23514");
    });
  });

  describe("last admin trigger", () => {
    it("rejects deleting the only admin", async () => {
      const workspaceId = await insertWorkspace(pool);
      const admin = await insertMember(pool, workspaceId, { role: "admin" });
      expect(await errorCodeOf(pool.query("DELETE FROM members WHERE id = $1", [admin.id]))).toBe(
        "HS001",
      );
    });

    it("rejects demoting the only admin", async () => {
      const workspaceId = await insertWorkspace(pool);
      const admin = await insertMember(pool, workspaceId, { role: "admin" });
      expect(
        await errorCodeOf(
          pool.query("UPDATE members SET role = 'analyst' WHERE id = $1", [admin.id]),
        ),
      ).toBe("HS001");
    });

    it("rejects moving the only admin to another workspace", async () => {
      const workspaceA = await insertWorkspace(pool);
      const workspaceB = await insertWorkspace(pool);
      const admin = await insertMember(pool, workspaceA, { role: "admin" });
      expect(
        await errorCodeOf(
          pool.query("UPDATE members SET workspace_id = $1 WHERE id = $2", [workspaceB, admin.id]),
        ),
      ).toBe("HS001");
    });

    it("does not count an invited admin as an admin", async () => {
      const workspaceId = await insertWorkspace(pool);
      const admin = await insertMember(pool, workspaceId, { role: "admin" });
      await insertMember(pool, workspaceId, { role: "admin", status: "invited" });
      expect(await errorCodeOf(pool.query("DELETE FROM members WHERE id = $1", [admin.id]))).toBe(
        "HS001",
      );
    });

    it("counts admins of this workspace only", async () => {
      const workspaceA = await insertWorkspace(pool);
      const workspaceB = await insertWorkspace(pool);
      const admin = await insertMember(pool, workspaceA, { role: "admin" });
      await insertMember(pool, workspaceB, { role: "admin" });
      expect(await errorCodeOf(pool.query("DELETE FROM members WHERE id = $1", [admin.id]))).toBe(
        "HS001",
      );
    });

    it("allows removing an admin while another admin is left, then protects the last", async () => {
      const workspaceId = await insertWorkspace(pool);
      const first = await insertMember(pool, workspaceId, { role: "admin" });
      const second = await insertMember(pool, workspaceId, { role: "admin" });
      await pool.query("UPDATE members SET role = 'reviewer' WHERE id = $1", [first.id]);
      expect(await errorCodeOf(pool.query("DELETE FROM members WHERE id = $1", [second.id]))).toBe(
        "HS001",
      );
      await pool.query("DELETE FROM members WHERE id = $1", [first.id]);
      expect(await countRows(pool, "members", workspaceId)).toBe(1);
    });

    it("never blocks changes to members who are not active admins", async () => {
      const workspaceId = await insertWorkspace(pool);
      await insertMember(pool, workspaceId, { role: "admin" });
      const reviewer = await insertMember(pool, workspaceId, { role: "reviewer" });
      const invited = await insertMember(pool, workspaceId, { role: "admin", status: "invited" });
      await pool.query("UPDATE members SET role = 'analyst' WHERE id = $1", [reviewer.id]);
      await pool.query("DELETE FROM members WHERE id = $1", [invited.id]);
      await pool.query("DELETE FROM members WHERE id = $1", [reviewer.id]);
      expect(await countRows(pool, "members", workspaceId)).toBe(1);
    });

    it("deletes a workspace that has a single admin with everything under it", async () => {
      const workspaceId = await insertWorkspace(pool);
      const admin = await insertMember(pool, workspaceId, { role: "admin" });
      const reviewer = await insertMember(pool, workspaceId, { role: "reviewer" });
      await insertMember(pool, workspaceId, { status: "invited" });
      await insertUser(pool, workspaceId, admin);
      await insertUser(pool, workspaceId, reviewer);
      await insertSession(pool, workspaceId, admin.id);
      await pool.query("INSERT INTO review_rules (workspace_id) VALUES ($1)", [workspaceId]);

      await pool.query("DELETE FROM workspaces WHERE id = $1", [workspaceId]);

      expect(await countRows(pool, "workspaces")).toBe(0);
      expect(await countRows(pool, "members")).toBe(0);
      expect(await countRows(pool, "users")).toBe(0);
      expect(await countRows(pool, "sessions")).toBe(0);
      expect(await countRows(pool, "review_rules")).toBe(0);
    });

    // Not a race by luck: client A holds the workspace lock inside its open
    // transaction, and client B is only released after the database reports it
    // is waiting on that lock. So the order is always the same.
    it("lets only one of two concurrent removals of the last two admins succeed", async () => {
      const workspaceId = await insertWorkspace(pool);
      const first = await insertMember(pool, workspaceId, { role: "admin" });
      const second = await insertMember(pool, workspaceId, { role: "admin" });

      const clientA = new Client({ connectionString: database.url });
      const clientB = new Client({ connectionString: database.url });
      await clientA.connect();
      await clientB.connect();
      try {
        const pidResult = await clientB.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        const pidOfB = pidResult.rows[0]?.pid;

        await clientA.query("BEGIN");
        await clientB.query("BEGIN");
        await clientA.query("DELETE FROM members WHERE id = $1", [first.id]);

        // The handler is attached at once, so an early rejection is never unhandled.
        const outcomeB = errorCodeOf(
          clientB.query("DELETE FROM members WHERE id = $1", [second.id]),
        );

        let isWaiting = false;
        for (let attempt = 0; attempt < 100 && !isWaiting; attempt += 1) {
          const activity = await pool.query<{ wait_event_type: string | null }>(
            "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
            [pidOfB],
          );
          isWaiting = activity.rows[0]?.wait_event_type === "Lock";
          if (!isWaiting) {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 50);
            });
          }
        }
        expect(isWaiting).toBe(true);

        await clientA.query("COMMIT");
        expect(await outcomeB).toBe("HS001");
        await clientB.query("ROLLBACK");
      } finally {
        await clientA.end();
        await clientB.end();
      }

      const admins = await pool.query<{ id: string }>(
        "SELECT id FROM members WHERE workspace_id = $1 AND role = 'admin' AND status = 'active'",
        [workspaceId],
      );
      expect(admins.rows.map((row) => row.id)).toEqual([second.id]);
    });
  });
});
