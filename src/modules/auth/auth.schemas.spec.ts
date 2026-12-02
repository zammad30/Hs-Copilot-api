import { resetSchema, sessionSchema, signInSchema } from "./auth.schemas.js";

describe("signInSchema", () => {
  it("normalizes the email and keeps the password exactly as sent", () => {
    expect(signInSchema.parse({ email: " Person@Example.TEST ", password: "  Pa ss  " })).toEqual({
      email: "person@example.test",
      password: "  Pa ss  ",
    });
  });

  it("accepts a password of 1 and of 128 characters", () => {
    expect(signInSchema.safeParse({ email: "a@example.test", password: "p" }).success).toBe(true);
    expect(
      signInSchema.safeParse({ email: "a@example.test", password: "p".repeat(128) }).success,
    ).toBe(true);
  });

  it("refuses an empty password and one of 129 characters", () => {
    expect(signInSchema.safeParse({ email: "a@example.test", password: "" }).success).toBe(false);
    expect(
      signInSchema.safeParse({ email: "a@example.test", password: "p".repeat(129) }).success,
    ).toBe(false);
  });

  it("does not trim a password that is only spaces", () => {
    expect(signInSchema.safeParse({ email: "a@example.test", password: "   " }).success).toBe(true);
  });

  it("refuses an unknown field, a missing field and a bad email", () => {
    expect(
      signInSchema.safeParse({ email: "a@example.test", password: "p", remember: true }).success,
    ).toBe(false);
    expect(signInSchema.safeParse({ email: "a@example.test" }).success).toBe(false);
    expect(signInSchema.safeParse({ password: "p" }).success).toBe(false);
    expect(signInSchema.safeParse({ email: "nope", password: "p" }).success).toBe(false);
  });
});

describe("sessionSchema", () => {
  const session = {
    userId: "u",
    email: "a@example.test",
    workspaceId: "w",
    name: "Mina",
    workspaceName: "Acme",
    role: "admin",
  };

  it("keeps exactly the six Session fields and drops anything else", () => {
    expect(sessionSchema.parse({ ...session, passwordHash: "secret" })).toEqual(session);
  });

  it("refuses an unknown role", () => {
    expect(sessionSchema.safeParse({ ...session, role: "owner" }).success).toBe(false);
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
