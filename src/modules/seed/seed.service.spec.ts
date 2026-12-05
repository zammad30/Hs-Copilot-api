import type { IdGenerator } from "../../common/ids/id-generator.js";
import type { Clock } from "../../common/time/clock.js";
import type { Database } from "../../database/database.tokens.js";
import type { TransactionRunner } from "../../database/transaction-runner.js";
import { openTransaction } from "../../database/transaction.js";
import type { PasswordHasher } from "../auth/password-hasher.service.js";
import type { AgentRunsService } from "../agent-runs/agent-runs.service.js";
import type { ClassificationEngine } from "../agent-runs/classification-engine.js";
import type { ReviewRulesService } from "../review-rules/review-rules.service.js";
import type { TariffService } from "../tariff/tariff.service.js";
import type { UsageService } from "../workspaces/usage.service.js";
import { DEMO_PEOPLE, DEMO_WORKSPACE_NAME } from "./seed.plan.js";
import { SAMPLE_COUNT } from "./seed.samples.js";
import type { SeedRepository } from "./seed.repository.js";
import { SeedService } from "./seed.service.js";
import type { FoundDemoData } from "./seed.state.js";

const NOW = new Date("2026-03-01T12:00:00.000Z");
const PASSWORD = "Demo-Passw0rd!";
const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const TX = openTransaction({} as unknown as Database);

const EMPTY: FoundDemoData = { members: [], users: [] };
const COMPLETE: FoundDemoData = {
  members: DEMO_PEOPLE.map((person) => ({
    email: person.email,
    status: person.status,
    workspaceId: WORKSPACE,
    workspaceName: DEMO_WORKSPACE_NAME,
  })),
  users: DEMO_PEOPLE.filter((person) => person.status === "active").map((person) => ({
    email: person.email,
    workspaceId: WORKSPACE,
  })),
};
const PARTIAL: FoundDemoData = { members: COMPLETE.members.slice(0, 2), users: [] };

const RESULT = {
  suggestedCode: "8518300000",
  confidence: 88.5,
  candidates: [],
  evidence: [],
  model: { version: "stub-1", isSample: true },
  steps: [],
};

