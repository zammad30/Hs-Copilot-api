import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { Clock } from "../src/common/time/clock.js";
import { buildSeedAppConfig } from "../src/config/seed-env.js";
import { runSeedCommand } from "../src/modules/seed/seed.command.js";
import { createSeedContext } from "../src/modules/seed/seed.context.js";
import type { SeedContext } from "../src/modules/seed/seed.context.js";
import { classificationResponseSchema } from "../src/modules/classifications/classifications.schemas.js";
import { DEMO_PEOPLE } from "../src/modules/seed/seed.plan.js";
import { SeedRepository } from "../src/modules/seed/seed.repository.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const START = "2026-03-01T12:00:00.000Z";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const PASSWORD = "Demo-Passw0rd!";
const TARGET = "test target";
const TABLES = ["workspaces", "members", "users", "review_rules", "sessions"] as const;
const ACTIVE = DEMO_PEOPLE.filter((person) => person.status === "active");

describe("db:seed (e2e)", () => {
  let database: TestDatabase;
  const contexts: SeedContext[] = [];
  const apps: NestExpressApplication[] = [];

  beforeAll(async () => {
    database = await createTestDatabase();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
    vi.spyOn(Clock.prototype, "now").mockImplementation(() => new Date(START));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(contexts.splice(0).map((context) => context.close()));
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  async function openContext(): Promise<SeedContext> {
    const context = await createSeedContext(
      buildSeedAppConfig({
        nodeEnv: "test",
        directUrl: database.url,
        password: PASSWORD,
        passwordHashLogN: 10,
      }),
    );
    contexts.push(context);
    return context;
  }

  async function run() {
    const context = await openContext();
    return context.service.execute(PASSWORD, TARGET);
  }

  async function rows(sql: string): Promise<Record<string, unknown>[]> {
    return (await database.pool.query<Record<string, unknown>>(sql)).rows;
  }

  async function snapshot(): Promise<Record<string, Record<string, unknown>[]>> {
    const result: Record<string, Record<string, unknown>[]> = {};
    for (const table of TABLES) {
      result[table] = await rows(`SELECT * FROM ${table} ORDER BY 1, 2`);
    }
    return result;
  }

  async function countOf(table: (typeof TABLES)[number]): Promise<number> {
    return Number((await rows(`SELECT count(*) AS count FROM ${table}`))[0]?.count);
  }

  async function newApp(): Promise<NestExpressApplication> {
    const app = await createTestApp({ databaseUrl: database.url });
    apps.push(app);
    return app;
  }

  function cookieOf(response: request.Response): string {
    const header: unknown = response.headers["set-cookie"];
    const first = Array.isArray(header) ? String(header[0]) : "";
    return first.split(";")[0] ?? "";
  }

  describe("a fresh database", () => {
    it("seeds the demo and reports it with exit code 0", async () => {
      const report = await run();

      expect(report.exitCode).toBe(0);
      expect(report.text).toContain(`Seeded the demo workspace "Demo workspace"`);
      expect(report.text).toContain(TARGET);
    });

    it("writes the workspace: plan team, US_HTS, the time of the clock", async () => {
      await run();

      expect(await rows("SELECT * FROM workspaces")).toEqual([
        {
          id: expect.any(String),
          name: "Demo workspace",
          default_jurisdiction: "US_HTS",
          plan: "team",
          created_at: new Date(START),
          updated_at: new Date(START),
        },
      ]);
    });

    it("writes the default review rules for that workspace", async () => {
      await run();
      const workspaceId = (await rows("SELECT id FROM workspaces"))[0]?.id;

      expect(await rows("SELECT * FROM review_rules")).toEqual([
        {
          workspace_id: workspaceId,
          highlight_above: 90,
          require_review_below: 80,
          require_clarifying_question: true,
          require_override_reason: true,
          second_approver_chapters: [],
          created_at: new Date(START),
          updated_at: new Date(START),
        },
      ]);
    });

    it("writes 5 members: roles, statuses and last_active_at for active members only", async () => {
      await run();
      const workspaceId = (await rows("SELECT id FROM workspaces"))[0]?.id;

      const members = await rows("SELECT * FROM members ORDER BY email");

      expect(members).toEqual([
        member(workspaceId, "alex.morgan@hs-copilot.test", "admin", "active"),
        member(workspaceId, "jordan.lee@hs-copilot.test", "analyst", "active"),
        member(workspaceId, "mina.patel@hs-copilot.test", "reviewer", "active"),
        member(workspaceId, "sam.rivera@hs-copilot.test", "admin", "active"),
        {
          ...member(workspaceId, "taylor.kim@hs-copilot.test", "analyst", "invited"),
          invite_token_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
          invite_expires_at: new Date(new Date(START).getTime() + WEEK_MS),
          last_active_at: null,
        },
      ]);
    });

    function member(workspaceId: unknown, email: string, role: string, status: string) {
      return {
        id: expect.any(String),
        workspace_id: workspaceId,
        email,
        role,
        status,
        invite_token_hash: null,
        invite_expires_at: null,
        last_active_at: new Date(START),
        created_at: new Date(START),
        updated_at: new Date(START),
      };
    }

    it("writes a user for each active member with the member id, and none for the invited one", async () => {
      await run();

      const users = await rows(
        `SELECT u.id, u.email, u.name, u.password_hash, u.workspace_id, m.id AS member_id
         FROM users u JOIN members m ON m.id = u.id AND m.workspace_id = u.workspace_id
         ORDER BY u.email`,
      );
      expect(users.map((user) => [user.email, user.name])).toEqual(
        ACTIVE.map((person) => [person.email, person.name]).sort((a, b) =>
          String(a[0]).localeCompare(String(b[0])),
        ),
      );
      expect(users.every((user) => user.id === user.member_id)).toBe(true);
      expect(await countOf("users")).toBe(4);
      const hashes = users.map((user) => String(user.password_hash));
      expect(new Set(hashes).size).toBe(4);
      for (const hash of hashes) {
        expect(hash).toMatch(/^\$scrypt\$ln=10,r=8,p=1\$/);
        expect(hash).not.toContain(PASSWORD);
      }
    });

    it("creates no session", async () => {
      await run();
      expect(await countOf("sessions")).toBe(0);
    });
  });

  describe("signing in", () => {
    it("lets each of the 4 active users sign in with the seed password", async () => {
      await run();
      const app = await newApp();

      for (const person of ACTIVE) {
        const response = await testRequest(app)
          .post("/api/v1/auth/sign-in")
          .send({ email: person.email, password: PASSWORD });
        expect(response.status).toBe(200);
        expect(response.body.session).toMatchObject({
          email: person.email,
          name: person.name,
          role: person.role,
          workspaceName: "Demo workspace",
        });
      }
    });

    it("refuses a wrong password and the invited person", async () => {
      await run();
      const app = await newApp();

      await testRequest(app)
        .post("/api/v1/auth/sign-in")
        .send({ email: "alex.morgan@hs-copilot.test", password: `${PASSWORD}x` })
        .expect(401);
      const taylor = await testRequest(app)
        .post("/api/v1/auth/sign-in")
        .send({ email: "taylor.kim@hs-copilot.test", password: PASSWORD });
      expect(taylor.status).toBe(401);
      expect(taylor.body.error.code).toBe("invalid_credentials");
    });

    it("gives the invited person no usable token: a random token is a 400 invalid_invite", async () => {
      await run();
      const app = await newApp();

      const response = await testRequest(app)
        .post("/api/v1/auth/accept-invite")
        .send({ token: "A".repeat(43), name: "Taylor Kim", password: PASSWORD });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        error: { code: "invalid_invite", message: "Invalid or expired invite" },
      });
      expect(await countOf("users")).toBe(4);
    });

    it("lists 5 people sorted by name, the invited one last", async () => {
      await run();
      const app = await newApp();
      const signIn = await testRequest(app)
        .post("/api/v1/auth/sign-in")
        .send({ email: "alex.morgan@hs-copilot.test", password: PASSWORD })
        .expect(200);

      const response = await testRequest(app)
        .get("/api/v1/members")
        .set("Cookie", cookieOf(signIn));

      expect(response.status).toBe(200);
      expect(response.body.total).toBe(5);
      expect(
        (response.body.items as Record<string, unknown>[]).map((item) => [
          item.name,
          item.role,
          item.status,
        ]),
      ).toEqual([
        ["Alex Morgan", "admin", "active"],
        ["Jordan Lee", "analyst", "active"],
        ["Mina Patel", "reviewer", "active"],
        ["Sam Rivera", "admin", "active"],
        ["taylor.kim@hs-copilot.test", "analyst", "invited"],
      ]);
      const taylor = (response.body.items as Record<string, unknown>[]).at(-1);
      expect(taylor).not.toHaveProperty("lastActiveAt");
      expect(taylor).not.toHaveProperty("inviteToken");
    });
  });

  describe("the sample classifications", () => {
    const PERSON_NAMES = [...DEMO_PEOPLE.map((person) => person.name), "AI agent"];

    async function classificationState(): Promise<Record<string, Record<string, unknown>[]>> {
      return {
        classifications: await rows("SELECT * FROM classifications ORDER BY id"),
        audit: await rows("SELECT * FROM classification_audit_entries ORDER BY seq"),
        runs: await rows("SELECT * FROM agent_runs ORDER BY id"),
        usage: await rows("SELECT * FROM usage_counters ORDER BY period_key"),
      };
    }

    it("writes 8 sample records with all four statuses, one override, a pending request and an undo", async () => {
      await run();

      const stored = await rows(
        `SELECT status, overridden, model_is_sample, prev_status, jurisdiction, suggested_code
         FROM classifications ORDER BY created_at DESC`,
      );
      expect(stored).toHaveLength(8);
      expect(new Set(stored.map((row) => row.status))).toEqual(
        new Set(["approved", "rejected", "needs_review", "pending"]),
      );
      expect(stored.filter((row) => row.overridden === true)).toHaveLength(1);
      expect(stored.every((row) => row.model_is_sample === true)).toBe(true);
      expect(stored.filter((row) => row.status === "pending")).toHaveLength(1);
      expect(
        await rows("SELECT 1 FROM classification_audit_entries WHERE action = 'undone'"),
      ).toHaveLength(1);
      expect(await rows("SELECT 1 FROM agent_runs")).toHaveLength(8);
    });

    it("uses the demo people as actors and dates in the past relative to the clock", async () => {
      await run();

      const actors = await rows("SELECT DISTINCT actor FROM classification_audit_entries");
      for (const row of actors) {
        expect(PERSON_NAMES).toContain(row.actor);
      }
      const dates = await rows(
        `SELECT min(created_at) AS oldest, max(updated_at) AS newest FROM classifications`,
      );
      const { newest, oldest } = dates[0] ?? {};
      expect(newest).toBeInstanceOf(Date);
      expect(oldest).toBeInstanceOf(Date);
      expect(Number(newest)).toBeLessThanOrEqual(new Date(START).getTime());
      expect(Number(oldest)).toBeGreaterThan(new Date(START).getTime() - 30 * 24 * 3600 * 1000);
    });

    it("writes usage counters that match: the lifetime row and the month of the clock", async () => {
      await run();

      expect(
        await rows(
          "SELECT period_key, classifications_used, batch_uploads_used FROM usage_counters ORDER BY period_key",
        ),
      ).toEqual([
        { period_key: "2026-03", classifications_used: 8, batch_uploads_used: 0 },
        { period_key: "lifetime", classifications_used: 8, batch_uploads_used: 0 },
      ]);
    });

    it("shows through the real API: the list, strict records, the usage and a decision on a sample", async () => {
      await run();
      const app = await createTestApp({
        databaseUrl: database.url,
        clock: new FakeClock(START),
      });
      apps.push(app);
      const signIn = await testRequest(app)
        .post("/api/v1/auth/sign-in")
        .send({ email: "mina.patel@hs-copilot.test", password: PASSWORD })
        .expect(200);
      const cookie = cookieOf(signIn);

      const list = await testRequest(app).get("/api/v1/classifications").set("Cookie", cookie);
      expect(list.status).toBe(200);
      expect(list.body.total).toBe(8);
      for (const item of list.body.items as { id: string }[]) {
        const detail = await testRequest(app)
          .get(`/api/v1/classifications/${item.id}`)
          .set("Cookie", cookie);
        expect(detail.status).toBe(200);
        expect(classificationResponseSchema.parse(detail.body).model?.isSample).toBe(true);
        const run = await testRequest(app)
          .get(`/api/v1/agent-runs/${String(detail.body.agentRunId)}`)
          .set("Cookie", cookie);
        expect(run.status).toBe(200);
      }
      const workspace = await testRequest(app).get("/api/v1/workspace").set("Cookie", cookie);
      expect(workspace.body.usage.classificationsUsed).toBe(8);

      const undoable = (list.body.items as { id: string; status: string }[]).find(
        (item) => item.status === "approved",
      );
      const undo = await testRequest(app)
        .post(`/api/v1/classifications/${String(undoable?.id)}/decision`)
        .set("Cookie", cookie)
        .send({ action: "undo" });
      expect(undo.status).toBe(200);
    });

    it("tops up a complete demo that has members and no classifications, once, and changes no member", async () => {
      await run();
      const members = await snapshot();
      await database.pool.query("DELETE FROM classifications");
      await database.pool.query("DELETE FROM usage_counters");

      const report = await run();

      expect(report.exitCode).toBe(0);
      expect(report.text).toContain("Its members were not changed");
      expect(report.text).toContain("Added 8 sample classifications");
      expect(await snapshot()).toEqual(members);
      expect(await rows("SELECT 1 FROM classifications")).toHaveLength(8);
      expect(
        await rows("SELECT 1 FROM usage_counters WHERE classifications_used = 8"),
      ).toHaveLength(2);

      const again = await run();
      expect(again.text).toContain("Nothing was changed");
      expect(await rows("SELECT 1 FROM classifications")).toHaveLength(8);
    });

    it("changes nothing on a second run, records, entries, runs and usage included", async () => {
      await run();
      const before = await classificationState();

      await run();

      expect(await classificationState()).toEqual(before);
    });

    it("writes nothing at all when a sample fails, and the next run seeds everything", async () => {
      const insert = vi
        .spyOn(SeedRepository.prototype, "insertClassification")
        .mockRejectedValueOnce(Object.assign(new Error("boom"), { code: "XX000" }));

      const report = await run();

      expect(report.exitCode).toBe(1);
      expect(report.text).toBe("Seeding failed (code XX000). Nothing was written.\n");
      expect(await countOf("workspaces")).toBe(0);
      expect(await rows("SELECT 1 FROM classifications")).toHaveLength(0);

      insert.mockRestore();
      expect((await run()).exitCode).toBe(0);
      expect(await rows("SELECT 1 FROM classifications")).toHaveLength(8);
    });
  });

  describe("a second run", () => {
    it("changes nothing and says so", async () => {
      await run();
      const before = await snapshot();

      const report = await run();

      expect(report.exitCode).toBe(0);
      expect(report.text).toContain("already exists");
      expect(report.text).toContain("Nothing was changed");
      expect(await snapshot()).toEqual(before);
    });

    it("still counts the demo as complete after the invite expired", async () => {
      await run();
      await database.pool.query(
        "UPDATE members SET invite_expires_at = $1 WHERE status = 'invited'",
        [new Date(new Date(START).getTime() - 1000)],
      );
      const before = await snapshot();

      const report = await run();

      expect(report.exitCode).toBe(0);
      expect(report.text).toContain("already exists");
      expect(await snapshot()).toEqual(before);
    });
  });

  describe("a partial state", () => {
    it("is refused and unchanged when a demo email exists in a foreign workspace", async () => {
      await createSignedInUser(database, {
        now: new Date(START),
        email: "mina.patel@hs-copilot.test",
        role: "analyst",
      });
      const before = await snapshot();

      const report = await run();

      expect(report.exitCode).toBe(1);
      expect(report.text).toContain("Refusing to seed");
      expect(await snapshot()).toEqual(before);
    });

    it("is refused and unchanged when the invited row is missing", async () => {
      await run();
      await database.pool.query("DELETE FROM members WHERE status = 'invited'");
      const before = await snapshot();

      const report = await run();

      expect(report.exitCode).toBe(1);
      expect(report.text).toContain("Refusing to seed");
      expect(await snapshot()).toEqual(before);
    });

    it("hashes nothing when the state is partial", async () => {
      await createSignedInUser(database, {
        now: new Date(START),
        email: "sam.rivera@hs-copilot.test",
      });
      const context = await openContext();
      const { PasswordHasher } = await import("../src/modules/auth/password-hasher.service.js");
      const hashSpy = vi.spyOn(PasswordHasher.prototype, "hash");

      await context.service.execute(PASSWORD, TARGET);

      expect(hashSpy).not.toHaveBeenCalled();
    });
  });

  describe("a run that fails midway", () => {
    it("writes nothing, reports only the code, and the next run works", async () => {
      const insert = vi.spyOn(SeedRepository.prototype, "insertMember").mockRejectedValue(
        Object.assign(new Error(`password=${PASSWORD} postgresql://u:s3cretpass@h/db`), {
          code: "XX000",
        }),
      );

      const report = await run();

      expect(report).toEqual({
        text: "Seeding failed (code XX000). Nothing was written.\n",
        exitCode: 1,
      });
      expect(insert).toHaveBeenCalledTimes(1);
      for (const table of TABLES) {
        expect(await countOf(table)).toBe(0);
      }

      insert.mockRestore();
      const retry = await run();
      expect(retry.exitCode).toBe(0);
      expect(await countOf("members")).toBe(5);
    });

    it("leaves a complete demo when two runs start at the same moment", async () => {
      const first = await openContext();
      const second = await openContext();

      const reports = await Promise.all([
        first.service.execute(PASSWORD, TARGET),
        second.service.execute(PASSWORD, TARGET),
      ]);

      expect(reports.some((report) => report.exitCode === 0)).toBe(true);
      expect(await countOf("workspaces")).toBe(1);
      expect(await countOf("members")).toBe(5);
      expect(await countOf("users")).toBe(4);
      expect(await countOf("review_rules")).toBe(1);
    });
  });

  describe("the whole command", () => {
    const RAW: NodeJS.ProcessEnv = {
      DATABASE_DIRECT_URL: "postgresql://user:s3cretpass@localhost:5433/hs_copilot_dev",
      SEED_PASSWORD: PASSWORD,
      PASSWORD_HASH_LOG_N: "10",
    };

    // The command checks that its URL is not a test database, so the context is
    // built against the test database instead of the URL in RAW.
    function deps() {
      return {
        createContext: (config: { passwordHash: { logN: number } }) =>
          createSeedContext(
            buildSeedAppConfig({
              nodeEnv: "test",
              directUrl: database.url,
              password: PASSWORD,
              passwordHashLogN: config.passwordHash.logN,
            }),
          ),
      };
    }

    it("seeds, then says it already exists, and never prints the password or a hash", async () => {
      const captured: string[] = [];
      const capture = (chunk: unknown): boolean => {
        captured.push(String(chunk));
        return true;
      };
      const spies = [
        vi.spyOn(process.stdout, "write").mockImplementation(capture),
        vi.spyOn(process.stderr, "write").mockImplementation(capture),
        vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
          captured.push(args.map(String).join(" "));
        }),
        vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
          captured.push(args.map(String).join(" "));
        }),
        vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
          captured.push(args.map(String).join(" "));
        }),
        vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
          captured.push(args.map(String).join(" "));
        }),
      ];
      const out: string[] = [];
      const err: string[] = [];
      const io = {
        stdout: (text: string) => out.push(text),
        stderr: (text: string) => err.push(text),
      };

      let first: number;
      let second: number;
      try {
        first = await runSeedCommand(RAW, io, deps());
        second = await runSeedCommand(RAW, io, deps());
      } finally {
        for (const spy of spies) {
          spy.mockRestore();
        }
      }

      expect(first).toBe(0);
      expect(second).toBe(0);
      expect(out[0]).toContain(`Seeded the demo workspace "Demo workspace"`);
      expect(out[1]).toContain("already exists");
      expect(err[0]).toBe("db:seed target: localhost:5433/hs_copilot_dev (NODE_ENV=development)\n");
      const hashes = (await rows("SELECT password_hash FROM users")).map((row) =>
        String(row.password_hash),
      );
      expect(hashes).toHaveLength(4);
      const everything = [...captured, ...out, ...err].join("\n");
      for (const secret of [PASSWORD, "s3cretpass", ...hashes]) {
        expect(everything).not.toContain(secret);
      }
    });
  });
});
