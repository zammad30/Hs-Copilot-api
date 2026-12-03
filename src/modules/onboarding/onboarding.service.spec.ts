import { AppError } from "../../common/errors/app-error.js";
import type { IdGenerator } from "../../common/ids/id-generator.js";
import { Clock } from "../../common/time/clock.js";
import type { Database } from "../../database/database.tokens.js";
import type { TransactionRunner } from "../../database/transaction-runner.js";
import { openTransaction } from "../../database/transaction.js";
import type { AuthService } from "../auth/auth.service.js";
import type { SessionService } from "../auth/session.service.js";
import type { MembersService } from "../members/members.service.js";
import type { ReviewRulesService } from "../review-rules/review-rules.service.js";
import type { WorkspacesService } from "../workspaces/workspaces.service.js";
import { OnboardingService } from "./onboarding.service.js";

const NOW = new Date("2026-03-01T12:00:00.000Z");
const WORKSPACE_ID = "0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22";
const USER_ID = "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11";
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const OLD_TOKEN = "ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-ZyXwV";
const INPUT = { name: "Mina Lee", email: "mina@example.test", password: "correct horse" };
const TX = openTransaction({} as unknown as Database);
const PREPARED = { prepared: true };
const RESULT = {
  response: {
    session: {
      userId: USER_ID,
      email: "mina@example.test",
      workspaceId: WORKSPACE_ID,
      name: "Mina Lee",
      workspaceName: "Mina Lee's workspace",
      role: "admin" as const,
    },
  },
  token: TOKEN,
  issuedAt: NOW,
};

class CountingClock extends Clock {
  calls = 0;
  override now(): Date {
    this.calls += 1;
    return new Date(NOW);
  }
}

function uniqueViolation(constraint: string): Error {
  const driverError = Object.assign(new Error("duplicate key"), { code: "23505", constraint });
  return new Error("Failed query", { cause: driverError });
}

function setup() {
  const events: string[] = [];
  const auth = {
    prepareCredentials: vi.fn().mockImplementation(() => {
      events.push("hash");
      return Promise.resolve(PREPARED);
    }),
    createAccount: vi.fn().mockImplementation(() => {
      events.push("account");
      return Promise.resolve(RESULT);
    }),
  };
  const sessions = { revokeIfPresent: vi.fn().mockResolvedValue(undefined) };
  const workspaces = {
    createFree: vi.fn().mockImplementation(() => {
      events.push("workspace");
      return Promise.resolve();
    }),
  };
  const members = {
    createFirstAdmin: vi.fn().mockImplementation(() => {
      events.push("member");
      return Promise.resolve();
    }),
  };
  const reviewRules = {
    createDefaults: vi.fn().mockImplementation(() => {
      events.push("rules");
      return Promise.resolve();
    }),
  };
  const runner = {
    run: vi.fn().mockImplementation(async (work: (tx: typeof TX) => Promise<unknown>) => {
      events.push("begin");
      try {
        const result = await work(TX);
        events.push("commit");
        return result;
      } catch (error) {
        events.push("rollback");
        throw error;
      }
    }),
  };
  const newId = vi.fn().mockReturnValueOnce(WORKSPACE_ID).mockReturnValueOnce(USER_ID);
  const clock = new CountingClock();
  const service = new OnboardingService(
    auth as unknown as AuthService,
    sessions as unknown as SessionService,
    workspaces as unknown as WorkspacesService,
    members as unknown as MembersService,
    reviewRules as unknown as ReviewRulesService,
    runner as unknown as TransactionRunner,
    { newId } as unknown as IdGenerator,
    clock,
  );
  return { service, events, auth, sessions, workspaces, members, reviewRules, runner, clock };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
}

