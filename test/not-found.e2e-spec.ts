import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { createTestApp } from "./support/create-test-app.js";
import { TestRoutesModule } from "./support/test-routes.module.js";

const NOT_FOUND_BODY = { error: { code: "not_found", message: "Resource not found" } };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("unknown paths (e2e)", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({ extraModules: [TestRoutesModule] });
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ["GET", "/nope"],
    ["GET", "/"],
    ["GET", "/health"],
    ["GET", "/api/nope"],
    ["POST", "/nope"],
    ["PUT", "/nope"],
    ["DELETE", "/nope"],
    ["GET", "/api/v1/nope"],
    ["POST", "/api/v1/nope"],
  ])("%s %s returns the 404 JSON error", async (method, path) => {
    const response = await request(app.getHttpServer())[
      method.toLowerCase() as "get" | "post" | "put" | "delete"
    ](path);
    expect(response.status).toBe(404);
    expect(response.type).toBe("application/json");
    expect(response.body).toEqual(NOT_FOUND_BODY);
    expect(response.headers["x-request-id"]).toMatch(UUID_PATTERN);
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("answers a POST outside the prefix with a JSON body", async () => {
    const response = await request(app.getHttpServer()).post("/nope").send({ a: 1 }).expect(404);
    expect(response.body).toEqual(NOT_FOUND_BODY);
  });

  it("answers malformed JSON outside the prefix with the JSON error, not HTML", async () => {
    const response = await request(app.getHttpServer())
      .post("/nope")
      .set("Content-Type", "application/json")
      .send("{bad")
      .expect(400);
    expect(response.body.error.code).toBe("bad_request");
  });

  it("does not shadow real routes", async () => {
    await request(app.getHttpServer()).get("/api/v1/health").expect(200);
    await request(app.getHttpServer())
      .post("/api/v1/test-support/validate")
      .send({ name: "a" })
      .expect(201);
  });

  it("does not send X-Powered-By", async () => {
    const found = await request(app.getHttpServer()).get("/api/v1/health").expect(200);
    const missing = await request(app.getHttpServer()).get("/nope").expect(404);
    expect(found.headers["x-powered-by"]).toBeUndefined();
    expect(missing.headers["x-powered-by"]).toBeUndefined();
  });
});