// existingSamples: how many classifications the demo workspace already has.
function setup(states: FoundDemoData[] = [EMPTY, EMPTY], existingSamples = 0) {
  const events: string[] = [];
  const queue = [...states];
  const repository = {
    findDemoData: vi.fn().mockImplementation((_emails: unknown, tx: unknown) => {
      events.push(tx === undefined ? "state" : "state-in-tx");
      return Promise.resolve(queue.shift() ?? EMPTY);
    }),
    insertWorkspace: vi.fn().mockImplementation(() => {
      events.push("workspace");
      return Promise.resolve();
    }),
    insertMember: vi.fn().mockImplementation(() => {
      events.push("member");
      return Promise.resolve();
    }),
    insertUser: vi.fn().mockImplementation(() => {
      events.push("user");
      return Promise.resolve();
    }),
    countClassifications: vi.fn().mockResolvedValue(existingSamples),
    insertClassification: vi.fn().mockResolvedValue(undefined),
    insertAuditEntry: vi.fn().mockResolvedValue(undefined),
  };
  const engine = { classify: vi.fn().mockResolvedValue(RESULT) };
  const tariff = {
    buildPath: vi.fn().mockReturnValue([]),
    pathResolver: vi.fn().mockResolvedValue(() => []),
  };
  const agentRuns = { recordRun: vi.fn().mockResolvedValue(undefined) };
  const usage = { consumeClassifications: vi.fn().mockResolvedValue(undefined) };
  let hashes = 0;
  const hasher = {
    hash: vi.fn().mockImplementation(() => {
      hashes += 1;
      events.push("hash");
      return Promise.resolve(`$scrypt$hash${hashes}`);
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
  let counter = 0;
  const ids = {
    newId: () => {
      counter += 1;
      return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
    },
  };
  const clock = { now: vi.fn(() => new Date(NOW)) };
  const service = new SeedService(
    repository as unknown as SeedRepository,
    hasher as unknown as PasswordHasher,
    reviewRules as unknown as ReviewRulesService,
    runner as unknown as TransactionRunner,
    ids as unknown as IdGenerator,
    clock as unknown as Clock,
    engine as unknown as ClassificationEngine,
    tariff as unknown as TariffService,
    agentRuns as unknown as AgentRunsService,
    usage as unknown as UsageService,
  );
  return { service, events, repository, hasher, reviewRules, runner, engine, agentRuns, usage };
}

describe("SeedService.seed", () => {
  it("reads the state first, hashes 4 times before the transaction, then writes in the order of the foreign keys", async () => {
    const { service, events } = setup();

    expect(await service.seed(PASSWORD)).toBe("seeded");

    expect(events).toEqual([
      "state",
      "hash",
      "hash",
      "hash",
      "hash",
      "begin",
      "state-in-tx",
      "workspace",
      "member",
      "member",
      "member",
      "member",
      "member",
      "rules",
      "user",
      "user",
      "user",
      "user",
      "commit",
    ]);
  });

  it("hashes the password exactly as given, once per active person", async () => {
    const { service, hasher } = setup();
    await service.seed("  spaced  ");
    expect(hasher.hash).toHaveBeenCalledTimes(4);
    for (const call of hasher.hash.mock.calls) {
      expect(call).toEqual(["  spaced  "]);
    }
  });

  it("gives every user its own hash and the workspace id to every write", async () => {
    const { service, repository, reviewRules } = setup();
    await service.seed(PASSWORD);

    const workspace = repository.insertWorkspace.mock.calls[0]?.[0] as { id: string };
    expect(repository.insertMember.mock.calls.map((call) => call[0])).toEqual(
      Array.from({ length: 5 }, () => workspace.id),
    );
    expect(repository.insertUser.mock.calls.map((call) => call[0])).toEqual(
      Array.from({ length: 4 }, () => workspace.id),
    );
    const userHashes = repository.insertUser.mock.calls.map(
      (call) => (call[1] as { passwordHash: string }).passwordHash,
    );
    expect(new Set(userHashes).size).toBe(4);
    expect(reviewRules.createDefaults).toHaveBeenCalledWith(workspace.id, NOW, TX);
  });

  it("passes the transaction to every write and uses one time for every row", async () => {
    const { service, repository } = setup();
    await service.seed(PASSWORD);
    expect(repository.insertWorkspace.mock.calls[0]?.[1]).toBe(TX);
    for (const call of repository.insertMember.mock.calls) {
      expect(call[2]).toBe(TX);
      expect((call[1] as { createdAt: Date }).createdAt).toEqual(NOW);
    }
    for (const call of repository.insertUser.mock.calls) {
      expect(call[2]).toBe(TX);
    }
  });

  it("stores only a hash of the invite token on the invited member, never a token", async () => {
    const { service, repository } = setup();
    await service.seed(PASSWORD);
    const invited = repository.insertMember.mock.calls
      .map((call) => call[1] as { status: string; inviteTokenHash: string | null })
      .filter((member) => member.status === "invited");
    expect(invited).toHaveLength(1);
    expect(invited[0]?.inviteTokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("writes the samples in the same transaction as the demo, usage last, with the workspace id", async () => {
    const { service, repository, agentRuns, usage, engine } = setup();
    await service.seed(PASSWORD);

    const workspace = repository.insertWorkspace.mock.calls[0]?.[0] as { id: string };
    expect(engine.classify).toHaveBeenCalledTimes(SAMPLE_COUNT);
    expect(repository.insertClassification).toHaveBeenCalledTimes(SAMPLE_COUNT);
    for (const call of repository.insertClassification.mock.calls) {
      expect(call[0]).toBe(workspace.id);
      expect(call[2]).toBe(TX);
    }
    expect(repository.insertAuditEntry.mock.calls.length).toBeGreaterThanOrEqual(SAMPLE_COUNT * 2);
    for (const call of repository.insertAuditEntry.mock.calls) {
      expect(call[0]).toBe(workspace.id);
      expect(call[2]).toBe(TX);
    }
    expect(agentRuns.recordRun).toHaveBeenCalledTimes(SAMPLE_COUNT);
    expect(usage.consumeClassifications).toHaveBeenCalledTimes(1);
    expect(usage.consumeClassifications).toHaveBeenCalledWith(workspace.id, SAMPLE_COUNT, NOW, TX);
  });

  it("hashes nothing and opens no transaction for a complete demo that already has samples", async () => {
    const { service, hasher, runner, repository } = setup([COMPLETE], 3);
    expect(await service.seed(PASSWORD)).toBe("already_seeded");
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(runner.run).not.toHaveBeenCalled();
    expect(repository.insertClassification).not.toHaveBeenCalled();
    expect(repository.countClassifications).toHaveBeenCalledWith(WORKSPACE);
  });

  it("tops up a complete demo without samples: no hash, no member write, samples and usage in one transaction", async () => {
    const { service, hasher, runner, repository, usage } = setup([COMPLETE], 0);
    expect(await service.seed(PASSWORD)).toBe("topped_up");
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(runner.run).toHaveBeenCalledTimes(1);
    expect(repository.insertWorkspace).not.toHaveBeenCalled();
    expect(repository.insertMember).not.toHaveBeenCalled();
    expect(repository.insertUser).not.toHaveBeenCalled();
    expect(repository.insertClassification).toHaveBeenCalledTimes(SAMPLE_COUNT);
    expect(usage.consumeClassifications).toHaveBeenCalledWith(WORKSPACE, SAMPLE_COUNT, NOW, TX);
  });

  it("counts again inside the transaction and writes nothing if the samples appeared meanwhile", async () => {
    const { service, repository, usage } = setup([COMPLETE], 0);
    repository.countClassifications.mockResolvedValueOnce(0).mockResolvedValueOnce(2);
    expect(await service.seed(PASSWORD)).toBe("already_seeded");
    expect(repository.insertClassification).not.toHaveBeenCalled();
    expect(usage.consumeClassifications).not.toHaveBeenCalled();
  });

  it("rolls the whole top up back when a sample write fails", async () => {
    const { service, repository, events } = setup([COMPLETE], 0);
    repository.insertClassification.mockRejectedValue(new Error("boom"));
    await expect(service.seed(PASSWORD)).rejects.toThrow("boom");
    expect(events.at(-1)).toBe("rollback");
  });

  it("hashes nothing, opens no transaction and writes nothing for a partial demo", async () => {
    const { service, hasher, runner, repository } = setup([PARTIAL]);
    expect(await service.seed(PASSWORD)).toBe("partial");
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(runner.run).not.toHaveBeenCalled();
    expect(repository.insertWorkspace).not.toHaveBeenCalled();
  });

  it("checks the state again inside the transaction and writes nothing if it changed to complete", async () => {
    const { service, repository, reviewRules } = setup([EMPTY, COMPLETE]);
    expect(await service.seed(PASSWORD)).toBe("already_seeded");
    expect(repository.insertWorkspace).not.toHaveBeenCalled();
    expect(repository.insertClassification).not.toHaveBeenCalled();
    expect(reviewRules.createDefaults).not.toHaveBeenCalled();
  });

  it("checks the state again inside the transaction and writes nothing if it changed to partial", async () => {
    const { service, repository } = setup([EMPTY, PARTIAL]);
    expect(await service.seed(PASSWORD)).toBe("partial");
    expect(repository.insertWorkspace).not.toHaveBeenCalled();
    expect(repository.insertUser).not.toHaveBeenCalled();
  });

  it("rolls back and rethrows when a write fails", async () => {
    const { service, repository, events } = setup();
    const failure = new Error("boom");
    repository.insertMember.mockRejectedValue(failure);
    await expect(service.seed(PASSWORD)).rejects.toBe(failure);
    expect(events.at(-1)).toBe("rollback");
  });
});

describe("SeedService.execute", () => {
  const DESCRIPTION = "localhost:5433/hs_copilot_dev (NODE_ENV=development)";

  it("reports a seeded demo with exit code 0", async () => {
    const { service } = setup();
    const report = await service.execute(PASSWORD, DESCRIPTION);
    expect(report.exitCode).toBe(0);
    expect(report.text).toContain(`Seeded the demo workspace "Demo workspace"`);
    expect(report.text).toContain(DESCRIPTION);
  });

  it("reports a topped up demo with exit code 0 and says the members were not changed", async () => {
    const { service } = setup([COMPLETE], 0);
    const report = await service.execute(PASSWORD, DESCRIPTION);
    expect(report.exitCode).toBe(0);
    expect(report.text).toContain("Its members were not changed");
    expect(report.text).toContain(DESCRIPTION);
  });

  it("reports an existing demo with exit code 0 and says nothing changed", async () => {
    const { service } = setup([COMPLETE], 5);
    const report = await service.execute(PASSWORD, DESCRIPTION);
    expect(report.exitCode).toBe(0);
    expect(report.text).toContain("Nothing was changed");
  });

  it("reports a partial demo with exit code 1", async () => {
    const { service } = setup([PARTIAL]);
    const report = await service.execute(PASSWORD, DESCRIPTION);
    expect(report.exitCode).toBe(1);
    expect(report.text).toContain("Refusing to seed");
  });

  it("maps a failure to the fixed text with the error code, and never prints the message", async () => {
    const { service, repository } = setup();
    repository.insertWorkspace.mockRejectedValue(
      Object.assign(new Error(`password=${PASSWORD} postgresql://u:s3cretpass@h/db`), {
        code: "23505",
      }),
    );

    const report = await service.execute(PASSWORD, DESCRIPTION);

    expect(report).toEqual({
      text: "Seeding failed (code 23505). Nothing was written.\n",
      exitCode: 1,
    });
  });

  it("maps a failure without a code to none, and a missing table to the migrate hint", async () => {
    const first = setup();
    first.repository.findDemoData.mockRejectedValue(new Error("password=hunter2"));
    expect((await first.service.execute(PASSWORD, DESCRIPTION)).text).toBe(
      "Seeding failed (code none). Nothing was written.\n",
    );

    const second = setup();
    second.repository.findDemoData.mockRejectedValue(
      new Error("Failed query", { cause: Object.assign(new Error("x"), { code: "42P01" }) }),
    );
    expect((await second.service.execute(PASSWORD, DESCRIPTION)).text).toContain(
      "Run npm run db:migrate first.",
    );
  });

  it("never rejects and never puts the password or a hash in the text", async () => {
    const outcomes = [setup(), setup([COMPLETE], 5), setup([COMPLETE], 0), setup([PARTIAL])];
    const failing = setup();
    failing.hasher.hash.mockRejectedValue(new Error(`password=${PASSWORD}`));
    outcomes.push(failing);
    for (const item of outcomes) {
      const report = await item.service.execute(PASSWORD, DESCRIPTION);
      expect(report.text).not.toContain(PASSWORD);
      expect(report.text).not.toContain("$scrypt$");
    }
  });
});
