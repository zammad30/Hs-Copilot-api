import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { createTestApp } from "./support/create-test-app.js";

const ALLOWED_ORIGIN = "https://app.example.test";

describe("CORS (e2e)", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({ corsOrigins: [ALLOWED_ORIGIN] });
  });

  afterAll(async () => {
    await app.close();
  });

  it("allows a configured origin with credentials and exposes X-Request-Id and Retry-After", async () => {
    const response = await request(app.getHttpServer())
      .get("/api/v1/health")
      .set("Origin", ALLOWED_ORIGIN)
      .expect(200);
    expect(response.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
    const exposed = String(response.headers["access-control-expose-headers"]).split(",");
    expect(exposed).toContain("X-Request-Id");
    expect(exposed).toContain("Retry-After");
    expect(exposed).toContain("Content-Disposition");
    expect(exposed).toContain("X-Export-Truncated");
  });

  it("sends no Access-Control-Allow-Origin to an origin that is not configured", async () => {
    const response = await request(app.getHttpServer())
      .get("/api/v1/health")
      .set("Origin", "https://evil.example.test")
      .expect(200);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("answers a preflight request from an allowed origin", async () => {
    const response = await request(app.getHttpServer())
      .options("/api/v1/health")
      .set("Origin", ALLOWED_ORIGIN)
      .set("Access-Control-Request-Method", "PATCH")
      .expect(204);
    expect(response.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
    expect(response.headers["access-control-allow-methods"]).toBe("GET,POST,PUT,PATCH,DELETE");
  });

  it("does not answer a preflight request from another origin", async () => {
    const response = await request(app.getHttpServer())
      .options("/api/v1/health")
      .set("Origin", "https://evil.example.test")
      .set("Access-Control-Request-Method", "PATCH");
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
