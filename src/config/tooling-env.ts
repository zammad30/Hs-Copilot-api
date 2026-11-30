import { existsSync } from "node:fs";
import { shouldLoadEnvFile } from "./env-file.js";

// Entry point for tooling that runs outside Nest (drizzle-kit). Same .env rule
// as main.ts: development only, and a variable already set in the shell wins.
export function readToolingEnv(): NodeJS.ProcessEnv {
  if (shouldLoadEnvFile(process.env) && existsSync(".env")) {
    process.loadEnvFile();
  }
  return process.env;
}
