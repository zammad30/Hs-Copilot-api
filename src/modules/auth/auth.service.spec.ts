import { resetSchema } from "./auth.schemas.js";
import { AuthService } from "./auth.service.js";

describe("AuthService.requestPasswordReset", () => {
  it("always answers {ok:true}", () => {
    expect(new AuthService().requestPasswordReset()).toEqual({ ok: true });
  });

  it("has no dependencies, so it cannot read the database or tell whether an email exists", () => {
    expect(AuthService.length).toBe(0);
    expect(new AuthService().requestPasswordReset.length).toBe(0);
  });
});

describe("resetSchema", () => {
  it("normalizes the email", () => {
    expect(resetSchema.parse({ email: " Person@Example.TEST " })).toEqual({
      email: "person@example.test",
    });
  });

  it("refuses an unknown field, a missing email and a bad email", () => {
    expect(resetSchema.safeParse({ email: "a@example.test", extra: 1 }).success).toBe(false);
    expect(resetSchema.safeParse({}).success).toBe(false);
    expect(resetSchema.safeParse({ email: "nope" }).success).toBe(false);
  });
});
