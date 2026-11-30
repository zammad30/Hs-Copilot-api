import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { createTestApp } from "./support/create-test-app.js";
import { TestRoutesModule } from "./support/test-routes.module.js";

const VALIDATE_URL = "/api/v1/test-support/validate";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("error handling, validation and request id (e2e)", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({ extraModules: [TestRoutesModule] });
  });

  afterAll(async () => {
    await app.close();
  });

  describe("unknown route", () => {
    it("returns 404 not_found for an unknown path", async () => {
      const response = await request(app.getHttpServer()).get("/api/v1/nope").expect(404);
      expect(response.body).toEqual({
        error: { code: "not_found", message: "Resource not found" },
      });
    });

    it("returns 404 not_found for a method the route does not have", async () => {
      const response = await request(app.getHttpServer()).delete("/api/v1/health").expect(404);
      expect(response.body.error.code).toBe("not_found");
    });
  });

  describe("body parsing", () => {
    it("returns 400 bad_request for malformed JSON", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .set("Content-Type", "application/json")
        .send('{"name":')
        .expect(400);
      expect(response.body.error.code).toBe("bad_request");
      expect(response.headers["x-request-id"]).toBeTruthy();
    });

    it("returns 413 payload_too_large for a JSON body over 100 KB", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .set("Content-Type", "application/json")
        .send(JSON.stringify({ name: "x".repeat(110_000) }))
        .expect(413);
      expect(response.body.error.code).toBe("payload_too_large");
      expect(response.headers["x-request-id"]).toBeTruthy();
    });

    it("accepts a JSON body under the limit", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .send({ name: "x".repeat(50_000) })
        .expect(201);
      expect(response.body.name).toHaveLength(50_000);
    });
  });

  describe("content type", () => {
    it("returns 400 bad_request for a body that is not JSON", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .set("Content-Type", "text/plain")
        .send("hello")
        .expect(400);
      expect(response.body.error.code).toBe("bad_request");
    });

    it("lets multipart through the content type check", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .field("name", "a")
        .expect(422);
      expect(response.body.error.code).toBe("validation_error");
    });

    it("does not check the content type of a request without a body", async () => {
      const response = await request(app.getHttpServer()).post(VALIDATE_URL).expect(422);
      expect(response.body.error.code).toBe("validation_error");
    });
  });

  describe("validation", () => {
    it("returns 422 validation_error with dot paths", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .send({ name: "" })
        .expect(422);
      expect(response.body.error.code).toBe("validation_error");
      expect(response.body.error.details.issues).toEqual([
        { path: "name", message: expect.any(String) },
      ]);
    });

    it("returns one Unknown field issue per unknown key", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .send({ name: "a", plan: "team", extra: 1 })
        .expect(422);
      expect(response.body.error.details.issues).toEqual([
        { path: "plan", message: "Unknown field" },
        { path: "extra", message: "Unknown field" },
      ]);
    });

    it("accepts a valid body and returns it", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .send({ name: "a", age: 3 })
        .expect(201);
      expect(response.body).toEqual({ name: "a", age: 3 });
    });
  });

  describe("unexpected errors", () => {
    it("returns 500 internal_error without leaking the cause", async () => {
      const logSpy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const response = await request(app.getHttpServer())
        .get("/api/v1/test-support/boom")
        .expect(500);
      expect(response.body).toEqual({
        error: { code: "internal_error", message: "Something went wrong" },
      });
      expect(response.text).not.toContain("secret internal detail");
      expect(response.text).not.toContain("Error:");
      expect(logSpy).toHaveBeenCalledOnce();
      logSpy.mockRestore();
    });
  });

  describe("errors with headers", () => {
    it("returns 429 rate_limited with Retry-After and the contract body", async () => {
      const response = await request(app.getHttpServer())
        .get("/api/v1/test-support/rate-limited")
        .expect(429);
      expect(response.headers["retry-after"]).toBe("30");
      expect(response.headers["x-request-id"]).toMatch(UUID_PATTERN);
      expect(response.headers["content-type"]).toContain("application/json");
      expect(response.body).toEqual({
        error: {
          code: "rate_limited",
          message: "Too many requests",
          details: { retryAfterSeconds: 30 },
        },
      });
    });

    it("sends no Retry-After on other errors", async () => {
      const response = await request(app.getHttpServer()).get("/api/v1/nope").expect(404);
      expect(response.headers["retry-after"]).toBeUndefined();
    });
  });

  describe("X-Request-Id", () => {
    it("creates a UUID when the request has none", async () => {
      const response = await request(app.getHttpServer()).get("/api/v1/health");
      expect(response.headers["x-request-id"]).toMatch(UUID_PATTERN);
    });

    it("reuses a valid incoming id", async () => {
      const response = await request(app.getHttpServer())
        .get("/api/v1/health")
        .set("X-Request-Id", "client-id-12345");
      expect(response.headers["x-request-id"]).toBe("client-id-12345");
    });

    it("replaces an invalid incoming id", async () => {
      const response = await request(app.getHttpServer())
        .get("/api/v1/health")
        .set("X-Request-Id", "bad id with spaces");
      expect(response.headers["x-request-id"]).toMatch(UUID_PATTERN);
    });

    it("is present on error responses", async () => {
      const response = await request(app.getHttpServer()).get("/api/v1/nope").expect(404);
      expect(response.headers["x-request-id"]).toMatch(UUID_PATTERN);
    });
  });
});
