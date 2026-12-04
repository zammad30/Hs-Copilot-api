import { createHash } from "node:crypto";
import { AppError, PlanLimitReachedError } from "../../common/errors/app-error.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import type { IdGenerator } from "../../common/ids/id-generator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Clock } from "../../common/time/clock.js";
import type { TokenGenerator } from "../../common/tokens/token-generator.js";
import type { Database } from "../../database/database.tokens.js";
import type { TransactionRunner } from "../../database/transaction-runner.js";
import { openTransaction } from "../../database/transaction.js";
import type { AuthService } from "../auth/auth.service.js";
import { PlanCatalog } from "../plans/plan-catalog.js";
import type { InvitedMemberRow, MemberRepository, MemberRow } from "./members.repository.js";
import { INVITE_LIFETIME_MS, MembersService } from "./members.service.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const MEMBER_ID = "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11";
const NEW_MEMBER_ID = "3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d";
const NOW = new Date("2026-03-01T12:00:00.000Z");
const WEEK_MS = 7 * 24 * 3600 * 1000;
const TOKEN = "Tt0123456789_-abcdefghijklmnopqrstuvwxyzABC";
const TOKEN_HASH = createHash("sha256").update(TOKEN, "utf8").digest("hex");
const CLOCK = { now: () => NOW } as unknown as Clock;

const ACTOR = {
  userId: "9c8d7e6f-5a4b-4c3d-8e2f-1a0b9c8d7e6f",
  workspaceId: WORKSPACE_ID,
  role: "admin",
} as unknown as AuthenticatedUser;
const INPUT = { email: "new@example.test", role: "reviewer" } as const;

const ACTIVE: MemberRow = {
  id: MEMBER_ID,
  name: "Mina Lee",
  email: "new@example.test",
  role: "admin",
  status: "active",
  lastActiveAt: NOW,
};
const INVITED: InvitedMemberRow = {
  id: "1d3c8a7e-5f55-4a0e-9f2b-3d7e6b1a4c22",
  name: "new@example.test",
  email: "new@example.test",
  role: "analyst",
  status: "invited",
  lastActiveAt: null,
  inviteExpiresAt: new Date(NOW.getTime() + 1000),
};

interface Setup {
  plan?: string | undefined;
  seats?: number;
  invited?: InvitedMemberRow;
  existing?: MemberRow;
  reissued?: number;
}

function harness(setup: Setup = {}) {
  const calls: string[] = [];
  const record = <T>(name: string, value: T) =>
    vi.fn((..._args: unknown[]) => {
      calls.push(name);
      return Promise.resolve(value);
    });
  const repository = {
    lockWorkspacePlan: record("lockWorkspacePlan", "plan" in setup ? setup.plan : "free"),
    findInvitedByEmailForUpdate: record("findInvitedByEmailForUpdate", setup.invited),
    findByEmail: record("findByEmail", setup.existing),
    countSeats: record("countSeats", setup.seats ?? 0),
    insertInvited: record("insertInvited", undefined),
    reissueInvite: record("reissueInvite", setup.reissued ?? 1),
  };
  const newToken = vi.fn(() => TOKEN);
  const newId = vi.fn(() => NEW_MEMBER_ID);
  const tx = openTransaction({} as Database);
  const run = vi.fn((work: (transaction: typeof tx) => Promise<unknown>) => work(tx));
  const service = new MembersService(
    repository as unknown as MemberRepository,
    { run } as unknown as TransactionRunner,
    CLOCK,
    {} as unknown as AuthService,
    { newId } as unknown as IdGenerator,
    { newToken } as unknown as TokenGenerator,
    new PlanCatalog(),
  );
  return { service, repository, calls, newToken, newId, run, tx };
}

