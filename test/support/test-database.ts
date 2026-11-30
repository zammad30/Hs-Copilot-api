import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { readErrorCode } from "../../src/common/errors/error-code.js";
import { loadTestDatabaseUrl, readTestDatabaseUrl } from "../../src/config/test-database-env.js";

const CONNECT_ATTEMPTS = 3;
const CONNECT_DELAY_MS = 1000;
const CONNECT_TIMEOUT_MS = 1000;
const MIGRATIONS_FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));

export class TestDatabaseUnavailableError extends Error {
  // No cause and no driver text: they can hold the host or the user name.
  constructor(code: string | undefined) {
    super(
      "Test database is not reachable. Start it with npm run db:up (Docker Desktop must be running), " +
        `or check TEST_DATABASE_URL. (${code ?? "no code"})`,
    );
    this.name = "TestDatabaseUnavailableError";
  }
}

export interface TestDatabase {
  readonly name: string;
  // Holds the password. Never log it.
  readonly url: string;
  readonly pool: Pool;
  // Empties every table in schema public. Call it between tests.
  reset(): Promise<void>;
  // Closes the pool and drops the database.
  close(): Promise<void>;
}

export interface CreateTestDatabaseOptions {
  // Replaces TEST_DATABASE_URL. It goes through the same guard.
  url?: string;
}

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function connectAdmin(baseUrl: string, attempts: number): Promise<Client> {
  let lastCode: string | undefined;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const client = new Client({
      connectionString: withDatabase(baseUrl, "postgres"),
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    });
    try {
      await client.connect();
      return client;
    } catch (error) {
      lastCode = readErrorCode(error);
      // The connection never opened, so a failure to end it adds nothing.
      await client.end().catch(() => undefined);
      if (attempt < attempts) {
        await delay(CONNECT_DELAY_MS);
      }
    }
  }
  throw new TestDatabaseUnavailableError(lastCode);
}

function hasMigrationFiles(): boolean {
  return (
    existsSync(MIGRATIONS_FOLDER) &&
    readdirSync(MIGRATIONS_FOLDER, { recursive: true, encoding: "utf8" }).some((file) =>
      file.endsWith(".sql"),
    )
  );
}

// One fresh database per call, in the Docker Postgres from docker-compose.yml.
// The first connection is tried 3 times over about 2 seconds, then it fails
// with a clear message. Never drops a database it did not create.
export async function createTestDatabase(
  options: CreateTestDatabaseOptions = {},
): Promise<TestDatabase> {
  const baseUrl =
    options.url === undefined
      ? readTestDatabaseUrl()
      : loadTestDatabaseUrl({ TEST_DATABASE_URL: options.url });
  const baseName = decodeURIComponent(new URL(baseUrl).pathname.slice(1));
  const name = `${baseName}_${randomBytes(4).toString("hex")}`;

  const admin = await connectAdmin(baseUrl, CONNECT_ATTEMPTS);
  try {
    await admin.query(`CREATE DATABASE ${quoteIdentifier(name)}`);
  } finally {
    await admin.end();
  }

  const url = withDatabase(baseUrl, name);
  const pool = new Pool({ connectionString: url, max: 2 });

  const close = async (): Promise<void> => {
    await pool.end();
    // Same attempts as creation: one try with a 1 second limit failed under load
    // and left the database behind.
    const dropper = await connectAdmin(baseUrl, CONNECT_ATTEMPTS);
    try {
      await dropper.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`);
    } finally {
      await dropper.end();
    }
  };

  try {
    if (hasMigrationFiles()) {
      await migrate(drizzle({ client: pool }), { migrationsFolder: MIGRATIONS_FOLDER });
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    name,
    url,
    pool,
    close,
    reset: async (): Promise<void> => {
      const result = await pool.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
      );
      if (result.rows.length === 0) {
        return;
      }
      const tables = result.rows.map((row) => `public.${quoteIdentifier(row.tablename)}`);
      await pool.query(`TRUNCATE ${tables.join(", ")} RESTART IDENTITY CASCADE`);
    },
  };
}
