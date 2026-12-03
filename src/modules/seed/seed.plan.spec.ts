import { IdGenerator } from "../../common/ids/id-generator.js";
import { isUuidV4 } from "../../common/ids/uuid.js";
import { hashToken } from "../../common/tokens/opaque-token.js";
import { INVITE_LIFETIME_MS } from "../members/members.service.js";
import {
  DEMO_ACTIVE_COUNT,
  DEMO_EMAILS,
  DEMO_PEOPLE,
  DEMO_WORKSPACE_NAME,
  buildSeedPlan,
} from "./seed.plan.js";

const NOW = new Date("2026-03-01T12:00:00.000Z");
const INVITE_HASH = hashToken("a token that is thrown away");
const HASHES = ["$scrypt$one", "$scrypt$two", "$scrypt$three", "$scrypt$four"];

function fixedIds() {
  let counter = 0;
  return {
    newId: () => {
      counter += 1;
      return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
    },
  };
}

function plan() {
  return buildSeedPlan({
    now: NOW,
    ids: fixedIds(),
    passwordHashes: HASHES,
    inviteTokenHash: INVITE_HASH,
  });
}

describe("the demo people", () => {
  it("are 4 active people and 1 invited person, with .test emails", () => {
    expect(DEMO_PEOPLE).toHaveLength(5);
    expect(DEMO_ACTIVE_COUNT).toBe(4);
    expect(DEMO_EMAILS).toEqual([
      "alex.morgan@hs-copilot.test",
      "mina.patel@hs-copilot.test",
      "jordan.lee@hs-copilot.test",
      "sam.rivera@hs-copilot.test",
      "taylor.kim@hs-copilot.test",
    ]);
  });
});

describe("buildSeedPlan", () => {
  it("plans the workspace: name, plan team, destination US_HTS, the time given", () => {
    expect(plan().workspace).toEqual({
      id: "00000000-0000-4000-8000-000000000001",
      name: DEMO_WORKSPACE_NAME,
      defaultJurisdiction: "US_HTS",
      plan: "team",
      createdAt: NOW,
    });
    expect(DEMO_WORKSPACE_NAME).toBe("Demo workspace");
  });

  it("plans the members with the roles, statuses and times of the demo", () => {
    expect(plan().members).toEqual([
      {
        id: "00000000-0000-4000-8000-000000000002",
        name: "Alex Morgan",
        email: "alex.morgan@hs-copilot.test",
        role: "admin",
        status: "active",
        inviteTokenHash: null,
        inviteExpiresAt: null,
        lastActiveAt: NOW,
        createdAt: NOW,
      },
      {
        id: "00000000-0000-4000-8000-000000000003",
        name: "Mina Patel",
        email: "mina.patel@hs-copilot.test",
        role: "reviewer",
        status: "active",
        inviteTokenHash: null,
        inviteExpiresAt: null,
        lastActiveAt: NOW,
        createdAt: NOW,
      },
      {
        id: "00000000-0000-4000-8000-000000000004",
        name: "Jordan Lee",
        email: "jordan.lee@hs-copilot.test",
        role: "analyst",
        status: "active",
        inviteTokenHash: null,
        inviteExpiresAt: null,
        lastActiveAt: NOW,
        createdAt: NOW,
      },
      {
        id: "00000000-0000-4000-8000-000000000005",
        name: "Sam Rivera",
        email: "sam.rivera@hs-copilot.test",
        role: "admin",
        status: "active",
        inviteTokenHash: null,
        inviteExpiresAt: null,
        lastActiveAt: NOW,
        createdAt: NOW,
      },
      {
        id: "00000000-0000-4000-8000-000000000006",
        name: "taylor.kim@hs-copilot.test",
        email: "taylor.kim@hs-copilot.test",
        role: "analyst",
        status: "invited",
        inviteTokenHash: INVITE_HASH,
        inviteExpiresAt: new Date(NOW.getTime() + INVITE_LIFETIME_MS),
        lastActiveAt: null,
        createdAt: NOW,
      },
    ]);
  });

  it("gives the invited member a name equal to the email and a 7 day expiry", () => {
    const invited = plan().members.find((member) => member.status === "invited");
    expect(invited?.name).toBe(invited?.email);
    expect(invited?.inviteExpiresAt?.getTime()).toBe(NOW.getTime() + 7 * 24 * 3600 * 1000);
  });

  it("satisfies the shape of the members_invite_state CHECK for every member", () => {
    for (const member of plan().members) {
      if (member.status === "invited") {
        expect(member.inviteTokenHash).toMatch(/^[0-9a-f]{64}$/);
        expect(member.inviteExpiresAt).not.toBeNull();
        expect(member.lastActiveAt).toBeNull();
      } else {
        expect(member.inviteTokenHash).toBeNull();
        expect(member.inviteExpiresAt).toBeNull();
      }
    }
  });

  it("plans a user for each active member only, with the member id and email", () => {
    const { members, users } = plan();
    const active = members.filter((member) => member.status === "active");
    expect(users.map((user) => user.id)).toEqual(active.map((member) => member.id));
    expect(users.map((user) => user.email)).toEqual(active.map((member) => member.email));
    expect(users.map((user) => user.name)).toEqual(active.map((member) => member.name));
    expect(users.every((user) => user.createdAt === NOW)).toBe(true);
    expect(users.find((user) => user.email === "taylor.kim@hs-copilot.test")).toBeUndefined();
  });

  it("gives each user its own password hash, in order", () => {
    expect(plan().users.map((user) => user.passwordHash)).toEqual(HASHES);
  });

  it("makes unique ids, workspace first, with the generator it is given", () => {
    const { workspace, members } = buildSeedPlan({
      now: NOW,
      ids: new IdGenerator(),
      passwordHashes: HASHES,
      inviteTokenHash: INVITE_HASH,
    });
    const ids = [workspace.id, ...members.map((member) => member.id)];
    expect(new Set(ids).size).toBe(6);
    expect(ids.every((id) => isUuidV4(id))).toBe(true);
  });

  it("does not read the clock or change its input", () => {
    const now = new Date(NOW);
    const hashes = [...HASHES];
    buildSeedPlan({ now, ids: fixedIds(), passwordHashes: hashes, inviteTokenHash: INVITE_HASH });
    expect(now.getTime()).toBe(NOW.getTime());
    expect(hashes).toEqual(HASHES);
  });

  it.each([[0], [3], [5]])("refuses %s password hashes", (count) => {
    expect(() =>
      buildSeedPlan({
        now: NOW,
        ids: fixedIds(),
        passwordHashes: Array.from({ length: count }, () => "$scrypt$x"),
        inviteTokenHash: INVITE_HASH,
      }),
    ).toThrow(/one password hash per active person/);
  });

  it.each(["", "abc", "A".repeat(64), "g".repeat(64), "a".repeat(63)])(
    "refuses an invite token hash that is not 64 lowercase hex characters",
    (inviteTokenHash) => {
      expect(() =>
        buildSeedPlan({ now: NOW, ids: fixedIds(), passwordHashes: HASHES, inviteTokenHash }),
      ).toThrow(/SHA-256/);
    },
  );
});
