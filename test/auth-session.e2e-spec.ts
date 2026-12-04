import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { members } from "../src/database/schema/members.table.js";
import { sessions } from "../src/database/schema/sessions.table.js";
import { hashToken } from "../src/common/tokens/opaque-token.js";
import { SessionRepository } from "../src/modules/auth/session.repository.js";
import { AuthProbeRoutesModule } from "./support/auth-probe-routes.module.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser, removeMemberLikeTheService } from "./support/signed-in-user.js";
import type { SignedInUser, SignedInUserOptions } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const START = "2026-03-01T12:00:00.000Z";
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const ANY = "/api/v1/auth-probe/any";
const PUBLIC = "/api/v1/auth-probe/public";
const ADMIN = "/api/v1/auth-probe/admin";
const DECIDERS = "/api/v1/auth-probe/deciders";

const BARRIER_TIMEOUT_MS = 10_000;

interface LookupBarrier {
  arrive(): Promise<void>;
  // The message of a barrier that timed out, so the test can fail with it
  // (a rejection inside a request would only show up as a 500).
  failure(): string | undefined;
}

// Releases every waiter once `expected` calls have arrived. After the timeout it
// releases them too and records how many arrived, so nothing hangs.
function createLookupBarrier(expected: number, timeoutMs: number): LookupBarrier {
  let arrived = 0;
  let failure: string | undefined;
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const timer = setTimeout(() => {
    failure = `barrier: only ${arrived} of ${expected} lookups arrived`;
    release();
  }, timeoutMs);
  return {
    async arrive() {
      arrived += 1;
      if (arrived === expected) {
        clearTimeout(timer);
        release();
      }
      await released;
    },
    failure: () => failure,
  };
}

