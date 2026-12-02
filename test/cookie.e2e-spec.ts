import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { createTestApp } from "./support/create-test-app.js";
import {
  TEST_COOKIE_NOW,
  TEST_SESSION_TOKEN,
  TestRoutesModule,
} from "./support/test-routes.module.js";

const BASE = "/api/v1/test-support/cookie";
const OTHER_TOKEN = "ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-ZyXwV";

describe("session cookie through a real HTTP stack (e2e)", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({ extraModules: [TestRoutesModule] });
  });

  afterAll(async () => {
    await app.close();
  });

  it("sends the session cookie as one Set-Cookie header, and never in the body", async () => {
    const response = await request(app.getHttpServer()).get(`${BASE}/set`).expect(200);

    expect(response.headers["set-cookie"]).toEqual([
      `hs_session=${TEST_SESSION_TOKEN}; Max-Age=604800; Path=/; Expires=${new Date(
        TEST_COOKIE_NOW.getTime() + 604_800_000,
      ).toUTCString()}; HttpOnly; SameSite=Lax`,
    ]);
    expect(response.text).not.toContain(TEST_SESSION_TOKEN);
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("sends a clearing cookie with no cookie in the request", async () => {
    const response = await request(app.getHttpServer()).get(`${BASE}/clear`).expect(200);

    expect(response.headers["set-cookie"]).toEqual([
      "hs_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax",
    ]);
  });

  it("sends the same clearing cookie when the request had a session", async () => {
    const response = await request(app.getHttpServer())
      .get(`${BASE}/clear`)
      .set("Cookie", `hs_session=${TEST_SESSION_TOKEN}`)
      .expect(200);

    expect(response.headers["set-cookie"]).toEqual([
      "hs_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax",
    ]);
  });

  it("reads the cookie from a request with other cookies", async () => {
    const response = await request(app.getHttpServer())
      .get(`${BASE}/read`)
      .set("Cookie", `theme=dark; hs_session=${TEST_SESSION_TOKEN}; a=b`)
      .expect(200);

    expect(response.body.hasSession).toBe(true);
  });

  it("finds no session without a Cookie header", async () => {
    const response = await request(app.getHttpServer()).get(`${BASE}/read`).expect(200);

    expect(response.body).toEqual({ hasSession: false, seenHeader: null });
  });

  it("treats two Cookie headers with the session name as a duplicate (Node joins them)", async () => {
    const response = await request(app.getHttpServer())
      .get(`${BASE}/read`)
      .set("Cookie", [`hs_session=${TEST_SESSION_TOKEN}`, `hs_session=${OTHER_TOKEN}`])
      .expect(200);

    expect(response.body.seenHeader).toBe(
      `hs_session=${TEST_SESSION_TOKEN}; hs_session=${OTHER_TOKEN}`,
    );
    expect(response.body.hasSession).toBe(false);
  });

  it("finds no session in a Cookie header over 8192 characters", async () => {
    const response = await request(app.getHttpServer())
      .get(`${BASE}/read`)
      .set("Cookie", `pad=${"x".repeat(9000)}; hs_session=${TEST_SESSION_TOKEN}`)
      .expect(200);

    expect(response.body.hasSession).toBe(false);
  });

  it("finds no session for a token of the wrong shape", async () => {
    const response = await request(app.getHttpServer())
      .get(`${BASE}/read`)
      .set("Cookie", `hs_session=${TEST_SESSION_TOKEN.slice(0, 40)}`)
      .expect(200);

    expect(response.body.hasSession).toBe(false);
  });
});
