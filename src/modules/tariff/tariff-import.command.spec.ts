import {
  TARIFF_IMPORT_USAGE,
  parseTariffImportArgs,
  runTariffImportCommand,
} from "./tariff-import.command.js";
import type { TariffImportDeps } from "./tariff-import.command.js";
import type { TariffImportResult } from "./tariff-import.service.js";
import { TariffParseError } from "./usitc-hts-parser.js";

const URL_WITH_PASSWORD =
  "postgresql://user:secret-pass@ep-demo.eu-central-1.aws.neon.tech:5432/hs_copilot";
const RAW = { NODE_ENV: "development", DATABASE_DIRECT_URL: URL_WITH_PASSWORD };
const ARGS = [
  "--jurisdiction",
  "US_HTS",
  "--file",
  "data/hts.json",
  "--edition",
  "2026 Revision 3",
];

function setup(options: {
  result?: TariffImportResult;
  importError?: unknown;
  readError?: unknown;
  bytes?: Uint8Array;
  closeError?: unknown;
  contextError?: unknown;
}) {
  const out: string[] = [];
  const err: string[] = [];
  const importFile = vi.fn((_jurisdiction: string, _bytes: Uint8Array, _edition: string) =>
    options.importError === undefined
      ? Promise.resolve(options.result ?? { status: "imported", lineCount: 29, leafCount: 11 })
      : Promise.reject(options.importError),
  );
  const close = vi.fn(() =>
    options.closeError === undefined ? Promise.resolve() : Promise.reject(options.closeError),
  );
  const createContext = vi.fn(() =>
    options.contextError === undefined
      ? Promise.resolve({ service: { importFile } as never, close })
      : Promise.reject(options.contextError),
  );
  const readFile = vi.fn(() =>
    options.readError === undefined
      ? Promise.resolve(options.bytes ?? new Uint8Array([123, 125]))
      : Promise.reject(options.readError),
  );
  const deps: TariffImportDeps = { createContext, readFile };
  return {
    out,
    err,
    importFile,
    close,
    createContext,
    readFile,
    deps,
    io: { stdout: (t: string) => out.push(t), stderr: (t: string) => err.push(t) },
  };
}

describe("parseTariffImportArgs", () => {
  it("reads the three arguments and trims the label", () => {
    expect(
      parseTariffImportArgs([
        "--edition",
        " 2026 Rev 3 ",
        "--file",
        "a.json",
        "--jurisdiction",
        "US_HTS",
      ]),
    ).toEqual({
      jurisdiction: "US_HTS",
      file: "a.json",
      edition: "2026 Rev 3",
    });
  });

  it.each([
    ["nothing", []],
    ["a missing argument", ["--jurisdiction", "US_HTS", "--file", "a.json"]],
    [
      "a destination without a parser",
      ["--jurisdiction", "UK_UKGT", "--file", "a", "--edition", "e"],
    ],
    ["an unknown flag", [...ARGS, "--force", "yes"]],
    ["a repeated flag", [...ARGS, "--file", "b.json"]],
    ["a flag without a value", [...ARGS, "--file"]],
    ["an empty file", ["--jurisdiction", "US_HTS", "--file", "", "--edition", "e"]],
    ["a blank label", ["--jurisdiction", "US_HTS", "--file", "a", "--edition", "  "]],
    [
      "a label over 100 characters",
      ["--jurisdiction", "US_HTS", "--file", "a", "--edition", "x".repeat(101)],
    ],
  ])("refuses %s", (_name, argv) => {
    expect(parseTariffImportArgs(argv)).toBeUndefined();
  });
});