describe("OnboardingService.signUp", () => {
  it("hashes first, then writes in the order of the foreign keys inside one run", async () => {
    const { service, events } = setup();
    await service.signUp(INPUT, undefined);
    expect(events).toEqual(["hash", "begin", "workspace", "member", "rules", "account", "commit"]);
  });

  it("returns the result of createAccount", async () => {
    const { service } = setup();
    expect(await service.signUp(INPUT, undefined)).toBe(RESULT);
  });

  it("uses one time for every row, read once after the hash", async () => {
    const { service, clock, workspaces, members, reviewRules, auth } = setup();
    await service.signUp(INPUT, undefined);
    expect(clock.calls).toBe(1);
    expect(workspaces.createFree).toHaveBeenCalledWith(
      WORKSPACE_ID,
      "Mina Lee's workspace",
      NOW,
      TX,
    );
    expect(members.createFirstAdmin).toHaveBeenCalledWith(
      WORKSPACE_ID,
      { memberId: USER_ID, email: "mina@example.test" },
      NOW,
      TX,
    );
    expect(reviewRules.createDefaults).toHaveBeenCalledWith(WORKSPACE_ID, NOW, TX);
    expect(auth.createAccount).toHaveBeenCalledWith(
      {
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        email: "mina@example.test",
        name: "Mina Lee",
        workspaceName: "Mina Lee's workspace",
        role: "admin",
        password: PREPARED,
        now: NOW,
      },
      TX,
    );
  });

  it("hashes the password exactly as sent", async () => {
    const { service, auth } = setup();
    await service.signUp({ ...INPUT, password: "  spaced  " }, undefined);
    expect(auth.prepareCredentials).toHaveBeenCalledWith("  spaced  ");
  });

  it("maps a unique violation on users_email_key to 409 email_taken, after the rollback", async () => {
    const { service, auth, events } = setup();
    auth.createAccount.mockRejectedValue(uniqueViolation("users_email_key"));

    const error = await failure(service.signUp(INPUT, OLD_TOKEN));

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 409, code: "email_taken" });
    expect(events.at(-1)).toBe("rollback");
  });

  it("rethrows a unique violation of another constraint", async () => {
    const { service, auth } = setup();
    const original = uniqueViolation("members_email_key");
    auth.createAccount.mockRejectedValue(original);
    expect(await failure(service.signUp(INPUT, undefined))).toBe(original);
  });

  it("rethrows any other database error as it is", async () => {
    const { service, workspaces } = setup();
    const original = Object.assign(new Error("down"), {
      code: "57P01",
      constraint: "users_email_key",
    });
    workspaces.createFree.mockRejectedValue(original);
    expect(await failure(service.signUp(INPUT, undefined))).toBe(original);
  });

  it("revokes the incoming session only after the commit", async () => {
    const { service, sessions, events } = setup();
    sessions.revokeIfPresent.mockImplementation(() => {
      events.push("revoke");
      return Promise.resolve();
    });
    await service.signUp(INPUT, OLD_TOKEN);
    expect(sessions.revokeIfPresent).toHaveBeenCalledWith(OLD_TOKEN);
    expect(events.indexOf("revoke")).toBeGreaterThan(events.indexOf("commit"));
  });

  it("revokes nothing without a cookie", async () => {
    const { service, sessions } = setup();
    await service.signUp(INPUT, undefined);
    expect(sessions.revokeIfPresent).not.toHaveBeenCalled();
  });

  it("revokes nothing when the sign-up fails", async () => {
    const { service, sessions, reviewRules } = setup();
    reviewRules.createDefaults.mockRejectedValue(new Error("boom"));
    await failure(service.signUp(INPUT, OLD_TOKEN));
    expect(sessions.revokeIfPresent).not.toHaveBeenCalled();
  });

  it("does not open a transaction when hashing fails", async () => {
    const { service, auth, runner } = setup();
    auth.prepareCredentials.mockRejectedValue(new Error("hash failed"));
    await failure(service.signUp(INPUT, undefined));
    expect(runner.run).not.toHaveBeenCalled();
  });
});

const INVITE_ID = "2e9d1c4b-6a53-4b87-8d21-4f6a9c0e1b55";
const ACCEPT_INPUT = { token: TOKEN, name: "Sam Poe", password: "correct horse" };
const INVITE = {
  memberId: INVITE_ID,
  workspaceId: WORKSPACE_ID,
  email: "invited@example.test",
  role: "reviewer" as const,
  workspaceName: "Mina Lee's workspace",
};

function acceptSetup() {
  const base = setup();
  const members = {
    assertInviteUsable: vi.fn().mockImplementation(() => {
      base.events.push("precheck");
      return Promise.resolve();
    }),
    activateInvite: vi.fn().mockImplementation(() => {
      base.events.push("activate");
      return Promise.resolve(INVITE);
    }),
  };
  const service = new OnboardingService(
    base.auth as unknown as AuthService,
    base.sessions as unknown as SessionService,
    {} as unknown as WorkspacesService,
    members as unknown as MembersService,
    {} as unknown as ReviewRulesService,
    base.runner as unknown as TransactionRunner,
    { newId: vi.fn() } as unknown as IdGenerator,
    base.clock,
  );
  return { ...base, service, members };
}

