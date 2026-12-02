import { Logger } from "@nestjs/common";
import type { IdGenerator } from "../../common/ids/id-generator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import { Clock } from "../../common/time/clock.js";
import { Transaction } from "../../database/transaction.js";
import { hashSessionToken } from "./session-token.js";
import { SessionService } from "./session.service.js";
import type { SessionLookup, SessionRepository } from "./session.repository.js";

const NOW = new Date("2026-03-01T12:00:00.000Z");
const FIVE_MINUTES_MS = 5 * 60 * 1000;
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NEW_SESSION_ID = "5d0f2c1e-3a4b-4c6d-8e7f-9a0b1c2d3e4f";

class FixedClock extends Clock {
  override now(): Date {
    return new Date(NOW);
  }
}

function lookup(overrides: Partial<SessionLookup> = {}): SessionLookup {
  return {
    sessionId: "a1f1a1f1-0000-4000-8000-000000000001",
    workspaceId: WORKSPACE_ID,
    userId: "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11",
    email: "mina@example.test",
    name: "Mina",
    workspaceName: "Acme",
    role: "reviewer",
    lastUsedAt: NOW,
    lastActiveAt: NOW,
    ...overrides,
  };
}

function setup(found: SessionLookup | undefined) {
  const repository = {
    findByTokenHash: vi.fn().mockResolvedValue(found),
    touchSession: vi.fn().mockResolvedValue(1),
    touchMemberActivity: vi.fn().mockResolvedValue(1),
    deleteByTokenHash: vi.fn().mockResolvedValue(1),
    updateUserName: vi.fn().mockResolvedValue(1),
    createSession: vi.fn().mockResolvedValue(undefined),
  };
  const ids = { newId: vi.fn().mockReturnValue(NEW_SESSION_ID) };
  const service = new SessionService(
    repository as unknown as SessionRepository,
    new FixedClock(),
    ids as unknown as IdGenerator,
  );
  return { service, repository };
}

describe("SessionService.createSession", () => {
  const userId = "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11";

  it("stores the hash of a new 43 character token, 7 days from now, and returns the token once", async () => {
    const { service, repository } = setup(undefined);
    const created = await service.createSession(WORKSPACE_ID, userId);

    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.issuedAt).toEqual(NOW);
    expect(repository.createSession).toHaveBeenCalledWith(
      WORKSPACE_ID,
      userId,
      {
        id: NEW_SESSION_ID,
        tokenHash: hashSessionToken(created.token),
        createdAt: NOW,
        expiresAt: new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000),
      },
      undefined,
    );
    expect(JSON.stringify(repository.createSession.mock.calls)).not.toContain(created.token);
  });

  it("makes a different token every time", async () => {
    const { service } = setup(undefined);
    const first = await service.createSession(WORKSPACE_ID, userId);
    const second = await service.createSession(WORKSPACE_ID, userId);
    expect(first.token).not.toBe(second.token);
  });

  it("passes a transaction on to the repository and nothing else", async () => {
    const { service, repository } = setup(undefined);
    const tx = new Transaction();
    await service.createSession(WORKSPACE_ID, userId, tx);
    expect(repository.createSession.mock.calls[0]?.[3]).toBe(tx);
  });
});

class MovingClock extends Clock {
  #current = NOW.getTime();

