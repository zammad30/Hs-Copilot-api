import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import { ConfigError } from "../../config/load-env.js";
import {
  TariffImportGuardError,
  buildTariffImportAppConfig,
  resolveTariffImportTarget,
} from "../../config/tariff-import-guard.js";
import type { TariffImportTarget } from "../../config/tariff-import-guard.js";
import type { AppConfig } from "../../config/app-config.js";
import type { TariffImportContext } from "./tariff-import.context.js";
import { EDITION_LABEL_MAX, IMPORTABLE_JURISDICTIONS } from "./tariff-import.service.js";
import type { ImportableJurisdiction } from "./tariff-import.service.js";
import { TariffParseError } from "./usitc-hts-parser.js";

export const TARIFF_FILE_MAX_BYTES = 100 * 1024 * 1024;

export interface TariffImportIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

export interface TariffImportDeps {
  createContext(config: AppConfig): Promise<TariffImportContext>;
  readFile(path: string): Promise<Uint8Array>;
}

export const TARIFF_IMPORT_USAGE = `Usage: npm run db:tariff-import -- --jurisdiction ${IMPORTABLE_JURISDICTIONS.join("|")} --file <path to the JSON file> --edition "<edition label>"\n`;

interface ImportArgs {
  readonly jurisdiction: ImportableJurisdiction;
  readonly file: string;
  readonly edition: string;
}

// Only `--name value` pairs. Anything else (an unknown flag, a missing or repeated
// value, a destination without a parser, a label of 0 or over 100 characters or with
// a NUL) is a usage error. The text of a bad argument is never echoed.
export function parseTariffImportArgs(argv: readonly string[]): ImportArgs | undefined {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (
      name === undefined ||
      value === undefined ||
      !["--jurisdiction", "--file", "--edition"].includes(name) ||
      values.has(name)
    ) {
      return undefined;
    }
    values.set(name, value);
  }
  const jurisdiction = IMPORTABLE_JURISDICTIONS.find(
    (item) => item === values.get("--jurisdiction"),
  );
  const file = values.get("--file");
  const edition = values.get("--edition")?.trim();
  if (
    jurisdiction === undefined ||
    file === undefined ||
    file === "" ||
    edition === undefined ||
    edition === "" ||
    edition.length > EDITION_LABEL_MAX ||
    edition.includes("\0")
  ) {
    return undefined;
  }
  return { jurisdiction, file, edition };
}

function formatFailure(code: string | undefined): string {
  return `Tariff import failed (code ${code ?? "none"}). Nothing was changed.\n`;
}

// The whole db:tariff-import command, with the environment, the arguments, the file
// reader and the context given in, so a test can run it. Returns the exit code. It
// never prints an error message or an object: only fixed texts, record numbers and
// field names of a refused file, and an error code. It never prints a URL.
export async function runTariffImportCommand(
  raw: NodeJS.ProcessEnv,
  argv: readonly string[],
  io: TariffImportIo,
  deps: TariffImportDeps,
): Promise<number> {
  const args = parseTariffImportArgs(argv);
  if (args === undefined) {
    io.stderr(TARIFF_IMPORT_USAGE);
    return 1;
  }

  let target: TariffImportTarget;
  try {
    target = resolveTariffImportTarget(raw);
  } catch (error) {
    if (error instanceof TariffImportGuardError) {
      io.stderr(`${error.message}\n`);
    } else if (error instanceof ConfigError) {
      io.stderr(
        `Invalid environment: ${error.problems.map((problem) => `${problem.variable} ${problem.message}`).join("; ")}\n`,
      );
    } else {
      io.stderr(formatFailure(undefined));
    }
    return 1;
  }
  io.stderr(`Target: ${target.description}\n`);

  let bytes: Uint8Array;
  try {
    bytes = await deps.readFile(args.file);
  } catch {
    io.stderr("The file could not be read.\n");
    return 1;
  }
  if (bytes.length === 0 || bytes.length > TARIFF_FILE_MAX_BYTES) {
    io.stderr("The file is empty or larger than 100 MiB.\n");
    return 1;
  }

  let context: TariffImportContext;
  try {
    context = await deps.createContext(buildTariffImportAppConfig(target.env));
  } catch (error) {
    io.stderr(formatFailure(readDatabaseErrorCode(error)));
    return 1;
  }

  let exitCode = 0;
  try {
    const result = await context.service.importFile(args.jurisdiction, bytes, args.edition);
    io.stdout(
      result.status === "unchanged"
        ? `This file was already imported (${result.lineCount} lines). Nothing was changed.\n`
        : `Imported ${args.jurisdiction} "${args.edition}": ${result.lineCount} lines, ${result.leafCount} importable. Older editions were removed.\n`,
    );
  } catch (error) {
    exitCode = 1;
    if (error instanceof TariffParseError) {
      io.stderr(
        `The file cannot be used:\n${error.problems.map((problem) => `- ${problem}`).join("\n")}\n`,
      );
    } else {
      io.stderr(formatFailure(readDatabaseErrorCode(error)));
    }
  } finally {
    try {
      await context.close();
    } catch {
      io.stderr("Closing the database connection failed.\n");
      exitCode = 1;
    }
  }
  return exitCode;
}