describe("session lookup and AuthGuard (e2e)", () => {
  let database: TestDatabase;
  let app: NestExpressApplication;
  let clock: FakeClock;

  beforeAll(async () => {
    database = await createTestDatabase();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
    clock = new FakeClock(START);
    app = await createTestApp({
      databaseUrl: database.url,
      clock,
      extraModules: [AuthProbeRoutesModule],
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  function user(options: SignedInUserOptions = {}): Promise<SignedInUser> {
    return createSignedInUser(database, { now: clock.now(), ...options });
  }

  function get(path: string, cookie?: string): request.Test {
    const call = request(app.getHttpServer()).get(path);
    return cookie === undefined ? call : call.set("Cookie", cookie);
  }

  async function readSession(sessionId: string) {
    const db = drizzle({ client: database.pool });
    const rows = await db.select().from(sessions).where(eq(sessions.id, sessionId));
    const row = rows[0];
    if (row === undefined) {
      throw new Error("session row is missing");
    }
    return row;
  }

  async function readMember(memberId: string) {
    const db = drizzle({ client: database.pool });
    const rows = await db.select().from(members).where(eq(members.id, memberId));
    const row = rows[0];
    if (row === undefined) {
      throw new Error("member row is missing");
    }
    return row;
  }

  describe("who gets in", () => {
    it("answers 401 without a cookie", async () => {
      const response = await get(ANY);
      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        error: { code: "unauthenticated", message: "Authentication required" },
      });
    });

    it("answers 401 for a cookie in a bad format", async () => {
      for (const cookie of ["hs_session=short", "hs_session=", "other=value", "hs_session=%41"]) {
        expect((await get(ANY, cookie)).status).toBe(401);
      }
    });

    it("answers 401 for a well formed token that no session holds", async () => {
      const response = await get(ANY, `hs_session=${"A".repeat(43)}`);
      expect(response.status).toBe(401);
    });

    it("answers 401 when the cookie appears twice, even with a valid token", async () => {
      const signedIn = await user();
      const response = await get(ANY, `${signedIn.cookie}; ${signedIn.cookie}`);
      expect(response.status).toBe(401);
    });

    it("answers 401 for an expired session and 200 just before the expiry", async () => {
      // Under 5 minutes, so the request before the expiry does not slide it.
      const signedIn = await user({ expiresAt: new Date(clock.now().getTime() + 4 * MINUTE_MS) });
      clock.advance(4 * MINUTE_MS - 1);
      expect((await get(ANY, signedIn.cookie)).status).toBe(200);
      clock.advance(1);
      expect((await get(ANY, signedIn.cookie)).status).toBe(401);
    });

    it("answers 401 for a removed member", async () => {
      const admin = await user({ role: "admin" });
      const reviewer = await user({ role: "reviewer", workspaceId: admin.workspaceId });
      expect((await get(ANY, reviewer.cookie)).status).toBe(200);
      await removeMemberLikeTheService(database, reviewer);
      expect((await get(ANY, reviewer.cookie)).status).toBe(401);
      expect((await get(ANY, admin.cookie)).status).toBe(200);
    });

    it("returns the user of the session and nothing secret", async () => {
      const signedIn = await user({ role: "reviewer", name: "Mina", workspaceName: "Acme" });
      const response = await get(ANY, signedIn.cookie);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        userId: signedIn.userId,
        workspaceId: signedIn.workspaceId,
        email: signedIn.email,
        name: "Mina",
        role: "reviewer",
        workspaceName: "Acme",
      });
      const everything = JSON.stringify(response.body) + JSON.stringify(response.headers);
      expect(everything).not.toContain(signedIn.token);
      expect(everything).not.toContain(hashToken(signedIn.token));
      expect(everything).not.toContain("not-a-real-hash");
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(response.headers["cache-control"]).toBe("no-store");
    });
  });

  describe("public routes", () => {
    it("work without a session, with a bad cookie and with a good one", async () => {
      const signedIn = await user();
      expect((await get(PUBLIC)).status).toBe(200);
      expect((await get(PUBLIC, "hs_session=nonsense")).status).toBe(200);
      expect((await get(PUBLIC, signedIn.cookie)).status).toBe(200);
    });

    it("do not look the session up or touch it", async () => {
      const signedIn = await user({ lastUsedAt: new Date(clock.now().getTime() - DAY_MS) });
      const before = await readSession(signedIn.sessionId);
      await get(PUBLIC, signedIn.cookie);
      const after = await readSession(signedIn.sessionId);
      expect(after.lastUsedAt).toEqual(before.lastUsedAt);
    });
  });

  describe("roles", () => {
    it("lets every signed-in role through a route without @Roles", async () => {
      for (const role of ["admin", "reviewer", "analyst"] as const) {
        const signedIn = await user({ role });
        expect((await get(ANY, signedIn.cookie)).status).toBe(200);
      }
    });

    it("answers 403 for a wrong role and 200 for a right one", async () => {
      const admin = await user({ role: "admin" });
      const reviewer = await user({ role: "reviewer", workspaceId: admin.workspaceId });
      const analyst = await user({ role: "analyst", workspaceId: admin.workspaceId });

      expect((await get(ADMIN, admin.cookie)).status).toBe(200);
      const reviewerOnAdmin = await get(ADMIN, reviewer.cookie);
      expect(reviewerOnAdmin.status).toBe(403);
      expect(reviewerOnAdmin.body).toEqual({ error: { code: "forbidden", message: "Forbidden" } });
      expect((await get(ADMIN, analyst.cookie)).status).toBe(403);

      expect((await get(DECIDERS, admin.cookie)).status).toBe(200);
      expect((await get(DECIDERS, reviewer.cookie)).status).toBe(200);
      expect((await get(DECIDERS, analyst.cookie)).status).toBe(403);
    });

    it("answers 401, not 403, when there is no session on a role route", async () => {
      expect((await get(ADMIN)).status).toBe(401);
    });

    it("applies a role change on the next request, up and down", async () => {
      const admin = await user({ role: "admin" });
      const member = await user({ role: "analyst", workspaceId: admin.workspaceId });
      const db = drizzle({ client: database.pool });

      expect((await get(ADMIN, member.cookie)).status).toBe(403);
      await db.update(members).set({ role: "admin" }).where(eq(members.id, member.userId));
      expect((await get(ADMIN, member.cookie)).status).toBe(200);
      await db.update(members).set({ role: "analyst" }).where(eq(members.id, member.userId));
      expect((await get(ADMIN, member.cookie)).status).toBe(403);
    });
  });

  describe("sliding expiry and lastActiveAt", () => {
    it("does not write before 5 minutes and writes at 5 minutes", async () => {
      const signedIn = await user();
      const first = await readSession(signedIn.sessionId);

      clock.advance(5 * MINUTE_MS - 1);
      await get(ANY, signedIn.cookie);
      expect((await readSession(signedIn.sessionId)).expiresAt).toEqual(first.expiresAt);
      expect((await readMember(signedIn.userId)).lastActiveAt).toEqual(new Date(START));

      clock.advance(1);
      await get(ANY, signedIn.cookie);
      const later = await readSession(signedIn.sessionId);
      expect(later.lastUsedAt).toEqual(clock.now());
      expect(later.expiresAt).toEqual(new Date(clock.now().getTime() + 7 * DAY_MS));
      expect((await readMember(signedIn.userId)).lastActiveAt).toEqual(clock.now());
    });

    it("sets lastActiveAt when it is null, then leaves it for 5 minutes", async () => {
      const signedIn = await user({ lastActiveAt: null });
      expect((await readMember(signedIn.userId)).lastActiveAt).toBeNull();

      await get(ANY, signedIn.cookie);
      expect((await readMember(signedIn.userId)).lastActiveAt).toEqual(new Date(START));

      clock.advance(2 * MINUTE_MS);
      await get(ANY, signedIn.cookie);
      expect((await readMember(signedIn.userId)).lastActiveAt).toEqual(new Date(START));
    });

    it("changes only last_active_at of the member, not even updated_at", async () => {
      const signedIn = await user({ lastActiveAt: null });
      const before = await readMember(signedIn.userId);
      await get(ANY, signedIn.cookie);
      const after = await readMember(signedIn.userId);
      expect({ ...after, lastActiveAt: null }).toEqual({ ...before, lastActiveAt: null });
      expect(after.lastActiveAt).not.toBeNull();
    });

    it("keeps an expired-by-the-clock session from being extended", async () => {
      const signedIn = await user({
        lastUsedAt: new Date(clock.now().getTime() - 10 * MINUTE_MS),
        expiresAt: new Date(clock.now().getTime() + MINUTE_MS),
      });
      clock.advance(2 * MINUTE_MS);
      expect((await get(ANY, signedIn.cookie)).status).toBe(401);
      const row = await readSession(signedIn.sessionId);
      expect(row.expiresAt).toEqual(new Date(new Date(START).getTime() + MINUTE_MS));
    });

    // The touch is skipped when another request already refreshed the row before
    // this request's lookup ran, so without a barrier the number of touch calls
    // depends on timing (the pool is small, lookups are spread out). The barrier
    // holds every request after its lookup until all 20 lookups have read the
    // stale row, so all 20 must try to write and the conditional UPDATEs alone
    // decide who wins. The wrapper waits after the lookup returned, so its pool
    // connection is already released. vi.restoreAllMocks() in afterEach removes it.
    it("writes once for 20 parallel requests of a stale session", async () => {
      const signedIn = await user({
        lastUsedAt: new Date(clock.now().getTime() - 10 * MINUTE_MS),
        lastActiveAt: null,
      });
      const repository = app.get(SessionRepository, { strict: false });
      const barrier = createLookupBarrier(20, BARRIER_TIMEOUT_MS);
      const realLookup = repository.findByTokenHash.bind(repository);
      vi.spyOn(repository, "findByTokenHash").mockImplementation(async (tokenHash, now) => {
        const found = await realLookup(tokenHash, now);
        await barrier.arrive();
        return found;
      });
      const sessionSpy = vi.spyOn(repository, "touchSession");
      const memberSpy = vi.spyOn(repository, "touchMemberActivity");

      const responses = await Promise.all(
        Array.from({ length: 20 }, () => get(ANY, signedIn.cookie)),
      );
      expect(barrier.failure()).toBeUndefined();
      expect(responses.every((response) => response.status === 200)).toBe(true);

      expect(sessionSpy).toHaveBeenCalledTimes(20);
      expect(memberSpy).toHaveBeenCalledTimes(20);
      const sessionWrites = await Promise.all(sessionSpy.mock.results.map((r) => r.value));
      const memberWrites = await Promise.all(memberSpy.mock.results.map((r) => r.value));
      expect(sessionWrites.reduce((sum, count) => sum + count, 0)).toBe(1);
      expect(memberWrites.reduce((sum, count) => sum + count, 0)).toBe(1);
    });

    it("sends no touch when an earlier request already refreshed the session", async () => {
      const signedIn = await user({
        lastUsedAt: new Date(clock.now().getTime() - 10 * MINUTE_MS),
        lastActiveAt: null,
      });
      const repository = app.get(SessionRepository, { strict: false });
      const sessionSpy = vi.spyOn(repository, "touchSession");
      const memberSpy = vi.spyOn(repository, "touchMemberActivity");

      expect((await get(ANY, signedIn.cookie)).status).toBe(200);
      expect(sessionSpy).toHaveBeenCalledTimes(1);
      expect(memberSpy).toHaveBeenCalledTimes(1);
      const sessionAfterFirst = await readSession(signedIn.sessionId);
      const memberAfterFirst = await readMember(signedIn.userId);
      expect(sessionAfterFirst.lastUsedAt).toEqual(clock.now());
      expect(memberAfterFirst.lastActiveAt).toEqual(clock.now());

      expect((await get(ANY, signedIn.cookie)).status).toBe(200);
      expect(sessionSpy).toHaveBeenCalledTimes(1);
      expect(memberSpy).toHaveBeenCalledTimes(1);
      expect(await readSession(signedIn.sessionId)).toEqual(sessionAfterFirst);
      expect(await readMember(signedIn.userId)).toEqual(memberAfterFirst);
    });

    it("sends no touch for a fresh session", async () => {
      const signedIn = await user();
      const repository = app.get(SessionRepository, { strict: false });
      const sessionSpy = vi.spyOn(repository, "touchSession");
      const memberSpy = vi.spyOn(repository, "touchMemberActivity");
      await get(ANY, signedIn.cookie);
      expect(sessionSpy).not.toHaveBeenCalled();
      expect(memberSpy).not.toHaveBeenCalled();
    });

    it("still answers 200 when the touch fails, and logs only the error code", async () => {
      const signedIn = await user({
        lastUsedAt: new Date(clock.now().getTime() - 10 * MINUTE_MS),
      });
      const secretText = "connect to db.internal.example failed";
      const repository = app.get(SessionRepository, { strict: false });
      vi.spyOn(repository, "touchSession").mockRejectedValue(
        Object.assign(new Error(secretText), { code: "ECONNRESET" }),
      );
      const warn = vi.spyOn(Logger.prototype, "warn");
      const error = vi.spyOn(Logger.prototype, "error");

      const response = await get(ANY, signedIn.cookie);
      expect(response.status).toBe(200);

      const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
      expect(logged).toContain("ECONNRESET");
      expect(logged).not.toContain(secretText);
      expect(logged).not.toContain(signedIn.token);
      expect(logged).not.toContain(hashToken(signedIn.token));
      expect(logged).not.toContain(signedIn.email);
    });
  });

  describe("workspace isolation", () => {
    it("gives each cookie its own workspace and ignores ids sent by the client", async () => {
      const one = await user({ workspaceName: "One" });
      const two = await user({ workspaceName: "Two" });

      const first = await get(
        `${ANY}?workspaceId=${two.workspaceId}&userId=${two.userId}`,
        one.cookie,
      ).set("X-Workspace-Id", two.workspaceId);
      expect(first.status).toBe(200);
      expect(first.body.workspaceId).toBe(one.workspaceId);
      expect(first.body.userId).toBe(one.userId);

      const second = await get(ANY, two.cookie);
      expect(second.body.workspaceId).toBe(two.workspaceId);
      expect(second.body.workspaceName).toBe("Two");
    });

    it("does not accept the token hash as a cookie", async () => {
      const signedIn = await user();
      const response = await get(ANY, `hs_session=${hashToken(signedIn.token).slice(0, 43)}`);
      expect(response.status).toBe(401);
    });
  });
});