  override now(): Date {
    return new Date(this.#current);
  }

  advance(milliseconds: number): void {
    this.#current += milliseconds;
  }
}

describe("SessionService.sweepExpiredIfDue", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setupSweep() {
    const repository = { deleteExpired: vi.fn().mockResolvedValue(0) };
    const clock = new MovingClock();
    const service = new SessionService(repository as unknown as SessionRepository, clock, {
      newId: vi.fn(),
    } as unknown as IdGenerator);
    return { service, repository, clock };
  }

  it("deletes with the clock time and a batch of 100", async () => {
    const { service, repository } = setupSweep();
    await service.sweepExpiredIfDue();
    expect(repository.deleteExpired).toHaveBeenCalledExactlyOnceWith(NOW, 100);
  });

  it("does nothing within 60 seconds and runs again at 60 seconds", async () => {
    const { service, repository, clock } = setupSweep();
    await service.sweepExpiredIfDue();
    clock.advance(59_999);
    await service.sweepExpiredIfDue();
    expect(repository.deleteExpired).toHaveBeenCalledTimes(1);
    clock.advance(1);
    await service.sweepExpiredIfDue();
    expect(repository.deleteExpired).toHaveBeenCalledTimes(2);
    clock.advance(59_999);
    await service.sweepExpiredIfDue();
    expect(repository.deleteExpired).toHaveBeenCalledTimes(2);
  });

  it("never rejects, logs only the code, and waits for the next minute after a failure", async () => {
    const secretText = "password authentication failed for user db_admin";
    const { service, repository, clock } = setupSweep();
    repository.deleteExpired.mockRejectedValue(
      Object.assign(new Error(secretText), { code: "28P01" }),
    );
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    await expect(service.sweepExpiredIfDue()).resolves.toBeUndefined();
    await expect(service.sweepExpiredIfDue()).resolves.toBeUndefined();
    expect(repository.deleteExpired).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("28P01");
    expect(logged).not.toContain(secretText);

    clock.advance(60_000);
    await expect(service.sweepExpiredIfDue()).resolves.toBeUndefined();
    expect(repository.deleteExpired).toHaveBeenCalledTimes(2);
  });

  it("never rejects when the repository throws at once instead of returning a promise", async () => {
    const { service, repository } = setupSweep();
    repository.deleteExpired.mockImplementation(() => {
      throw Object.assign(new Error("boom"), { code: "XX000" });
    });
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    await expect(service.sweepExpiredIfDue()).resolves.toBeUndefined();
  });
});

describe("SessionService.revokeIfPresent", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("deletes by the hash of the token", async () => {
    const { service, repository } = setup(undefined);
    await service.revokeIfPresent(TOKEN);
    expect(repository.deleteByTokenHash).toHaveBeenCalledWith(hashSessionToken(TOKEN));
  });

  it("never throws, and logs only the code", async () => {
    const secretText = "password authentication failed for user db_admin";
    const { service, repository } = setup(undefined);
    repository.deleteByTokenHash.mockRejectedValue(
      Object.assign(new Error(secretText), { code: "28P01" }),
    );
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    await expect(service.revokeIfPresent(TOKEN)).resolves.toBeUndefined();

    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("28P01");
    expect(logged).not.toContain(secretText);
    expect(logged).not.toContain(TOKEN);
  });
});

