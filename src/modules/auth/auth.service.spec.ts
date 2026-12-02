import { Logger } from "@nestjs/common";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import { Clock } from "../../common/time/clock.js";
import { AuthService } from "./auth.service.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import type { PasswordHasher } from "./password-hasher.service.js";
import type { SessionRepository, SignInCandidateWithPasswordHash } from "./session.repository.js";
import type { SessionService } from "./session.service.js";

const NOW = new Date("2026-03-01T12:00:00.000Z");
const STORED_HASH = "$scrypt$ln=10,r=8,p=1$c2FsdA$a2V5";
const NEW_HASH = "$scrypt$ln=11,r=8,p=1$bmV3c2FsdA$bmV3a2V5";
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const OLD_TOKEN = "ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-ZyXwV";
const INPUT = { email: "mina@example.test", password: "correct horse" };

class FixedClock extends Clock {
  override now(): Date {
    return new Date(NOW);
  }
}

const CANDIDATE: SignInCandidateWithPasswordHash = {
  userId: "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11",
  workspaceId: parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22"),
  email: "mina@example.test",
  name: "Mina",
  workspaceName: "Acme",
  role: "reviewer",
  passwordHash: STORED_HASH,
};

// null means "no user has this email".
function setup(candidate: SignInCandidateWithPasswordHash | null = CANDIDATE) {
  const repository = {
    findSignInCandidateByEmail: vi.fn().mockResolvedValue(candidate ?? undefined),
    updatePasswordHash: vi.fn().mockResolvedValue(1),
  };
  const hasher = {
    verify: vi.fn().mockResolvedValue({ isValid: true, needsRehash: false }),
    verifyAgainstDummy: vi.fn().mockResolvedValue(undefined),
    hash: vi.fn().mockResolvedValue(NEW_HASH),
  };
  const sessions = {
    createSession: vi.fn().mockResolvedValue({ token: TOKEN, issuedAt: NOW }),
    revokeIfPresent: vi.fn().mockResolvedValue(undefined),
  };
  const service = new AuthService(
    repository as unknown as SessionRepository,
    hasher as unknown as PasswordHasher,
    sessions as unknown as SessionService,
    new FixedClock(),
  );
  return { service, repository, hasher, sessions };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
}

