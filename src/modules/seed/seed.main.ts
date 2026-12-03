import { readToolingEnv } from "../../config/tooling-env.js";
import { runSeedCommand } from "./seed.command.js";
import { createSeedContext } from "./seed.context.js";

// Entry point of npm run db:seed (compiled to dist). No logic of its own: the
// environment is read the way db:migrate reads it (readToolingEnv), and the
// command does the rest. process.exit is never called, so the pool can close.
process.exitCode = await runSeedCommand(
  readToolingEnv(),
  {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  },
  { createContext: createSeedContext },
);
