import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import request from "supertest";
import { createTestApp } from "./support/create-test-app.js";
import {
  FAILING_QUERY_EMAIL,
  FAILING_QUERY_HASH,
  FAILING_QUERY_TABLE,
  FailingQueryRoutesModule,
} from "./support/failing-query-routes.module.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const LOG_METHODS = ["log", "error", "warn", "debug", "verbose", "fatal"] as const;

describe("logging of database errors (e2e)", () => {
  let database: TestDatabase;
  let app: NestExpressApplication;

  beforeAll(async () => {
    database = await createTestDatabase();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    app = await createTestApp({
      databaseUrl: database.url,
      extraModules: [FailingQueryRoutesModule],
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  // Why describeErrorForLog exists: the message of a failed Drizzle query holds
  // the SQL text and every parameter. If a Drizzle update stops doing this, this
  // test fails: the helper is then probably still right, but review it.
  it("shows that the Drizzle error message contains the SQL and the parameters", async () => {
    const db = drizzle({ client: database.pool });
    let caught: unknown;
    try {
      await db.execute(
        sql`select ${FAILING_QUERY_EMAIL} as email, ${FAILING_QUERY_HASH} as hash from ${sql.identifier(FAILING_QUERY_TABLE)}`,
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = caught instanceof Error ? caught.message : "";
    expect(message).toContain(FAILING_QUERY_TABLE);
    expect(message).toContain(FAILING_QUERY_EMAIL);
    expect(message).toContain(FAILING_QUERY_HASH);
    const stack = caught instanceof Error ? (caught.stack ?? "") : "";
    expect(stack).toContain(FAILING_QUERY_EMAIL);
  });

  it("answers a failed query with 500 and logs no SQL, email or hash", async () => {
    const lines: string[] = [];
    const spies = LOG_METHODS.map((method) =>
      vi.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" | "));
      }),
    );

    const response = await request(app.getHttpServer()).get("/api/v1/failing-query");

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      error: { code: "internal_error", message: "Something went wrong" },
    });
    expect(spies.length).toBe(LOG_METHODS.length);
    const unexpected = lines.filter((line) => line.includes("Unexpected error, request"));
    expect(unexpected).toHaveLength(1);
    expect(unexpected[0]).toContain("(database error)");
    expect(unexpected[0]).toContain("code=42P01");
    const everything = lines.join("\n");
    expect(everything).not.toContain(FAILING_QUERY_EMAIL);
    expect(everything).not.toContain(FAILING_QUERY_HASH);
    expect(everything).not.toContain(FAILING_QUERY_TABLE);
    expect(everything.toLowerCase()).not.toContain("select ");
    expect(everything.toLowerCase()).not.toContain("failed query");
    expect(everything).not.toContain("    at ");
    expect(JSON.stringify(response.body)).not.toContain(FAILING_QUERY_EMAIL);
  });
});