describe("AuthService.signIn", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns the Session of the candidate, a token and the time of the session", async () => {
    const { service, sessions } = setup();
    const result = await service.signIn(INPUT, undefined);
    expect(result).toEqual({
      response: {
        session: {
          userId: CANDIDATE.userId,
          email: "mina@example.test",
          workspaceId: CANDIDATE.workspaceId,
          name: "Mina",
          workspaceName: "Acme",
          role: "reviewer",
        },
      },
      token: TOKEN,
      issuedAt: NOW,
    });
    expect(sessions.createSession).toHaveBeenCalledWith(CANDIDATE.workspaceId, CANDIDATE.userId);
  });

  it("never puts the password hash or the password in the result", async () => {
    const { service } = setup();
    const result = await service.signIn(INPUT, undefined);
    const text = JSON.stringify(result.response);
    expect(text).not.toContain(STORED_HASH);
    expect(text).not.toContain(INPUT.password);
    expect(text).not.toContain(TOKEN);
  });

  it("verifies against the stored hash for a known email, and not against the dummy", async () => {
    const { service, hasher } = setup();
    await service.signIn(INPUT, undefined);
    expect(hasher.verify).toHaveBeenCalledWith(INPUT.password, STORED_HASH);
    expect(hasher.verifyAgainstDummy).not.toHaveBeenCalled();
  });

  it("verifies against the dummy for an unknown email, and not against a hash", async () => {
    const { service, hasher } = setup(null);
    await failure(service.signIn(INPUT, undefined));
    expect(hasher.verifyAgainstDummy).toHaveBeenCalledWith(INPUT.password);
    expect(hasher.verify).not.toHaveBeenCalled();
  });

  it("throws the same 401 for a wrong password and for an unknown email, and creates no session", async () => {
    const wrong = setup();
    wrong.hasher.verify.mockResolvedValue({ isValid: false, needsRehash: false });
    const unknown = setup(null);

    const first = await failure(wrong.service.signIn(INPUT, OLD_TOKEN));
    const second = await failure(unknown.service.signIn(INPUT, OLD_TOKEN));

    for (const error of [first, second]) {
      expect(error).toMatchObject({
        status: 401,
        code: "invalid_credentials",
        message: "Invalid email or password",
      });
    }
    expect(first).toEqual(second);
    for (const setupResult of [wrong, unknown]) {
      expect(setupResult.sessions.createSession).not.toHaveBeenCalled();
      expect(setupResult.sessions.revokeIfPresent).not.toHaveBeenCalled();
      expect(setupResult.hasher.hash).not.toHaveBeenCalled();
    }
  });

  it("does not rehash when the hash is current", async () => {
    const { service, hasher, repository } = setup();
    await service.signIn(INPUT, undefined);
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(repository.updatePasswordHash).not.toHaveBeenCalled();
  });

  it("rehashes with a compare and set on the verified hash when the cost changed", async () => {
    const { service, hasher, repository } = setup();
    hasher.verify.mockResolvedValue({ isValid: true, needsRehash: true });
    await service.signIn(INPUT, undefined);
    expect(hasher.hash).toHaveBeenCalledWith(INPUT.password);
    expect(repository.updatePasswordHash).toHaveBeenCalledWith(
      CANDIDATE.workspaceId,
      CANDIDATE.userId,
      STORED_HASH,
      NEW_HASH,
      NOW,
    );
  });

  it("still succeeds when the rehash fails, and logs only the code", async () => {
    const { service, hasher, repository } = setup();
    hasher.verify.mockResolvedValue({ isValid: true, needsRehash: true });
    const secretText = "connect to db.internal.example failed";
    repository.updatePasswordHash.mockRejectedValue(
      Object.assign(new Error(secretText), { code: "57P01" }),
    );
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    await expect(service.signIn(INPUT, undefined)).resolves.toMatchObject({ token: TOKEN });

    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("57P01");
    expect(logged).not.toContain(secretText);
    expect(logged).not.toContain(INPUT.password);
    expect(logged).not.toContain(STORED_HASH);
  });

  it("still succeeds when making the new hash fails", async () => {
    const { service, hasher, repository } = setup();
    hasher.verify.mockResolvedValue({ isValid: true, needsRehash: true });
    hasher.hash.mockRejectedValue(new Error("Password hashing failed"));
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    await expect(service.signIn(INPUT, undefined)).resolves.toMatchObject({ token: TOKEN });
    expect(repository.updatePasswordHash).not.toHaveBeenCalled();
  });

  it("revokes the session of an incoming cookie only after the new session exists", async () => {
    const { service, sessions } = setup();
    const order: string[] = [];
    sessions.createSession.mockImplementation(() => {
      order.push("create");
      return Promise.resolve({ token: TOKEN, issuedAt: NOW });
    });
    sessions.revokeIfPresent.mockImplementation(() => {
      order.push("revoke");
      return Promise.resolve();
    });
    await service.signIn(INPUT, OLD_TOKEN);
    expect(order).toEqual(["create", "revoke"]);
    expect(sessions.revokeIfPresent).toHaveBeenCalledWith(OLD_TOKEN);
  });

  it("revokes nothing without an incoming cookie", async () => {
    const { service, sessions } = setup();
    await service.signIn(INPUT, undefined);
    expect(sessions.revokeIfPresent).not.toHaveBeenCalled();
  });
});

describe("AuthService.requestPasswordReset", () => {
  it("always answers {ok:true} and uses no dependency", () => {
    const { service, repository, hasher, sessions } = setup();
    expect(service.requestPasswordReset()).toEqual({ ok: true });
    expect(service.requestPasswordReset.length).toBe(0);
    for (const mock of [
      ...Object.values(repository),
      ...Object.values(hasher),
      ...Object.values(sessions),
    ]) {
      expect(mock).not.toHaveBeenCalled();
    }
  });
});