describe("runTariffImportCommand", () => {
  it("prints the usage and connects to nothing for bad arguments", async () => {
    const run = setup({});

    expect(await runTariffImportCommand(RAW, ["--file"], run.io, run.deps)).toBe(1);

    expect(run.err).toEqual([TARIFF_IMPORT_USAGE]);
    expect(run.createContext).not.toHaveBeenCalled();
  });

  it.each([
    ["NODE_ENV is test", { ...RAW, NODE_ENV: "test" }],
    [
      "the host is pooled",
      { ...RAW, DATABASE_DIRECT_URL: "postgresql://u:p@ep-x-pooler.neon.tech/db" },
    ],
    [
      "the database is a test database",
      { ...RAW, DATABASE_DIRECT_URL: "postgresql://u:p@localhost/my_test" },
    ],
    ["the URL is missing", { NODE_ENV: "development" }],
  ])("refuses before connecting when %s", async (_name, raw) => {
    const run = setup({});

    expect(await runTariffImportCommand(raw, ARGS, run.io, run.deps)).toBe(1);

    expect(run.createContext).not.toHaveBeenCalled();
    expect(run.readFile).not.toHaveBeenCalled();
  });

  it("imports, prints the summary and closes the context, never the URL or password", async () => {
    const run = setup({});

    expect(await runTariffImportCommand(RAW, ARGS, run.io, run.deps)).toBe(0);

    expect(run.importFile).toHaveBeenCalledExactlyOnceWith(
      "US_HTS",
      new Uint8Array([123, 125]),
      "2026 Revision 3",
    );
    expect(run.out.join("")).toContain("29 lines, 11 importable");
    expect(run.close).toHaveBeenCalledTimes(1);
    const all = [...run.out, ...run.err].join("");
    expect(all).not.toContain("secret-pass");
    expect(all).not.toContain("postgresql://");
    expect(all).toContain("ep-demo.eu-central-1.aws.neon.tech:5432/hs_copilot");
  });

  it("says nothing changed for a file that was imported before", async () => {
    const run = setup({ result: { status: "unchanged", lineCount: 29 } });

    expect(await runTariffImportCommand(RAW, ARGS, run.io, run.deps)).toBe(0);

    expect(run.out.join("")).toContain("already imported");
  });

  it("fails for a file that cannot be read, before connecting", async () => {
    const run = setup({ readError: new Error("ENOENT secret-path") });

    expect(await runTariffImportCommand(RAW, ARGS, run.io, run.deps)).toBe(1);

    expect(run.err.join("")).toContain("The file could not be read.");
    expect(run.err.join("")).not.toContain("secret-path");
    expect(run.createContext).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty file", new Uint8Array()],
    ["a file over 100 MiB", { length: 100 * 1024 * 1024 + 1 } as unknown as Uint8Array],
  ])("refuses %s", async (_name, bytes) => {
    const run = setup({ bytes });

    expect(await runTariffImportCommand(RAW, ARGS, run.io, run.deps)).toBe(1);

    expect(run.createContext).not.toHaveBeenCalled();
  });

  it("lists the problems of a refused file and still closes the context", async () => {
    const run = setup({
      importError: new TariffParseError(['Record 2 has no text field "description"']),
    });

    expect(await runTariffImportCommand(RAW, ARGS, run.io, run.deps)).toBe(1);

    expect(run.err.join("")).toContain('- Record 2 has no text field "description"');
    expect(run.close).toHaveBeenCalledTimes(1);
  });

  it("prints only the error code for a database failure", async () => {
    const run = setup({
      importError: Object.assign(new Error("relation secret_table missing"), { code: "42P01" }),
    });

    expect(await runTariffImportCommand(RAW, ARGS, run.io, run.deps)).toBe(1);

    expect(run.err.join("")).toContain("code 42P01");
    expect(run.err.join("")).not.toContain("secret_table");
  });

  it("fails when the context cannot be built, with the code only", async () => {
    const run = setup({
      contextError: Object.assign(new Error("password for secret-user"), {
        code: "ECONNREFUSED",
      }),
    });

    expect(await runTariffImportCommand(RAW, ARGS, run.io, run.deps)).toBe(1);

    expect(run.err.join("")).toContain("code ECONNREFUSED");
    expect(run.err.join("")).not.toContain("secret-user");
  });

  it("returns 1 when closing the context fails after a good import", async () => {
    const run = setup({ closeError: new Error("x") });

    expect(await runTariffImportCommand(RAW, ARGS, run.io, run.deps)).toBe(1);

    expect(run.err.join("")).toContain("Closing the database connection failed.");
  });
});
