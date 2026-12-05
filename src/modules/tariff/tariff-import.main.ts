import { readFile } from "node:fs/promises";
import { readToolingEnv } from "../../config/tooling-env.js";
import { runTariffImportCommand } from "./tariff-import.command.js";
import { createTariffImportContext } from "./tariff-import.context.js";

// Entry point of npm run db:tariff-import (compiled to dist). No logic of its own.
// process.exit is never called, so the pool can close.
process.exitCode = await runTariffImportCommand(
  readToolingEnv(),
  process.argv.slice(2),
  {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  },
  { createContext: createTariffImportContext, readFile: (path) => readFile(path) },
);
