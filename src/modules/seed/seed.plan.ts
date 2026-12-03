import type { Role } from "../../common/decorators/roles.decorator.js";
import type { IdGenerator } from "../../common/ids/id-generator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { INVITE_LIFETIME_MS } from "../members/members.service.js";

export const DEMO_WORKSPACE_NAME = "Demo workspace";
export const DEMO_PLAN = "team";
export const DEMO_JURISDICTION = "US_HTS";

export interface DemoPerson {
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly status: "active" | "invited";
}

// The demo people, in the order the plan makes them. The emails use the reserved
// .test domain, so they can never belong to a real person.
export const DEMO_PEOPLE: readonly DemoPerson[] = Object.freeze([
  { name: "Alex Morgan", email: "alex.morgan@hs-copilot.test", role: "admin", status: "active" },
  { name: "Mina Patel", email: "mina.patel@hs-copilot.test", role: "reviewer", status: "active" },
  { name: "Jordan Lee", email: "jordan.lee@hs-copilot.test", role: "analyst", status: "active" },
  { name: "Sam Rivera", email: "sam.rivera@hs-copilot.test", role: "admin", status: "active" },
  { name: "Taylor Kim", email: "taylor.kim@hs-copilot.test", role: "analyst", status: "invited" },
]);

export const DEMO_EMAILS: readonly string[] = Object.freeze(
  DEMO_PEOPLE.map((person) => person.email),
);

export const DEMO_ACTIVE_COUNT = DEMO_PEOPLE.filter((person) => person.status === "active").length;

const TOKEN_HASH_FORMAT = /^[0-9a-f]{64}$/;

export interface SeedWorkspaceRow {
  readonly id: WorkspaceId;
  readonly name: string;
  readonly defaultJurisdiction: typeof DEMO_JURISDICTION;
  readonly plan: typeof DEMO_PLAN;
  readonly createdAt: Date;
}

// One row of the members table. Active: no token hash, no expiry, last_active_at
// set. Invited: a token hash and an expiry, no last_active_at (the
// members_invite_state CHECK). The name is what the member list shows: the user
// name for an active member and the email for an invited one, as
// POST /members/invite answers.
export interface SeedMemberRow {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly status: "active" | "invited";
  readonly inviteTokenHash: string | null;
  readonly inviteExpiresAt: Date | null;
  readonly lastActiveAt: Date | null;
  readonly createdAt: Date;
}

// One row of the users table: same id and email as its member.
export interface SeedUserRow {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  // Holds a password hash. Never log it.
  readonly passwordHash: string;
  readonly createdAt: Date;
}

export interface SeedPlan {
  readonly workspace: SeedWorkspaceRow;
  readonly members: readonly SeedMemberRow[];
  readonly users: readonly SeedUserRow[];
}

export interface SeedPlanInput {
  readonly now: Date;
  readonly ids: Pick<IdGenerator, "newId">;
  // One hash per active person, in the order of DEMO_PEOPLE.
  readonly passwordHashes: readonly string[];
  // SHA-256 of a token that is thrown away, so nobody can accept the invite.
  readonly inviteTokenHash: string;
}

// Pure: no clock, no random, no database. The workspace id is made first, then
// one id per person in the order of DEMO_PEOPLE. The review rules are not part
// of the plan, the seed service makes them with ReviewRulesService.
export function buildSeedPlan(input: SeedPlanInput): SeedPlan {
  if (input.passwordHashes.length !== DEMO_ACTIVE_COUNT) {
    throw new Error("The seed plan needs one password hash per active person");
  }
  if (!TOKEN_HASH_FORMAT.test(input.inviteTokenHash)) {
    throw new Error("The seed plan needs a SHA-256 hex invite token hash");
  }

  const workspace: SeedWorkspaceRow = {
    id: parseWorkspaceId(input.ids.newId()),
    name: DEMO_WORKSPACE_NAME,
    defaultJurisdiction: DEMO_JURISDICTION,
    plan: DEMO_PLAN,
    createdAt: input.now,
  };

  const members: SeedMemberRow[] = [];
  const users: SeedUserRow[] = [];
  let hashIndex = 0;
  for (const person of DEMO_PEOPLE) {
    const id = input.ids.newId();
    if (person.status === "active") {
      const passwordHash = input.passwordHashes[hashIndex];
      hashIndex += 1;
      if (passwordHash === undefined) {
        throw new Error("The seed plan needs one password hash per active person");
      }
      members.push({
        id,
        name: person.name,
        email: person.email,
        role: person.role,
        status: "active",
        inviteTokenHash: null,
        inviteExpiresAt: null,
        lastActiveAt: input.now,
        createdAt: input.now,
      });
      users.push({
        id,
        email: person.email,
        name: person.name,
        passwordHash,
        createdAt: input.now,
      });
    } else {
      members.push({
        id,
        name: person.email,
        email: person.email,
        role: person.role,
        status: "invited",
        inviteTokenHash: input.inviteTokenHash,
        inviteExpiresAt: new Date(input.now.getTime() + INVITE_LIFETIME_MS),
        lastActiveAt: null,
        createdAt: input.now,
      });
    }
  }
  return { workspace, members, users };
}