describe("OnboardingService.acceptInvite", () => {
  it("checks the token, hashes, then activates and creates the account inside one run", async () => {
    const { service, events } = acceptSetup();
    await service.acceptInvite(ACCEPT_INPUT, undefined);
    expect(events).toEqual(["precheck", "hash", "begin", "activate", "account", "commit"]);
  });

  it("never hashes a password for a token the pre-check refuses", async () => {
    const { service, members, auth, runner } = acceptSetup();
    members.assertInviteUsable.mockRejectedValue(new AppError(400, "invalid_invite", "x"));

    const error = await failure(service.acceptInvite(ACCEPT_INPUT, OLD_TOKEN));

    expect(error).toMatchObject({ status: 400, code: "invalid_invite" });
    expect(auth.prepareCredentials).not.toHaveBeenCalled();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it("takes the email, the role and the workspace name from the invite and the name from the request", async () => {
    const { service, auth, members } = acceptSetup();
    const result = await service.acceptInvite(ACCEPT_INPUT, undefined);

    expect(result).toBe(RESULT);
    expect(members.activateInvite).toHaveBeenCalledWith(TOKEN, NOW, TX);
    expect(auth.createAccount).toHaveBeenCalledWith(
      {
        workspaceId: WORKSPACE_ID,
        userId: INVITE_ID,
        email: "invited@example.test",
        name: "Sam Poe",
        workspaceName: "Mina Lee's workspace",
        role: "reviewer",
        password: PREPARED,
        now: NOW,
      },
      TX,
    );
  });

  it("reads the clock for the pre-check and again after the hash", async () => {
    const { service, clock } = acceptSetup();
    await service.acceptInvite(ACCEPT_INPUT, undefined);
    expect(clock.calls).toBe(2);
  });

  it("hashes the password exactly as sent", async () => {
    const { service, auth } = acceptSetup();
    await service.acceptInvite({ ...ACCEPT_INPUT, password: "  spaced  " }, undefined);
    expect(auth.prepareCredentials).toHaveBeenCalledWith("  spaced  ");
  });

  it("gives 400 when the locked check finds the invite gone, and revokes nothing", async () => {
    const { service, members, sessions } = acceptSetup();
    members.activateInvite.mockRejectedValue(new AppError(400, "invalid_invite", "x"));

    const error = await failure(service.acceptInvite(ACCEPT_INPUT, OLD_TOKEN));

    expect(error).toMatchObject({ status: 400, code: "invalid_invite" });
    expect(sessions.revokeIfPresent).not.toHaveBeenCalled();
  });

  it("maps a unique violation on users_email_key to 409 email_taken, after the rollback", async () => {
    const { service, auth, events, sessions } = acceptSetup();
    auth.createAccount.mockRejectedValue(uniqueViolation("users_email_key"));

    const error = await failure(service.acceptInvite(ACCEPT_INPUT, OLD_TOKEN));

    expect(error).toMatchObject({ status: 409, code: "email_taken" });
    expect(events.at(-1)).toBe("rollback");
    expect(sessions.revokeIfPresent).not.toHaveBeenCalled();
  });

  it("rethrows a unique violation of another constraint", async () => {
    const { service, auth } = acceptSetup();
    const original = uniqueViolation("users_pkey");
    auth.createAccount.mockRejectedValue(original);
    expect(await failure(service.acceptInvite(ACCEPT_INPUT, undefined))).toBe(original);
  });

  it("revokes the incoming session only after the commit", async () => {
    const { service, sessions, events } = acceptSetup();
    sessions.revokeIfPresent.mockImplementation(() => {
      events.push("revoke");
      return Promise.resolve();
    });
    await service.acceptInvite(ACCEPT_INPUT, OLD_TOKEN);
    expect(sessions.revokeIfPresent).toHaveBeenCalledWith(OLD_TOKEN);
    expect(events.indexOf("revoke")).toBeGreaterThan(events.indexOf("commit"));
  });

  it("revokes nothing without a cookie", async () => {
    const { service, sessions } = acceptSetup();
    await service.acceptInvite(ACCEPT_INPUT, undefined);
    expect(sessions.revokeIfPresent).not.toHaveBeenCalled();
  });
});
