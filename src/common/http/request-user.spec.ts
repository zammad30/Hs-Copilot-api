import { parseWorkspaceId } from "../ids/workspace-id.js";
import { getRequestUser, requireRequestUser, setRequestUser } from "./request-user.js";
import type { AuthenticatedUser } from "./request-user.js";

const USER: AuthenticatedUser = {
  userId: "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11",
  workspaceId: parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22"),
  email: "mina@example.test",
  name: "Mina",
  role: "reviewer",
  workspaceName: "Acme",
};

describe("request user", () => {
  it("returns the user set for that request object", () => {
    const request = {};
    setRequestUser(request, USER);
    expect(getRequestUser(request)).toBe(USER);
    expect(requireRequestUser(request)).toBe(USER);
  });

  it("keeps requests apart", () => {
    const first = {};
    const second = {};
    setRequestUser(first, USER);
    expect(getRequestUser(second)).toBeUndefined();
  });

  it("ignores a user property that a client could send", () => {
    const request = { user: USER, body: { user: USER } };
    expect(getRequestUser(request)).toBeUndefined();
  });

  it("throws a plain error when no user was set", () => {
    expect(() => requireRequestUser({})).toThrow("No signed-in user on this request");
  });
});
