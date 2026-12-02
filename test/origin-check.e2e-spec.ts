import http from "node:http";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { TEST_ORIGIN, createTestApp } from "./support/create-test-app.js";
import { FakeAuthRoutesModule } from "./support/rate-limit-routes.module.js";
import { testRequest } from "./support/test-request.js";
import { TestRoutesModule } from "./support/test-routes.module.js";

const VALIDATE_URL = "/api/v1/test-support/validate";
const SIGN_IN_URL = "/api/v1/auth/sign-in";
const FORBIDDEN_BODY = { error: { code: "forbidden", message: "Forbidden" } };
const SECOND_ORIGIN = "http://localhost:5173";

describe("Origin check (e2e)", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({ extraModules: [TestRoutesModule, FakeAuthRoutesModule] });
  });

  afterAll(async () => {
    await app.close();
  });

  describe("an allowed Origin", () => {
    it("passes on POST", async () => {
      await testRequest(app).post(VALIDATE_URL).send({ name: "a" }).expect(201);
    });

    // Sign-out is public and not rate limited, so this app (fake database) needs
    // no counter. The fake sign-in route is rate limited since 3g-1 and would
    // reach the database.
    it("passes on a public route (sign-out)", async () => {
      await testRequest(app).post("/api/v1/auth/sign-out").expect(204);
    });

    it("lets PUT, PATCH and DELETE reach routing, which answers 404 for a route without them", async () => {
      for (const method of ["put", "patch", "delete"] as const) {
        const response = await testRequest(app)[method](VALIDATE_URL);
        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe("not_found");
      }
    });
  });

  describe("a refused Origin", () => {
    it.each([
      ["a missing Origin", undefined],
      ["an empty Origin", ""],
      ["null", "null"],
      ["another origin", "https://evil.example.test"],
      ["another port", "https://app.example.test:8443"],
      ["http instead of https", "http://app.example.test"],
      ["a trailing slash", `${TEST_ORIGIN}/`],
      ["an upper case host", "https://APP.example.test"],
      ["an upper case scheme", "HTTPS://app.example.test"],
      ["a longer host with the allowed one as prefix", `${TEST_ORIGIN}.evil.test`],
    ])("answers 403 for POST with %s", async (_name, origin) => {
      const call = request(app.getHttpServer()).post(VALIDATE_URL).send({ name: "a" });
      const response = await (origin === undefined ? call : call.set("Origin", origin));

      expect(response.status).toBe(403);
      expect(response.body).toEqual(FORBIDDEN_BODY);
    });

    it.each(["put", "patch", "delete"] as const)(
      "answers 403 for %s without Origin, also where no route exists",
      async (method) => {
        const response = await request(app.getHttpServer())[method](VALIDATE_URL);
        expect(response.status).toBe(403);
        expect(response.body).toEqual(FORBIDDEN_BODY);
      },
    );

    it("answers 403 on a public route (sign-in) and on a path that does not exist", async () => {
      await request(app.getHttpServer())
        .post(SIGN_IN_URL)
        .send({ email: "a@example.test", password: "x" })
        .expect(403, FORBIDDEN_BODY);
      await request(app.getHttpServer()).post("/nope").send({}).expect(403, FORBIDDEN_BODY);
    });

    it("answers 403 for two Origin headers, even when both are the allowed one", async () => {
      // supertest cannot send a header twice, so this one uses node:http.
      const listening = await createTestApp({ extraModules: [TestRoutesModule] });
      try {
        await listening.listen(0, "127.0.0.1");
        const { port } = new URL(await listening.getUrl());
        const status = await new Promise<number>((resolve, reject) => {
          const outgoing = http.request(
            {
              host: "127.0.0.1",
              port,
              path: VALIDATE_URL,
              method: "POST",
              // A flat list of name and value pairs sends Origin twice. It also
              // turns off the default headers, so Host is written out.
              headers: [
                "Host",
                "127.0.0.1",
                "Origin",
                TEST_ORIGIN,
                "Origin",
                TEST_ORIGIN,
                "Content-Type",
                "application/json",
              ],
            },
            (incoming) => {
              incoming.resume();
              resolve(incoming.statusCode ?? 0);
            },
          );
          outgoing.on("error", reject);
          outgoing.end(JSON.stringify({ name: "a" }));
        });
        expect(status).toBe(403);
      } finally {
        await listening.close();
      }
    });

    it("has the contract body, X-Request-Id and no-store, and leaks no allowed origin", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .set("Origin", "https://evil.example.test")
        .send({ name: "a" })
        .expect(403);

      expect(response.body).toEqual(FORBIDDEN_BODY);
      expect(response.headers["x-request-id"]).toBeTruthy();
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
      const everything = JSON.stringify({ body: response.body, headers: response.headers });
      expect(everything).not.toContain("app.example.test");
      expect(everything).not.toContain("evil.example.test");
    });
  });

  describe("order of checks", () => {
    it("answers 403 before 400 for malformed JSON", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .set("Origin", "https://evil.example.test")
        .set("Content-Type", "application/json")
        .send("{bad");

      expect(response.status).toBe(403);
    });

    it("answers 403 before 400 for a body that is not JSON", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .set("Origin", "https://evil.example.test")
        .set("Content-Type", "text/plain")
        .send("hello");

      expect(response.status).toBe(403);
    });

    it("answers 403 before 413 for a body over 100 KB", async () => {
      const response = await request(app.getHttpServer())
        .post(VALIDATE_URL)
        .set("Origin", "https://evil.example.test")
        .set("Content-Type", "application/json")
        .send(JSON.stringify({ name: "x".repeat(150_000) }));

      expect(response.status).toBe(403);
      expect(response.body).toEqual(FORBIDDEN_BODY);
    });

    it("still answers 400 and 413 for an allowed Origin", async () => {
      await testRequest(app)
        .post(VALIDATE_URL)
        .set("Content-Type", "application/json")
        .send("{bad")
        .expect(400);
      await testRequest(app)
        .post(VALIDATE_URL)
        .set("Content-Type", "application/json")
        .send(JSON.stringify({ name: "x".repeat(150_000) }))
        .expect(413);
    });
  });

  describe("requests that are not checked", () => {
    it.each([undefined, "https://evil.example.test", "null"])(
      "answers GET with Origin %j",
      async (origin) => {
        const call = request(app.getHttpServer()).get("/api/v1/health");
        await (origin === undefined ? call : call.set("Origin", origin)).expect(200);
      },
    );

    it("answers HEAD with a refused Origin", async () => {
      await request(app.getHttpServer())
        .head("/api/v1/health")
        .set("Origin", "https://evil.example.test")
        .expect(200);
    });

    it("answers the preflight of an allowed origin, and does not answer 403 to another origin", async () => {
      const allowed = await request(app.getHttpServer())
        .options(VALIDATE_URL)
        .set("Origin", TEST_ORIGIN)
        .set("Access-Control-Request-Method", "POST");
      expect(allowed.status).toBe(204);
      expect(allowed.headers["access-control-allow-origin"]).toBe(TEST_ORIGIN);

      const refused = await request(app.getHttpServer())
        .options(VALIDATE_URL)
        .set("Origin", "https://evil.example.test")
        .set("Access-Control-Request-Method", "POST");
      expect(refused.status).not.toBe(403);
      expect(refused.headers["access-control-allow-origin"]).toBeUndefined();
    });
  });

  describe("the configured list", () => {
    it("accepts each of several origins and nothing else", async () => {
      const several = await createTestApp({
        corsOrigins: [TEST_ORIGIN, SECOND_ORIGIN],
        extraModules: [TestRoutesModule],
      });
      try {
        for (const origin of [TEST_ORIGIN, SECOND_ORIGIN]) {
          await request(several.getHttpServer())
            .post(VALIDATE_URL)
            .set("Origin", origin)
            .send({ name: "a" })
            .expect(201);
        }
        await request(several.getHttpServer())
          .post(VALIDATE_URL)
          .set("Origin", "http://localhost:5174")
          .send({ name: "a" })
          .expect(403);
      } finally {
        await several.close();
      }
    });

    it("refuses every write when no origin is configured, and still answers GET", async () => {
      const none = await createTestApp({ corsOrigins: [], extraModules: [TestRoutesModule] });
      try {
        await request(none.getHttpServer())
          .post(VALIDATE_URL)
          .set("Origin", TEST_ORIGIN)
          .send({ name: "a" })
          .expect(403);
        await request(none.getHttpServer()).get("/api/v1/health").expect(200);
      } finally {
        await none.close();
      }
    });
  });
});
