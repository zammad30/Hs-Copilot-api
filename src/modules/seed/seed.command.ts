import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import { ConfigError } from "../../config/load-env.js";
import { buildSeedAppConfig } from "../../config/seed-env.js";
import { SeedGuardError, resolveSeedTarget } from "../../config/seed-guard.js";
import type { SeedTarget } from "../../config/seed-guard.js";
import type { AppConfig } from "../../config/app-config.js";
import {
  formatCloseFailure,
  formatConfigProblems,
  formatFailure,
  formatRefusal,
  formatTargetLine,
} from "./seed.output.js";
import type { SeedContext } from "./seed.context.js";

export interface SeedIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

export interface SeedCommandDeps {
  createContext(config: AppConfig): Promise<SeedContext>;
}

// The whole db:seed command, with the environment and the context given in, so a
// test can run it. Returns the exit code. Text that means success goes to stdout,
// everything else to stderr. It never prints an error message or an error object,
// only the fixed texts of seed.output.ts (and the error code for a failure).
export async function runSeedCommand(
  raw: NodeJS.ProcessEnv,
  io: SeedIo,
  deps: SeedCommandDeps,
): Promise<number> {
  let target: SeedTarget;
  try {
    target = resolveSeedTarget(raw);
  } catch (error) {
    if (error instanceof SeedGuardError) {
      io.stderr(formatRefusal(error.reason));
    } else if (error instanceof ConfigError) {
      io.stderr(formatConfigProblems(error.problems));
    } else {
      io.stderr(formatFailure(undefined));
    }
    return 1;
  }

  io.stderr(formatTargetLine(target.description));

  let context: SeedContext;
  try {
    context = await deps.createContext(buildSeedAppConfig(target.env));
  } catch (error) {
    io.stderr(formatFailure(readDatabaseErrorCode(error)));
    return 1;
  }

  let exitCode: number;
  try {
    const report = await context.service.execute(target.env.password, target.description);
    if (report.exitCode === 0) {
      io.stdout(report.text);
    } else {
      io.stderr(report.text);
    }
    exitCode = report.exitCode;
  } finally {
    try {
      await context.close();
    } catch {
      io.stderr(formatCloseFailure());
      exitCode = 1;
    }
  }
  return exitCode;
}
