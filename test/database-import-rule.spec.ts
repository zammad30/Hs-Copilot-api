import {
  DATABASE_IMPORT_RULE,
  findDatabaseImportViolations,
} from "../scripts/database-import-rule.mjs";

const SERVICE = "src/modules/members/members.service.ts";

function messagesOf(file: string, text: string): string[] {
  return findDatabaseImportViolations(file, text).map((violation) => violation.message);
}

describe("database-imports rule", () => {
  describe("files that may import the database", () => {
    const text = [
      'import { sql } from "drizzle-orm";',
      'import { Pool } from "pg";',
      'import { DATABASE } from "../../database/database.tokens.js";',
      'import { executorOf } from "../../database/transaction.js";',
    ].join("\n");

    it.each([
      "src/modules/members/members.repository.ts",
      "src/modules/members/members.service.spec.ts",
      "src/modules/members/members.repository.spec.ts",
      "src/database/database.module.ts",
      "src/database/schema/members.table.ts",
      "src/main.ts",
      "src/app.factory.ts",
      "src/app.module.ts",
      "src/modules/seed/seed.context.ts",
      "src/modules/tariff/tariff-import.context.ts",
      "test/support/test-database.ts",
      "drizzle.config.ts",
      "scripts/anything.mjs",
    ])("%s", (file) => {
      expect(findDatabaseImportViolations(file, text)).toEqual([]);
    });
  });

  describe("the tariff files", () => {
    const text = [
      'import { Pool } from "pg";',
      'import { DatabaseModule } from "../../database/database.module.js";',
    ].join("\n");

    it.each([
      "src/modules/tariff/tariff.service.ts",
      "src/modules/tariff/tariff-import.service.ts",
      "src/modules/tariff/tariff-import.command.ts",
      "src/modules/tariff/tariff-import.main.ts",
      "src/modules/tariff/tariff-import.context.ts.bak.ts",
    ])("still blocks %s from importing the database", (file) => {
      expect(findDatabaseImportViolations(file, text)).toHaveLength(2);
    });

    it("lets the tariff repository import the database like every repository", () => {
      expect(findDatabaseImportViolations("src/modules/tariff/tariff.repository.ts", text)).toEqual(
        [],
      );
    });
  });

  describe("the seed files", () => {
    const text = [
      'import { Pool } from "pg";',
      'import { DatabaseModule } from "../../database/database.module.js";',
    ].join("\n");

    it.each([
      "src/modules/seed/seed.module.ts",
      "src/modules/seed/seed.service.ts",
      "src/modules/seed/seed.main.ts",
      "src/modules/seed/seed.command.ts",
      "src/modules/seed/seed.plan.ts",
      "src/modules/seed/seed.context.ts.bak.ts",
    ])("still blocks %s from importing the database", (file) => {
      expect(findDatabaseImportViolations(file, text)).toHaveLength(2);
    });

    it.each([
      ["src/modules/seed/other/seed.context.ts", "../../../database/database.module.js"],
      ["src/seed.context.ts", "./database/database.module.js"],
    ])("does not exempt another file named seed.context.ts: %s", (file, specifier) => {
      expect(findDatabaseImportViolations(file, `import { x } from "${specifier}";`)).toHaveLength(
        1,
      );
    });

    it("exempts only the exact path of the seed context, in any path separator", () => {
      expect(findDatabaseImportViolations("src\\modules\\seed\\seed.context.ts", text)).toEqual([]);
    });

    it("lets the seed repository import the database like every repository", () => {
      expect(findDatabaseImportViolations("src/modules/seed/seed.repository.ts", text)).toEqual([]);
    });
  });

  describe("forbidden packages", () => {
    it.each([
      "drizzle-orm",
      "drizzle-orm/node-postgres",
      "drizzle-orm/pg-core",
      "drizzle-kit",
      "pg",
      "pg/lib/client",
    ])('flags "%s" outside repositories', (specifier) => {
      const violations = findDatabaseImportViolations(SERVICE, `import { x } from "${specifier}";`);
      expect(violations).toEqual([
        {
          file: SERVICE,
          line: 1,
          rule: DATABASE_IMPORT_RULE,
          message: `${SERVICE}:1  rule "database-imports": imports "${specifier}"; only repositories may use the database`,
        },
      ]);
    });

    it.each(["pg-promise", "pgx", "drizzle-ormx", "drizzle-kit-extra", "@types/pg", "zod"])(
      'does not flag the other package "%s"',
      (specifier) => {
        expect(messagesOf(SERVICE, `import { x } from "${specifier}";`)).toEqual([]);
      },
    );

    it("flags a type-only import of pg too", () => {
      expect(messagesOf(SERVICE, 'import type { Pool } from "pg";')).toHaveLength(1);
    });

    it("flags a side-effect import", () => {
      expect(messagesOf(SERVICE, 'import "pg";')).toHaveLength(1);
    });

    it("flags a dynamic import", () => {
      expect(messagesOf(SERVICE, 'const pg = await import("pg");')).toHaveLength(1);
    });

    it("flags a re-export", () => {
      expect(messagesOf(SERVICE, 'export { Pool } from "pg";')).toHaveLength(1);
    });

    it("reports a multi-line import on the line that has the specifier", () => {
      const text = ["import {", "  sql,", "  eq,", '} from "drizzle-orm";'].join("\n");
      expect(findDatabaseImportViolations(SERVICE, text).map((v) => v.line)).toEqual([4]);
    });

    it("reports every bad import with its own line number", () => {
      const text = [
        'import { a } from "pg";',
        "const x = 1;",
        'import { b } from "drizzle-orm";',
      ].join("\n");
      expect(findDatabaseImportViolations(SERVICE, text).map((v) => v.line)).toEqual([1, 3]);
    });
  });

  describe("paths into src/database", () => {
    it.each([
      [SERVICE, "../../database/database.tokens.js"],
      [SERVICE, "../../database/schema/members.table.js"],
      [SERVICE, "../../database/database.module.js"],
      [SERVICE, "../../database/create-pool.js"],
      [SERVICE, "../../database"],
      ["src/common/guards/x.guard.ts", "../../database/schema/users.table.js"],
      ["src/app.setup.ts", "./database/database.module.js"],
      ["src/modules/a/b/c.service.ts", "../../../database/create-pool.js"],
    ])("flags %s importing %s", (file, specifier) => {
      expect(messagesOf(file, `import { x } from "${specifier}";`)).toEqual([
        `${file}:1  rule "database-imports": imports "${specifier}" (src/database); only repositories may use the database`,
      ]);
    });

    it.each([
      [SERVICE, "../../database-utils/x.js"],
      [SERVICE, "../other/database/x.js"],
      [SERVICE, "./members.schemas.js"],
      ["src/app.setup.ts", "./common/filters/all-exceptions.filter.js"],
    ])("does not flag %s importing %s", (file, specifier) => {
      expect(messagesOf(file, `import { x } from "${specifier}";`)).toEqual([]);
    });

    it("allows the transaction runner in any form", () => {
      const path = "../../database/transaction-runner.js";
      expect(messagesOf(SERVICE, `import { TransactionRunner } from "${path}";`)).toEqual([]);
      expect(messagesOf(SERVICE, `import type { TransactionRunner } from "${path}";`)).toEqual([]);
    });
  });

  describe("the Transaction handle (transaction.js)", () => {
    const path = "../../database/transaction.js";

    it('allows "import type { ... }"', () => {
      expect(messagesOf(SERVICE, `import type { Transaction } from "${path}";`)).toEqual([]);
    });

    it('allows a multi-line "import type"', () => {
      const text = ["import type {", "  Transaction,", `} from "${path}";`].join("\n");
      expect(messagesOf(SERVICE, text)).toEqual([]);
    });

    it('allows "export type { ... } from"', () => {
      expect(messagesOf(SERVICE, `export type { Transaction } from "${path}";`)).toEqual([]);
    });

    it.each([
      ["a value import", `import { executorOf } from "${path}";`],
      ["a default style value import", `import * as transaction from "${path}";`],
      ["the inline type form", `import { type Transaction } from "${path}";`],
      [
        "a mix of inline type and value",
        `import { type Transaction, openTransaction } from "${path}";`,
      ],
      ["a re-export of a value", `export { Transaction } from "${path}";`],
      ["a side-effect import", `import "${path}";`],
      ["a dynamic import", `const t = await import("${path}");`],
    ])("flags %s", (_name, text) => {
      expect(messagesOf(SERVICE, text)).toEqual([
        `${SERVICE}:1  rule "database-imports": imports "${path}" as a value; outside repositories only "import type { ... }" is allowed from it`,
      ]);
    });

    it("flags a multi-line value import and an inline type form on several lines", () => {
      const value = ["import {", "  executorOf,", `} from "${path}";`].join("\n");
      expect(findDatabaseImportViolations(SERVICE, value).map((v) => v.line)).toEqual([3]);
      const inline = ["import {", "  type Transaction,", `} from "${path}";`].join("\n");
      expect(findDatabaseImportViolations(SERVICE, inline).map((v) => v.line)).toEqual([3]);
    });

    it('does not let an earlier "import type" excuse a later value import', () => {
      const text = [
        'import type { Other } from "./other.js";',
        `import { executorOf } from "${path}";`,
      ].join("\n");
      expect(findDatabaseImportViolations(SERVICE, text).map((v) => v.line)).toEqual([2]);
    });
  });

  describe("comments and other text", () => {
    it("ignores comment lines", () => {
      const text = [
        '// import { x } from "pg";',
        ' * import { x } from "drizzle-orm";',
        '/* import { x } from "../../database/database.tokens.js"; */',
      ].join("\n");
      expect(messagesOf(SERVICE, text)).toEqual([]);
    });

    it("checks only .ts files under src", () => {
      const text = 'import { x } from "pg";';
      expect(messagesOf("src/readme.md", text)).toEqual([]);
      expect(messagesOf("docs/example.ts", text)).toEqual([]);
    });

    it("normalizes Windows paths", () => {
      const violations = findDatabaseImportViolations(
        "src\\modules\\members\\members.service.ts",
        'import { x } from "../../database/database.tokens.js";',
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]?.file).toBe(SERVICE);
    });

    it("works with CRLF line ends", () => {
      const text = 'const a = 1;\r\nimport { x } from "pg";\r\n';
      expect(findDatabaseImportViolations(SERVICE, text).map((v) => v.line)).toEqual([2]);
    });
  });

  describe("messages", () => {
    it("name the file, the line and the rule, and never print other file text", () => {
      const text = [
        'const apiKey = "sk-secret-123";',
        'const url = "postgres://user:password@host/db"; import { x } from "pg";',
        "const unrelated = 'line three';",
      ].join("\n");
      const violations = findDatabaseImportViolations(SERVICE, text);
      expect(violations).toHaveLength(1);
      const message = violations[0]?.message ?? "";
      expect(message).toContain(SERVICE);
      expect(message).toContain(":2");
      expect(message).toContain('rule "database-imports"');
      expect(message).toContain('"pg"');
      expect(JSON.stringify(violations)).not.toContain("sk-secret-123");
      expect(JSON.stringify(violations)).not.toContain("password");
      expect(JSON.stringify(violations)).not.toContain("line three");
    });
  });
});