// Every argument a repository received, except the opaque transaction handle,
// as one string: the raw token must not be in it.
function repositoryArguments(h: ReturnType<typeof harness>): string {
  const seen: unknown[] = [];
  for (const fn of Object.values(h.repository)) {
    for (const call of fn.mock.calls) {
      seen.push(call.filter((argument) => argument !== h.tx));
    }
  }
  return JSON.stringify(seen);
}

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("MembersService.invite", () => {
  it("locks the workspace first, in one transaction, and passes the handle to every call", async () => {
    const h = harness();

    await h.service.invite(ACTOR, INPUT);

    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.calls).toEqual([
      "lockWorkspacePlan",
      "findInvitedByEmailForUpdate",
      "findByEmail",
      "countSeats",
      "insertInvited",
    ]);
    for (const fn of Object.values(h.repository)) {
      for (const call of fn.mock.calls) {
        expect(call.at(-1)).toBe(h.tx);
      }
    }
  });

  it("creates a new invite: the hash is stored and the raw token is not", async () => {
    const h = harness();

    const result = await h.service.invite(ACTOR, INPUT);

    expect(result).toEqual({
      isCreated: true,
      member: {
        id: NEW_MEMBER_ID,
        name: "new@example.test",
        email: "new@example.test",
        role: "reviewer",
        status: "invited",
        inviteToken: TOKEN,
      },
    });
    expect(h.repository.insertInvited).toHaveBeenCalledWith(
      WORKSPACE_ID,
      {
        id: NEW_MEMBER_ID,
        email: "new@example.test",
        role: "reviewer",
        tokenHash: TOKEN_HASH,
        expiresAt: new Date(NOW.getTime() + WEEK_MS),
        now: NOW,
      },
      h.tx,
    );
    expect(repositoryArguments(h)).not.toContain(TOKEN);
    expect(INVITE_LIFETIME_MS).toBe(WEEK_MS);
  });

  it("makes the token once, also when the email already exists", async () => {
    const created = harness();
    await created.service.invite(ACTOR, INPUT);
    expect(created.newToken).toHaveBeenCalledTimes(1);
    expect(created.newId).toHaveBeenCalledTimes(1);

    const existing = harness({ existing: ACTIVE });
    await existing.service.invite(ACTOR, INPUT);
    expect(existing.newToken).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["free", 1],
    ["solo", 1],
    ["team", 5],
  ])("takes the seat limit of the %s plan from the catalog (%i)", async (plan, limit) => {
    const full = harness({ plan, seats: limit });
    const error = await errorOf(full.service.invite(ACTOR, INPUT));

    expect(error).toBeInstanceOf(PlanLimitReachedError);
    expect(error).toMatchObject({
      status: 403,
      code: "plan_limit_reached",
      details: { reason: "seats", limit, used: limit },
    });
    expect(full.repository.insertInvited).not.toHaveBeenCalled();

    const open = harness({ plan, seats: limit - 1 });
    expect((await open.service.invite(ACTOR, INPUT)).isCreated).toBe(true);
  });

  it("counts seats at the time of the request", async () => {
    const h = harness();
    await h.service.invite(ACTOR, INPUT);
    expect(h.repository.countSeats).toHaveBeenCalledWith(WORKSPACE_ID, NOW, h.tx);
  });

  it("returns an active member unchanged: no token, no seat check, no write, even on a full plan", async () => {
    const h = harness({ plan: "free", seats: 1, existing: ACTIVE });

    const result = await h.service.invite(ACTOR, { email: INPUT.email, role: "analyst" });

    expect(result).toEqual({
      isCreated: false,
      member: {
        id: MEMBER_ID,
        name: "Mina Lee",
        email: "new@example.test",
        role: "admin",
        status: "active",
        lastActiveAt: "2026-03-01T12:00:00.000Z",
      },
    });
    expect(h.repository.countSeats).not.toHaveBeenCalled();
    expect(h.repository.insertInvited).not.toHaveBeenCalled();
    expect(h.repository.reissueInvite).not.toHaveBeenCalled();
  });

  it("resends an unexpired invite with no seat check, keeps its role and starts 7 days again", async () => {
    const h = harness({ plan: "free", seats: 1, invited: INVITED });

    const result = await h.service.invite(ACTOR, { email: INPUT.email, role: "admin" });

    expect(result).toEqual({
      isCreated: false,
      member: {
        id: INVITED.id,
        name: "new@example.test",
        email: "new@example.test",
        role: "analyst",
        status: "invited",
        inviteToken: TOKEN,
      },
    });
    expect(h.repository.countSeats).not.toHaveBeenCalled();
    expect(h.repository.findByEmail).not.toHaveBeenCalled();
    expect(h.repository.reissueInvite).toHaveBeenCalledWith(
      WORKSPACE_ID,
      INVITED.id,
      { tokenHash: TOKEN_HASH, expiresAt: new Date(NOW.getTime() + WEEK_MS), now: NOW },
      h.tx,
    );
    expect(repositoryArguments(h)).not.toContain(TOKEN);
  });

  it("checks a seat for an invite that expires exactly now, and refuses when none is free", async () => {
    const expired = { ...INVITED, inviteExpiresAt: NOW };
    const full = harness({ plan: "free", seats: 1, invited: expired });

    await expect(full.service.invite(ACTOR, INPUT)).rejects.toBeInstanceOf(PlanLimitReachedError);
    expect(full.repository.reissueInvite).not.toHaveBeenCalled();

    const room = harness({ plan: "team", seats: 4, invited: expired });
    const result = await room.service.invite(ACTOR, INPUT);
    expect(result.member.inviteToken).toBe(TOKEN);
    expect(room.repository.countSeats).toHaveBeenCalledWith(WORKSPACE_ID, NOW, room.tx);
    expect(room.repository.reissueInvite).toHaveBeenCalledTimes(1);
  });

  it("treats an unknown plan or workspace as an internal error, not a client error", async () => {
    for (const plan of [undefined, "enterprise"]) {
      const h = harness({ plan });
      const error = await errorOf(h.service.invite(ACTOR, INPUT));
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(AppError);
      expect(h.repository.insertInvited).not.toHaveBeenCalled();
    }
  });

  it("treats a reissue that changes no row as an internal error", async () => {
    const h = harness({ invited: INVITED, reissued: 0 });
    const error = await errorOf(h.service.invite(ACTOR, INPUT));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AppError);
  });

  it("does not turn a database error into a client error (no 23505 mapping)", async () => {
    const h = harness();
    const failure = Object.assign(new Error("duplicate"), { code: "23505" });
    h.repository.insertInvited.mockRejectedValue(failure);
    await expect(h.service.invite(ACTOR, INPUT)).rejects.toBe(failure);
  });
});

describe("MembersService.countSeats", () => {
  it("is the repository's seat count, for the given workspace, time and transaction", async () => {
    const h = harness({ seats: 3 });

    expect(await h.service.countSeats(WORKSPACE_ID, NOW)).toBe(3);
    expect(h.repository.countSeats).toHaveBeenLastCalledWith(WORKSPACE_ID, NOW, undefined);

    await h.service.countSeats(WORKSPACE_ID, NOW, h.tx);
    expect(h.repository.countSeats).toHaveBeenLastCalledWith(WORKSPACE_ID, NOW, h.tx);
  });

  it("is the one definition: the invite seat check calls it", async () => {
    const h = harness({ plan: "team", seats: 5 });
    const spy = vi.spyOn(h.service, "countSeats");

    await expect(h.service.invite(ACTOR, INPUT)).rejects.toBeInstanceOf(PlanLimitReachedError);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(WORKSPACE_ID, NOW, h.tx);
  });
});
