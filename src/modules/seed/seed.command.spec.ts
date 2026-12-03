import type { AppConfig } from "../../config/app-config.js";
import { SEED_REFUSAL_MESSAGES } from "../../config/seed-guard.js";
import { runSeedCommand } from "./seed.command.js";
import type { SeedContext } from "./seed.context.js";
import type { SeedReport, SeedService } from "./seed.service.js";

const PASSWORD = "Demo-Passw0rd!";
const URL_LOCAL = "postgresql://user:s3cretpass@localhost:5433/hs_copilot_dev";
const DESCRIPTION = "localhost:5433/hs_copilot_dev (NODE_ENV=development)";
const VALID: NodeJS.ProcessEnv = {
  DATABASE_DIRECT_URL: URL_LOCAL,
  SEED_PASSWORD: PASSWORD,
  PASSWORD_HASH_LOG_N: "10",
};

function setup(report: SeedReport = { text: "done\n", exitCode: 0 }) {
  const out: string[] = [];
  const err: string[] = [];
  const execute = vi.fn().mockResolvedValue(report);
  const close = vi.fn().mockResolvedValue(undefined);
  const context: SeedContext = { service: { execute } as unknown as SeedService, close };
  const createContext = vi
    .fn<(config: AppConfig) => Promise<SeedContext>>()
    .mockResolvedValue(context);
  const io = { stdout: (text: string) => out.push(text), stderr: (text: string) => err.push(text) };
  return { io, out, err, execute, close, createContext };
}

function everyText(s: ReturnType<typeof setup>): string {
  return [...s.out, ...s.err].join("");
}

describe("runSeedCommand", () => {
  it("prints the target to stderr, the report to stdout and exits 0", async () => {
    const s = setup({ text: "Seeded it\n", exitCode: 0 });

    const code = await runSeedCommand(VALID, s.io, { createContext: s.createContext });

    expect(code).toBe(0);
    expect(s.err).toEqual([`db:seed target: ${DESCRIPTION}\n`]);
    expect(s.out).toEqual(["Seeded it\n"]);
    expect(s.execute).toHaveBeenCalledWith(PASSWORD, DESCRIPTION);
    expect(s.close).toHaveBeenCalledTimes(1);
  });

  it("builds the context from the direct URL and the hash cost, without the password", async () => {
    const s = setup();
    await runSeedCommand(VALID, s.io, { createContext: s.createContext });
    const config = s.createContext.mock.calls[0]?.[0];
    expect(config?.database.url).toBe(URL_LOCAL);
    expect(config?.passwordHash.logN).toBe(10);
    expect(JSON.stringify(config)).not.toContain(PASSWORD);
  });

  it("sends a report with exit code 1 to stderr and exits 1", async () => {
    const s = setup({ text: "Refusing to seed\n", exitCode: 1 });
    const code = await runSeedCommand(VALID, s.io, { createContext: s.createContext });
    expect(code).toBe(1);
    expect(s.out).toEqual([]);
    expect(s.err.at(-1)).toBe("Refusing to seed\n");
    expect(s.close).toHaveBeenCalledTimes(1);
  });

  it("refuses NODE_ENV test without creating a context", async () => {
    const s = setup();
    const code = await runSeedCommand({ ...VALID, NODE_ENV: "test" }, s.io, {
      createContext: s.createContext,
    });
    expect(code).toBe(1);
    expect(s.err).toEqual([`db:seed refused: ${SEED_REFUSAL_MESSAGES.test_env}\n`]);
    expect(s.createContext).not.toHaveBeenCalled();
  });

  it("refuses a pooled host and a test database without creating a context", async () => {
    const pooled = setup();
    await runSeedCommand(
      { ...VALID, DATABASE_DIRECT_URL: "postgresql://u:p@ep-x-pooler.eu.neon.tech/demo" },
      pooled.io,
      { createContext: pooled.createContext },
    );
    expect(pooled.err).toEqual([`db:seed refused: ${SEED_REFUSAL_MESSAGES.pooled_host}\n`]);
    expect(pooled.createContext).not.toHaveBeenCalled();

    const test = setup();
    await runSeedCommand(
      { ...VALID, DATABASE_DIRECT_URL: "postgresql://u:p@localhost:5433/hs_copilot_test" },
      test.io,
      { createContext: test.createContext },
    );
    expect(test.err).toEqual([`db:seed refused: ${SEED_REFUSAL_MESSAGES.test_database}\n`]);
    expect(test.createContext).not.toHaveBeenCalled();
  });

  it("lists the invalid variables by name and rule, never by value", async () => {
    const s = setup();
    const code = await runSeedCommand(
      { DATABASE_DIRECT_URL: URL_LOCAL, SEED_PASSWORD: "short" },
      s.io,
      { createContext: s.createContext },
    );
    expect(code).toBe(1);
    expect(s.err.join("")).toContain("SEED_PASSWORD: must be 8 to 128 characters");
    expect(everyText(s)).not.toContain("short\n");
    expect(everyText(s)).not.toContain("s3cretpass");
    expect(s.createContext).not.toHaveBeenCalled();
  });

  it("prints the failure text with the code when the context cannot be created", async () => {
    const s = setup();
    s.createContext.mockRejectedValue(
      Object.assign(new Error(`password=${PASSWORD}`), { code: "ECONNREFUSED" }),
    );
    const code = await runSeedCommand(VALID, s.io, { createContext: s.createContext });
    expect(code).toBe(1);
    expect(s.err.at(-1)).toBe("Seeding failed (code ECONNREFUSED). Nothing was written.\n");
    expect(everyText(s)).not.toContain(PASSWORD);
    expect(s.execute).not.toHaveBeenCalled();
  });

  it("closes the context even when the service rejects, and exits with the rejection", async () => {
    const s = setup();
    s.execute.mockRejectedValue(new Error("unexpected"));
    await expect(runSeedCommand(VALID, s.io, { createContext: s.createContext })).rejects.toThrow(
      "unexpected",
    );
    expect(s.close).toHaveBeenCalledTimes(1);
  });

  it("exits 1 with a fixed text when closing fails, and keeps the report", async () => {
    const s = setup({ text: "Seeded it\n", exitCode: 0 });
    s.close.mockRejectedValue(new Error(`password=${PASSWORD}`));
    const code = await runSeedCommand(VALID, s.io, { createContext: s.createContext });
    expect(code).toBe(1);
    expect(s.out).toEqual(["Seeded it\n"]);
    expect(s.err.at(-1)).toContain("could not be closed cleanly");
    expect(everyText(s)).not.toContain(PASSWORD);
  });

  it("never prints the password or the URL password", async () => {
    const s = setup();
    await runSeedCommand(VALID, s.io, { createContext: s.createContext });
    expect(everyText(s)).not.toContain(PASSWORD);
    expect(everyText(s)).not.toContain("s3cretpass");
  });
});
