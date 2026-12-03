import { createHash } from "node:crypto";
import { AppError } from "../../common/errors/app-error.js";
import type { IdGenerator } from "../../common/ids/id-generator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Clock } from "../../common/time/clock.js";
import type { TokenGenerator } from "../../common/tokens/token-generator.js";
import type { Database } from "../../database/database.tokens.js";
import type { TransactionRunner } from "../../database/transaction-runner.js";
import { openTransaction } from "../../database/transaction.js";
import type { AuthService } from "../auth/auth.service.js";
import { PlanCatalog } from "../plans/plan-catalog.js";
import type { InviteByToken, MemberRepository } from "./members.repository.js";
import { MembersService } from "./members.service.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const MEMBER_ID = "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11";
const NOW = new Date("2026-03-01T12:00:00.000Z");
const TOKEN = "Tt0123456789_-abcdefghijklmnopqrstuvwxyzABC";
const TOKEN_HASH = createHash("sha256").update(TOKEN, "utf8").digest("hex");
const INVITE: InviteByToken = {
  memberId: MEMBER_ID,
  workspaceId: WORKSPACE_ID,
  email: "new@example.test",
  role: "reviewer",
  workspaceName: "Mina's workspace",
};

function harness(setup: { found?: InviteByToken; changed?: number } = {}) {
  const repository = {
    findInviteByTokenHash: vi.fn().mockResolvedValue(setup.found),
    activateInvited: vi.fn().mockResolvedValue(setup.changed ?? 1),
  };
  const tx = openTransaction({} as Database);
  const service = new MembersService(
    repository as unknown as MemberRepository,
    {} as unknown as TransactionRunner,
    { now: () => NOW } as unknown as Clock,
    {} as unknown as AuthService,
    {} as unknown as IdGenerator,
    {} as unknown as TokenGenerator,
    new PlanCatalog(),
  );
  return { service, repository, tx };
}

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("MembersService.assertInviteUsable", () => {
  it("passes when an unexpired invite matches, with an unlocked lookup by the hash", async () => {
    const { service, repository } = harness({ found: INVITE });

    await service.assertInviteUsable(TOKEN, NOW);

    expect(repository.findInviteByTokenHash).toHaveBeenCalledWith(TOKEN_HASH, NOW, {
      lock: false,
    });
  });

  it("gives 400 invalid_invite when nothing matches", async () => {
    const { service } = harness();

    const error = await errorOf(service.assertInviteUsable(TOKEN, NOW));

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({
      status: 400,
      code: "invalid_invite",
      message: "Invalid or expired invite",
    });
  });

  it("never gives the raw token to the repository", async () => {
    const { service, repository } = harness({ found: INVITE });
    await service.assertInviteUsable(TOKEN, NOW);
    expect(JSON.stringify(repository.findInviteByTokenHash.mock.calls)).not.toContain(TOKEN);
  });
});

describe("MembersService.activateInvite", () => {
  it("locks the invite by its hash, activates the member and returns the invite", async () => {
    const { service, repository, tx } = harness({ found: INVITE });

    const result = await service.activateInvite(TOKEN, NOW, tx);

    expect(result).toBe(INVITE);
    expect(repository.findInviteByTokenHash).toHaveBeenCalledWith(
      TOKEN_HASH,
      NOW,
      { lock: true },
      tx,
    );
    expect(repository.activateInvited).toHaveBeenCalledWith(WORKSPACE_ID, MEMBER_ID, NOW, tx);
  });

  it("gives the same 400 as the pre-check and writes nothing when the invite is gone", async () => {
    const { service, repository, tx } = harness();

    const error = await errorOf(service.activateInvite(TOKEN, NOW, tx));

    expect(error).toMatchObject({
      status: 400,
      code: "invalid_invite",
      message: "Invalid or expired invite",
    });
    expect(repository.activateInvited).not.toHaveBeenCalled();
  });

  it("is a plain error (500) when the activation changes no row under the lock", async () => {
    const { service, tx } = harness({ found: INVITE, changed: 0 });

    const error = await errorOf(service.activateInvite(TOKEN, NOW, tx));

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AppError);
  });

  it("never gives the raw token to the repository", async () => {
    const { service, repository, tx } = harness({ found: INVITE });
    await service.activateInvite(TOKEN, NOW, tx);
    const seen = [
      ...repository.findInviteByTokenHash.mock.calls,
      ...repository.activateInvited.mock.calls,
    ].map((call) => call.filter((argument) => argument !== tx));
    expect(JSON.stringify(seen)).not.toContain(TOKEN);
  });
});
