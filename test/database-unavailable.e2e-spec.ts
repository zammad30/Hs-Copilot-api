import { createServer } from "node:net";
import type { AddressInfo, Server, Socket } from "node:net";
import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createTestApp } from "./support/create-test-app.js";
import { FailingQueryRoutesModule } from "./support/failing-query-routes.module.js";
import { TransactionRunnerRoutesModule } from "./support/transaction-runner-routes.module.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";
import { DATABASE_POOL } from "../src/database/database.tokens.js";

const SERVICE_UNAVAILABLE = {
  error: { code: "service_unavailable", message: "Service unavailable" },
};
const LOG_METHODS = ["log", "error", "warn", "debug", "verbose", "fatal"] as const;
const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

function urlOfPort(port: number): string {
  return `postgresql://test:test@127.0.0.1:${port}/test`;
}

// A local port nobody listens on: listen on port 0, read the port, close.
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

// A server that accepts connections and never answers, so a connect attempt
// ends only through the connection timeout of the pool.
class SilentServer {
  private readonly sockets = new Set<Socket>();
  private readonly server: Server = createServer((socket) => {
    this.sockets.add(socket);
    // The client destroys its side on timeout. Without a listener that reset
    // would be an unhandled error event in the test process.
    socket.on("error", () => undefined);
  });

  async start(): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) {
      socket.destroy();
    }
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

describe("a database that cannot be reached (e2e)", () => {
  let app: NestExpressApplication | undefined;
  let lines: string[];

  beforeEach(() => {
    lines = [];
    for (const method of LOG_METHODS) {
      vi.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" | "));
      });
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.close();
    app = undefined;
  });

  function expectNothingInternalLogged(forbidden: string[]): void {
    const everything = lines.join("\n");
    for (const text of forbidden) {
      expect(everything).not.toContain(text);
    }
    expect(everything).not.toContain("    at ");
    expect(everything.toLowerCase()).not.toContain("select ");
  }

  describe("a closed local port", () => {
    let port: number;

    beforeEach(async () => {
      port = await closedPort();
      app = await createTestApp({
        databaseUrl: urlOfPort(port),
        extraModules: [TransactionRunnerRoutesModule, FailingQueryRoutesModule],
      });
    });

    it("answers a route that opens a transaction with 503 and a fixed body", async () => {
      const response = await testRequest(app as NestExpressApplication)
        .post(`/api/v1/tx-probe/commit?id=${WORKSPACE_ID}&name=x`)
        .send({});
      expect(response.status).toBe(503);
      expect(response.body).toEqual(SERVICE_UNAVAILABLE);
      expect(response.headers["retry-after"]).toBeUndefined();
      expect(JSON.stringify(response.body)).not.toContain(String(port));
    });

    it("answers a plain query with 503 too, and the request id is on the response", async () => {
      const response = await testRequest(app as NestExpressApplication).get(
        "/api/v1/failing-query",
      );
      expect(response.status).toBe(503);
      expect(response.body).toEqual(SERVICE_UNAVAILABLE);
      expect(response.headers["x-request-id"]).toBeDefined();
    });

    it("logs one fixed line with the code and nothing from the error text", async () => {
      await testRequest(app as NestExpressApplication).get("/api/v1/failing-query");
      const unavailable = lines.filter((line) => line.startsWith("Database unavailable"));
      expect(unavailable).toHaveLength(1);
      expect(unavailable[0]).toMatch(/^Database unavailable \(ECONNREFUSED\), request [0-9a-f-]+$/);
      expect(lines.filter((line) => line.includes("Unexpected error"))).toHaveLength(0);
      expectNothingInternalLogged(["127.0.0.1", String(port), "postgresql://", "test:test"]);
    });

    it.each([
      ["/api/v1/auth/sign-in", { email: "a@example.test", password: "password1" }],
      ["/api/v1/auth/sign-up", { name: "Ann", email: "a@example.test", password: "password1" }],
      ["/api/v1/auth/reset", { email: "a@example.test" }],
      ["/api/v1/auth/accept-invite", { token: "t", name: "Ann", password: "password1" }],
    ])(
      "answers the rate-limited route %s with 503: the counter fails closed through the filter",
      async (path, body) => {
        const response = await testRequest(app as NestExpressApplication)
          .post(path)
          .send(body);
        expect(response.status).toBe(503);
        expect(response.body).toEqual(SERVICE_UNAVAILABLE);
        expect(response.headers["set-cookie"]).toBeUndefined();
      },
    );

    it("answers 503 even for bad input on a rate-limited route, because the counter comes first", async () => {
      // The rate limit middleware runs before validation (422) and needs the
      // database, so bad input on these routes is 503 while the database is down.
      const response = await testRequest(app as NestExpressApplication)
        .post("/api/v1/auth/sign-in")
        .send({ email: "not-an-email" });
      expect(response.status).toBe(503);
    });

    it("answers a public route that needs no database as usual", async () => {
      const response = await testRequest(app as NestExpressApplication).get("/api/v1/plans");
      expect(response.status).toBe(200);
    });
  });

  describe("a server that accepts and never answers", () => {
    const silent = new SilentServer();

    afterEach(async () => {
      await silent.stop();
    });

    it("answers 503 after the connection timeout and logs only a fixed label", async () => {
      const port = await silent.start();
      app = await createTestApp({
        databaseUrl: urlOfPort(port),
        databaseConnectionTimeoutMs: 1000,
        extraModules: [FailingQueryRoutesModule],
      });

      const startedAt = Date.now();
      const response = await testRequest(app).get("/api/v1/failing-query");
      const elapsedMs = Date.now() - startedAt;

      expect(response.status).toBe(503);
      expect(response.body).toEqual(SERVICE_UNAVAILABLE);
      expect(elapsedMs).toBeGreaterThanOrEqual(900);
      const unavailable = lines.filter((line) => line.startsWith("Database unavailable"));
      expect(unavailable).toHaveLength(1);
      expect(unavailable[0]).toMatch(
        /^Database unavailable \((connect_timeout|pool_timeout)\), request [0-9a-f-]+$/,
      );
      expectNothingInternalLogged(["127.0.0.1", String(port), "postgresql://", "test:test"]);
    }, 15000);
  });

  describe("a pool that was closed with end()", () => {
    let database: TestDatabase;

    beforeAll(async () => {
      database = await createTestDatabase();
    }, DATABASE_TEST_TIMEOUT_MS);

    afterAll(async () => {
      await database.close();
    }, DATABASE_TEST_TIMEOUT_MS);

    it("stays 500 internal_error: a bug in the app is not an unreachable database", async () => {
      app = await createTestApp({
        databaseUrl: database.url,
        extraModules: [FailingQueryRoutesModule],
      });
      const pool = app.get(DATABASE_POOL, { strict: false });
      await pool.end();
      // The module ends the pool again on shutdown, which would throw.
      vi.spyOn(pool, "end").mockResolvedValue(undefined);

      const response = await testRequest(app).get("/api/v1/failing-query");

      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        error: { code: "internal_error", message: "Something went wrong" },
      });
      expect(lines.filter((line) => line.startsWith("Database unavailable"))).toHaveLength(0);
      expect(lines.filter((line) => line.includes("Unexpected error"))).toHaveLength(1);
    });
  });
});