describe("AuthService.prepareCredentials and createAccount", () => {
  const TX = openTransaction({} as unknown as Database);

  function accountSetup() {
    const { service, repository, hasher, sessions } = setup();
    Object.assign(repository, { insertUser: vi.fn().mockResolvedValue(undefined) });
    return {
      service,
      repository: repository as typeof repository & { insertUser: ReturnType<typeof vi.fn> },
      hasher,
      sessions,
    };
  }

  function account(password: Awaited<ReturnType<AuthService["prepareCredentials"]>>) {
    return {
      workspaceId: CANDIDATE.workspaceId,
      userId: CANDIDATE.userId,
      email: "mina@example.test",
      name: "Mina",
      workspaceName: "Mina's workspace",
      role: "admin" as const,
      password,
      now: NOW,
    };
  }

  it("hashes once in prepareCredentials and returns a handle that shows no hash", async () => {
    const { service, hasher } = accountSetup();
    const prepared = await service.prepareCredentials("correct horse");
    expect(hasher.hash).toHaveBeenCalledTimes(1);
    expect(hasher.hash).toHaveBeenCalledWith("correct horse");
    expect(JSON.stringify(prepared)).not.toContain(NEW_HASH);
    expect(String(prepared)).not.toContain(NEW_HASH);
  });

  it("inserts the user with the prepared hash and the session in the same transaction", async () => {
    const { service, repository, hasher, sessions } = accountSetup();
    const prepared = await service.prepareCredentials("correct horse");
    hasher.hash.mockClear();

    const result = await service.createAccount(account(prepared), TX);

    expect(hasher.hash).not.toHaveBeenCalled();
    expect(repository.insertUser).toHaveBeenCalledWith(
      CANDIDATE.workspaceId,
      {
        id: CANDIDATE.userId,
        email: "mina@example.test",
        name: "Mina",
        passwordHash: NEW_HASH,
        createdAt: NOW,
      },
      TX,
    );
    expect(sessions.createSession).toHaveBeenCalledWith(
      CANDIDATE.workspaceId,
      CANDIDATE.userId,
      TX,
    );
    expect(result).toEqual({
      response: {
        session: {
          userId: CANDIDATE.userId,
          email: "mina@example.test",
          workspaceId: CANDIDATE.workspaceId,
          name: "Mina",
          workspaceName: "Mina's workspace",
          role: "admin",
        },
      },
      token: TOKEN,
      issuedAt: NOW,
    });
    expect(JSON.stringify(result)).not.toContain(NEW_HASH);
  });

  it("creates no session when the user insert fails", async () => {
    const { service, repository, sessions } = accountSetup();
    const prepared = await service.prepareCredentials("correct horse");
    repository.insertUser.mockRejectedValue(new Error("boom"));

    await expect(service.createAccount(account(prepared), TX)).rejects.toThrow("boom");
    expect(sessions.createSession).not.toHaveBeenCalled();
  });

  it("refuses a handle that prepareCredentials did not make", async () => {
    const { service } = accountSetup();
    const fake = JSON.parse('{"nominal":true}') as never;
    await expect(service.createAccount(account(fake), TX)).rejects.toThrow(TypeError);
  });
});

describe("AuthService.deleteUserAndSessions", () => {
  it("deletes the user of this workspace in the given transaction", async () => {
    const deleteUser = vi.fn().mockResolvedValue(1);
    const service = new AuthService(
      { deleteUser } as unknown as SessionRepository,
      {} as unknown as PasswordHasher,
      {} as unknown as SessionService,
      new FixedClock(),
    );
    const tx = openTransaction({} as Database);

    await service.deleteUserAndSessions(CANDIDATE.workspaceId, CANDIDATE.userId, tx);

    expect(deleteUser).toHaveBeenCalledTimes(1);
    expect(deleteUser).toHaveBeenCalledWith(CANDIDATE.workspaceId, CANDIDATE.userId, tx);
  });

  it("lets a repository failure through unchanged", async () => {
    const boom = new Error("boom");
    const service = new AuthService(
      { deleteUser: vi.fn().mockRejectedValue(boom) } as unknown as SessionRepository,
      {} as unknown as PasswordHasher,
      {} as unknown as SessionService,
      new FixedClock(),
    );

    await expect(
      service.deleteUserAndSessions(
        CANDIDATE.workspaceId,
        CANDIDATE.userId,
        openTransaction({} as Database),
      ),
    ).rejects.toBe(boom);
  });
});