describe("SessionService.authenticate", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("looks the session up by the hash of the token with the clock time", async () => {
    const { service, repository } = setup(lookup());
    await service.authenticate(TOKEN);
    expect(repository.findByTokenHash).toHaveBeenCalledWith(hashSessionToken(TOKEN), NOW);
  });

  it("returns undefined and touches nothing when there is no session", async () => {
    const { service, repository } = setup(undefined);
    await expect(service.authenticate(TOKEN)).resolves.toBeUndefined();
    expect(repository.touchSession).not.toHaveBeenCalled();
    expect(repository.touchMemberActivity).not.toHaveBeenCalled();
  });

  it("returns only the user fields", async () => {
    const { service } = setup(lookup());
    const user = await service.authenticate(TOKEN);
    expect(user).toEqual({
      userId: "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11",
      workspaceId: WORKSPACE_ID,
      email: "mina@example.test",
      name: "Mina",
      role: "reviewer",
      workspaceName: "Acme",
    });
    expect(Object.isFrozen(user)).toBe(true);
  });

  it("touches nothing when both times are less than 5 minutes old", async () => {
    const recent = new Date(NOW.getTime() - FIVE_MINUTES_MS + 1);
    const { service, repository } = setup(lookup({ lastUsedAt: recent, lastActiveAt: recent }));
    await service.authenticate(TOKEN);
    expect(repository.touchSession).not.toHaveBeenCalled();
    expect(repository.touchMemberActivity).not.toHaveBeenCalled();
  });

  it("touches both at exactly 5 minutes, with a new expiry of 7 days", async () => {
    const stale = new Date(NOW.getTime() - FIVE_MINUTES_MS);
    const found = lookup({ lastUsedAt: stale, lastActiveAt: stale });
    const { service, repository } = setup(found);
    await service.authenticate(TOKEN);
    expect(repository.touchSession).toHaveBeenCalledWith(
      WORKSPACE_ID,
      found.sessionId,
      NOW,
      stale,
      new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000),
    );
    expect(repository.touchMemberActivity).toHaveBeenCalledWith(
      WORKSPACE_ID,
      found.userId,
      NOW,
      stale,
    );
  });

  it("touches the member when lastActiveAt is null", async () => {
    const { service, repository } = setup(lookup({ lastActiveAt: null }));
    await service.authenticate(TOKEN);
    expect(repository.touchMemberActivity).toHaveBeenCalledTimes(1);
    expect(repository.touchSession).not.toHaveBeenCalled();
  });

  it("still returns the user, and still runs the other touch, when one touch fails", async () => {
    const secretText = "connect to db.internal.example failed";
    const { service, repository } = setup(lookup({ lastUsedAt: new Date(0), lastActiveAt: null }));
    repository.touchSession.mockRejectedValue(
      Object.assign(new Error(secretText), { code: "ECONNRESET" }),
    );
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    await expect(service.authenticate(TOKEN)).resolves.toMatchObject({ name: "Mina" });
    expect(repository.touchMemberActivity).toHaveBeenCalledTimes(1);

    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("ECONNRESET");
    expect(logged).not.toContain(secretText);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain(hashSessionToken(TOKEN));
  });

  it("logs the code of an error that wraps the driver error", async () => {
    const { service, repository } = setup(lookup({ lastActiveAt: null }));
    repository.touchMemberActivity.mockRejectedValue(
      Object.assign(new Error("Failed query: update members ..."), {
        cause: Object.assign(new Error("terminating connection"), { code: "57P01" }),
      }),
    );
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    await service.authenticate(TOKEN);
    expect(JSON.stringify(warn.mock.calls)).toContain("57P01");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("update members");
  });
});

describe("SessionService.updateUserName", () => {
  const user = {
    userId: "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11",
    workspaceId: WORKSPACE_ID,
    email: "mina@example.test",
    name: "Mina",
    role: "analyst",
    workspaceName: "Acme",
  } as const;

  it("renames the user of the session with the clock time", async () => {
    const { service, repository } = setup(undefined);
    await service.updateUserName(user, "Ann");
    expect(repository.updateUserName).toHaveBeenCalledWith(WORKSPACE_ID, user.userId, "Ann", NOW);
  });

  it("answers 401 when no row was changed (the user was removed meanwhile)", async () => {
    const { service, repository } = setup(undefined);
    repository.updateUserName.mockResolvedValue(0);
    await expect(service.updateUserName(user, "Ann")).rejects.toMatchObject({
      status: 401,
      code: "unauthenticated",
    });
  });
});

describe("SessionService.signOut", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("deletes by the hash of the token", async () => {
    const { service, repository } = setup(undefined);
    await service.signOut(TOKEN);
    expect(repository.deleteByTokenHash).toHaveBeenCalledWith(hashSessionToken(TOKEN));
  });

  it("does nothing without a token", async () => {
    const { service, repository } = setup(undefined);
    await service.signOut(undefined);
    expect(repository.deleteByTokenHash).not.toHaveBeenCalled();
  });

  it("turns a failure into a plain 503 and logs only the code", async () => {
    const secretText = "password authentication failed for user db_admin";
    const { service, repository } = setup(undefined);
    repository.deleteByTokenHash.mockRejectedValue(
      Object.assign(new Error(secretText), { code: "28P01" }),
    );
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    await expect(service.signOut(TOKEN)).rejects.toMatchObject({
      status: 503,
      code: "service_unavailable",
      message: "Service unavailable",
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("28P01");
    expect(logged).not.toContain(secretText);
    expect(logged).not.toContain(TOKEN);
  });
});
