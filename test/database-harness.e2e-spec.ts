import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { createTestApp } from "./support/create-test-app.js";
import { createTestDatabase, TestDatabaseUnavailableError } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

// A port that was free a moment ago, so nothing listens on it.
async function getClosedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
}

describe("test database harness with the Docker database (e2e)", () => {
  let database: TestDatabase;
  let app: NestExpressApplication;

  beforeAll(async () => {
    database = await createTestDatabase();
    app = await createTestApp({ databaseUrl: database.url });
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await app.close();
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  it("serves /health through the real DatabaseModule", async () => {
    const response = await request(app.getHttpServer()).get("/api/v1/health").expect(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("works in a fresh database made for this file", async () => {
    const result = await database.pool.query<{ name: string }>("SELECT current_database() AS name");
    expect(result.rows[0]?.name).toBe(database.name);
    expect(database.name).toMatch(/test.*_[0-9a-f]{8}$/);
  });

  it("reset empties every table in the public schema", async () => {
    await database.pool.query("CREATE TABLE public.harness_probe (id serial, label text)");
    await database.pool.query("INSERT INTO public.harness_probe (label) VALUES ('a'), ('b')");
    await database.reset();
    const result = await database.pool.query<{ count: string }>(
      "SELECT count(*) AS count FROM public.harness_probe",
    );
    expect(result.rows[0]?.count).toBe("0");
  });

  it(
    "drops a database on close and leaves the others alone",
    async () => {
      const other = await createTestDatabase();
      await other.close();
      const result = await database.pool.query<{ count: string }>(
        "SELECT count(*) AS count FROM pg_database WHERE datname = $1",
        [other.name],
      );
      expect(result.rows[0]?.count).toBe("0");
    },
    DATABASE_TEST_TIMEOUT_MS,
  );
});

describe("test database harness with nothing listening (e2e)", () => {
  it("fails fast with a clear message and no URL", async () => {
    const port = await getClosedPort();
    const url = `postgresql://hs_user:s3cretpass@127.0.0.1:${port}/hs_copilot_test`;
    const started = Date.now();

    const failure = await createTestDatabase({ url }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(TestDatabaseUnavailableError);
    const message = (failure as Error).message;
    expect(message).toContain("npm run db:up");
    expect(message).not.toContain("s3cretpass");
    expect(message).not.toContain("127.0.0.1");
    expect(message).not.toContain(String(port));
    expect(Date.now() - started).toBeLessThan(6000);
  }, 10000);
});
