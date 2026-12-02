import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { TEST_ORIGIN } from "./create-test-app.js";

// supertest calls that already carry the allowed Origin, because every POST, PUT,
// PATCH and DELETE needs one (docs/api-contract.md, Conventions). Tests that
// check the Origin rule itself use plain supertest. No cookie jar: calls do not
// share state.
export function testRequest(app: NestExpressApplication) {
  const server = app.getHttpServer();
  return {
    get: (path: string) => request(server).get(path).set("Origin", TEST_ORIGIN),
    post: (path: string) => request(server).post(path).set("Origin", TEST_ORIGIN),
    put: (path: string) => request(server).put(path).set("Origin", TEST_ORIGIN),
    patch: (path: string) => request(server).patch(path).set("Origin", TEST_ORIGIN),
    delete: (path: string) => request(server).delete(path).set("Origin", TEST_ORIGIN),
  };
}
