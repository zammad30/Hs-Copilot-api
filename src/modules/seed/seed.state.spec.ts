import { DEMO_PEOPLE, DEMO_WORKSPACE_NAME } from "./seed.plan.js";
import { classifySeedState, demoWorkspaceIdOf } from "./seed.state.js";
import type { FoundDemoData, FoundMember, FoundUser } from "./seed.state.js";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const OTHER_WORKSPACE = "22222222-2222-4222-8222-222222222222";

function members(overrides: Partial<FoundMember> = {}): FoundMember[] {
  return DEMO_PEOPLE.map((person) => ({
    email: person.email,
    status: person.status,
    workspaceId: WORKSPACE,
    workspaceName: DEMO_WORKSPACE_NAME,
    ...overrides,
  }));
}

function users(): FoundUser[] {
  return DEMO_PEOPLE.filter((person) => person.status === "active").map((person) => ({
    email: person.email,
    workspaceId: WORKSPACE,
  }));
}

function complete(): FoundDemoData {
  return { members: members(), users: users() };
}

describe("classifySeedState", () => {
  it("is empty when nothing was found", () => {
    expect(classifySeedState({ members: [], users: [] })).toBe("empty");
  });

  it("is complete when everyone exists with the planned status in one demo workspace", () => {
    expect(classifySeedState(complete())).toBe("complete");
  });

  it("does not depend on the order of the rows", () => {
    const found = complete();
    expect(
      classifySeedState({
        members: [...found.members].reverse(),
        users: [...found.users].reverse(),
      }),
    ).toBe("complete");
  });

  it("has no input that holds an invite expiry, so an expired invite is still complete", () => {
    const invited = complete().members.find((member) => member.status === "invited");
    expect(invited).toBeDefined();
    expect(Object.keys(invited ?? {}).sort()).toEqual([
      "email",
      "status",
      "workspaceId",
      "workspaceName",
    ]);
    expect(classifySeedState(complete())).toBe("complete");
  });

  it("is partial when a person is missing", () => {
    const found = complete();
    expect(classifySeedState({ ...found, members: found.members.slice(1) })).toBe("partial");
  });

  it("is partial when the invited person is missing", () => {
    const found = complete();
    expect(
      classifySeedState({
        ...found,
        members: found.members.filter((member) => member.status !== "invited"),
      }),
    ).toBe("partial");
  });

  it("is partial when only some members exist and nobody is a user", () => {
    expect(classifySeedState({ members: members().slice(0, 2), users: [] })).toBe("partial");
  });

  it("is partial when only a user exists", () => {
    expect(classifySeedState({ members: [], users: users().slice(0, 1) })).toBe("partial");
  });

  it("is partial when a status differs from the plan", () => {
    const found = complete();
    const changed = found.members.map((member, index) =>
      index === 0 ? { ...member, status: "invited" as const } : member,
    );
    expect(classifySeedState({ ...found, members: changed })).toBe("partial");
    const invitedBecameActive = found.members.map((member) =>
      member.status === "invited" ? { ...member, status: "active" as const } : member,
    );
    expect(classifySeedState({ ...found, members: invitedBecameActive })).toBe("partial");
  });

  it("is partial when the workspace is not named Demo workspace", () => {
    expect(
      classifySeedState({ members: members({ workspaceName: "Other workspace" }), users: users() }),
    ).toBe("partial");
  });

  it("is partial when the people are spread over two workspaces", () => {
    const found = complete();
    const split = found.members.map((member, index) =>
      index === 1 ? { ...member, workspaceId: OTHER_WORKSPACE } : member,
    );
    expect(classifySeedState({ ...found, members: split })).toBe("partial");
  });

  it("is partial when a user belongs to another workspace", () => {
    const found = complete();
    const moved = found.users.map((user, index) =>
      index === 0 ? { ...user, workspaceId: OTHER_WORKSPACE } : user,
    );
    expect(classifySeedState({ ...found, users: moved })).toBe("partial");
  });

  it("is partial when a user is missing, doubled or extra", () => {
    const found = complete();
    expect(classifySeedState({ ...found, users: found.users.slice(1) })).toBe("partial");
    const [first] = found.users;
    expect(first).toBeDefined();
    expect(
      classifySeedState({ ...found, users: [...found.users, ...(first ? [first] : [])] }),
    ).toBe("partial");
    expect(
      classifySeedState({
        ...found,
        users: [...found.users, { email: "taylor.kim@hs-copilot.test", workspaceId: WORKSPACE }],
      }),
    ).toBe("partial");
  });

  it("is partial when one email exists twice", () => {
    const found = complete();
    const [first] = found.members;
    expect(first).toBeDefined();
    expect(
      classifySeedState({ ...found, members: [...found.members, ...(first ? [first] : [])] }),
    ).toBe("partial");
  });

  it("is partial when a member has a different email than the demo ones", () => {
    const found = complete();
    const renamed = found.members.map((member, index) =>
      index === 0 ? { ...member, email: "someone.else@hs-copilot.test" } : member,
    );
    expect(classifySeedState({ ...found, members: renamed })).toBe("partial");
  });
});

describe("demoWorkspaceIdOf", () => {
  it("gives the workspace of the demo members, and undefined when there are none", () => {
    expect(demoWorkspaceIdOf(complete())).toBe(WORKSPACE);
    expect(demoWorkspaceIdOf({ members: [], users: [] })).toBeUndefined();
  });
});
