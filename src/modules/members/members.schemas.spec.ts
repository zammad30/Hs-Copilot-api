import {
  inviteMemberSchema,
  inviteResponseSchema,
  memberResponseSchema,
  toInviteResponse,
} from "./members.schemas.js";
import type { MemberRow } from "./members.repository.js";

const TOKEN = "Tt0123456789_-abcdefghijklmnopqrstuvwxyzABC";
const INVITED: MemberRow = {
  id: "1d3c8a7e-5f55-4a0e-9f2b-3d7e6b1a4c22",
  name: "new@example.test",
  email: "new@example.test",
  role: "analyst",
  status: "invited",
  lastActiveAt: null,
};

describe("inviteMemberSchema", () => {
  it("trims and lowercases the email", () => {
    expect(inviteMemberSchema.parse({ email: "  New@Example.TEST ", role: "admin" })).toEqual({
      email: "new@example.test",
      role: "admin",
    });
  });

  it.each([
    ["no role", { email: "a@example.test" }],
    ["an unknown role", { email: "a@example.test", role: "owner" }],
    ["no email", { role: "admin" }],
    ["a bad email", { email: "nope", role: "admin" }],
    ["an unknown field", { email: "a@example.test", role: "admin", plan: "team" }],
  ])("rejects %s", (_label, body) => {
    expect(inviteMemberSchema.safeParse(body).success).toBe(false);
  });
});

describe("toInviteResponse", () => {
  it("adds the token only when one is given", () => {
    expect(toInviteResponse(INVITED, TOKEN)).toEqual({
      id: INVITED.id,
      name: "new@example.test",
      email: "new@example.test",
      role: "analyst",
      status: "invited",
      inviteToken: TOKEN,
    });
    expect(toInviteResponse(INVITED)).not.toHaveProperty("inviteToken");
  });
});

describe("inviteResponseSchema", () => {
  it("accepts a token of 43 base64url characters and refuses any other", () => {
    const base = toInviteResponse(INVITED);
    expect(inviteResponseSchema.safeParse({ ...base, inviteToken: TOKEN }).success).toBe(true);
    expect(inviteResponseSchema.safeParse({ ...base, inviteToken: TOKEN.slice(1) }).success).toBe(
      false,
    );
    expect(
      inviteResponseSchema.safeParse({ ...base, inviteToken: `${TOKEN.slice(1)}+` }).success,
    ).toBe(false);
  });

  it("is a separate schema: the plain member schema drops a token", () => {
    const parsed = memberResponseSchema.parse({ ...toInviteResponse(INVITED), inviteToken: TOKEN });
    expect(parsed).not.toHaveProperty("inviteToken");
  });
});
