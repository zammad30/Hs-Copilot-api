import { DEMO_PEOPLE, DEMO_WORKSPACE_NAME } from "./seed.plan.js";

export type SeedState = "empty" | "complete" | "partial";

// What the repository found for the demo emails, in any workspace.
export interface FoundMember {
  readonly email: string;
  readonly status: "active" | "invited";
  readonly workspaceId: string;
  readonly workspaceName: string;
}

export interface FoundUser {
  readonly email: string;
  readonly workspaceId: string;
}

export interface FoundDemoData {
  readonly members: readonly FoundMember[];
  readonly users: readonly FoundUser[];
}

// The id of the workspace that holds the first demo member, or undefined when there
// is none. Used after the state is complete, when every demo member is in one
// workspace.
export function demoWorkspaceIdOf(found: FoundDemoData): string | undefined {
  return found.members[0]?.workspaceId;
}

// Decides by email and status only, never by the invite expiry: an expired
// invite for the invited person is still a complete demo. Empty: none of the
// demo emails exists as a member or a user. Complete: every demo person is a
// member with the planned status, all in one workspace named "Demo workspace",
// and exactly the active people are users of that workspace. Anything else is
// partial (a missing person, a wrong status, a second copy, a person in another
// workspace, a user without its member, an extra user).
export function classifySeedState(found: FoundDemoData): SeedState {
  if (found.members.length === 0 && found.users.length === 0) {
    return "empty";
  }
  if (found.members.length !== DEMO_PEOPLE.length) {
    return "partial";
  }

  const firstMember = found.members[0];
  if (firstMember === undefined || firstMember.workspaceName !== DEMO_WORKSPACE_NAME) {
    return "partial";
  }
  const workspaceId = firstMember.workspaceId;

  const activeEmails: string[] = [];
  for (const person of DEMO_PEOPLE) {
    const matches = found.members.filter((member) => member.email === person.email);
    const [member] = matches;
    if (
      matches.length !== 1 ||
      member === undefined ||
      member.status !== person.status ||
      member.workspaceId !== workspaceId ||
      member.workspaceName !== DEMO_WORKSPACE_NAME
    ) {
      return "partial";
    }
    if (person.status === "active") {
      activeEmails.push(person.email);
    }
  }

  if (found.users.length !== activeEmails.length) {
    return "partial";
  }
  for (const email of activeEmails) {
    const matches = found.users.filter((user) => user.email === email);
    if (matches.length !== 1 || matches[0]?.workspaceId !== workspaceId) {
      return "partial";
    }
  }
  return "complete";
}
