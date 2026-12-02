import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { SessionService } from "../auth/session.service.js";
import { MeService } from "./me.service.js";
import { updateMeSchema } from "./me.schemas.js";

const USER: AuthenticatedUser = {
  userId: "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11",
  workspaceId: parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22"),
  email: "mina@example.test",
  name: "Mina",
  role: "analyst",
  workspaceName: "Acme",
};

function setup() {
  const updateUserName = vi.fn().mockResolvedValue(undefined);
  const service = new MeService({ updateUserName } as unknown as SessionService);
  return { service, updateUserName };
}

describe("MeService", () => {
  it("builds Me from the session user with one workspace", () => {
    expect(setup().service.get(USER)).toEqual({
      userId: USER.userId,
      email: "mina@example.test",
      name: "Mina",
      workspaces: [{ id: USER.workspaceId, name: "Acme", role: "analyst" }],
    });
  });

  it("renames through the session service with the user of the session", async () => {
    const { service, updateUserName } = setup();
    await expect(service.updateName(USER, { name: "Ann" })).resolves.toEqual({ name: "Ann" });
    expect(updateUserName).toHaveBeenCalledWith(USER, "Ann");
  });
});

describe("updateMeSchema", () => {
  it("trims, and counts the length after trimming", () => {
    expect(updateMeSchema.parse({ name: "  Ann  " })).toEqual({ name: "Ann" });
    expect(updateMeSchema.safeParse({ name: ` ${"a".repeat(100)} ` }).success).toBe(true);
    expect(updateMeSchema.safeParse({ name: "a".repeat(101) }).success).toBe(false);
    expect(updateMeSchema.safeParse({ name: "   " }).success).toBe(false);
  });

  it("reports an unknown field", () => {
    const result = updateMeSchema.safeParse({ name: "Ann", role: "admin" });
    expect(result.success).toBe(false);
  });
});
