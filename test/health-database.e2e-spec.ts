import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { createApp } from "../src/app.factory.js";
import { loadEnv } from "../src/config/load-env.js";
import { createTestApp } from "./support/create-test-app.js";

const SECRET_TEXT = "password authentication failed for user hunter2";
const EXPECTED_503 = { error: { code: "service_unavailable", message: "Service unavailable" } };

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

describe("GET /api/v1/health with a working database (e2e)", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("returns 200 {status: ok} without a session", async () => {
    const response = await request(app.getHttpServer()).get("/api/v1/health").expect(200);
    expect(response.body).toEqual({ status: "ok" });
  });
});

describe("GET /api/v1/health with a failing database (e2e)", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({ databaseExecute: () => Promise.reject(new Error(SECRET_TEXT)) });
  });

  afterAll(async () => {
    await app.close();
  });

  it("returns 503 service_unavailable without the driver text", async () => {
    const response = await request(app.getHttpServer()).get("/api/v1/health").expect(503);
    expect(response.body).toEqual(EXPECTED_503);
    expect(response.text).not.toContain("hunter2");
  });

  it("is still public and carries the standard headers", async () => {
    const response = await request(app.getHttpServer()).get("/api/v1/health").expect(503);
    expect(response.headers["x-request-id"]).toBeTruthy();
    expect(response.headers["cache-control"]).toBe("no-store");
  });
});

describe("GET /api/v1/health with the real pool and nothing listening (e2e)", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const port = await getClosedPort();
    const config = loadEnv({
      NODE_ENV: "test",
      DATABASE_URL: `postgresql://user:pw@127.0.0.1:${port}/db`,
      DATABASE_CONNECTION_TIMEOUT_MS: "1000",
    });
    app = await createApp(config);
  });

  afterAll(async () => {
    await app.close();
  });

  it("returns 503 and never leaks the connection error", async () => {
    const response = await request(app.getHttpServer()).get("/api/v1/health").expect(503);
    expect(response.body).toEqual(EXPECTED_503);
    expect(response.text).not.toContain("ECONNREFUSED");
    expect(response.text).not.toContain("127.0.0.1");
  });
});
