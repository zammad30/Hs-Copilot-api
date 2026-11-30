import { RATE_LIMITED_ROUTES, RATE_LIMIT_SCOPES } from "./rate-limit.routes.js";

describe("RATE_LIMITED_ROUTES", () => {
  it("lists exactly the four rate-limited auth routes of the contract", () => {
    expect(RATE_LIMITED_ROUTES.map((route) => route.path)).toEqual([
      "auth/sign-in",
      "auth/sign-up",
      "auth/reset",
      "auth/accept-invite",
    ]);
  });

  it("gives every route its own scope, and every scope a route", () => {
    expect(RATE_LIMITED_ROUTES.map((route) => route.scope)).toEqual([...RATE_LIMIT_SCOPES]);
  });
});
