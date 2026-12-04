import { SEED_REFUSAL_MESSAGES } from "../../config/seed-guard.js";
import type { SeedRefusalReason } from "../../config/seed-guard.js";
import {
  formatAlreadySeeded,
  formatCloseFailure,
  formatConfigProblems,
  formatFailure,
  formatPartial,
  formatRefusal,
  formatSeeded,
  formatTargetLine,
  formatToppedUp,
} from "./seed.output.js";

const DESCRIPTION = "localhost:5433/hs_copilot_dev (NODE_ENV=development)";
const SENTINELS = ["Demo-Passw0rd!", "s3cretpass", "$scrypt$", "postgresql://"];
const REASONS: SeedRefusalReason[] = ["test_env", "pooled_host", "test_database"];

function everyOutput(): string[] {
  return [
    formatTargetLine(DESCRIPTION),
    formatSeeded(DESCRIPTION),
    formatToppedUp(DESCRIPTION),
    formatAlreadySeeded(DESCRIPTION),
    formatPartial(),
    ...REASONS.map((reason) => formatRefusal(reason)),
    formatConfigProblems([{ variable: "SEED_PASSWORD", message: "is required" }]),
    formatFailure("42P01"),
    formatFailure("23505"),
    formatFailure(undefined),
    formatCloseFailure(),
  ];
}

describe("seed output", () => {
  it("prints the target line", () => {
    expect(formatTargetLine(DESCRIPTION)).toBe(`db:seed target: ${DESCRIPTION}\n`);
  });

  it("describes a seeded workspace with every person and no secret", () => {
    expect(formatSeeded(DESCRIPTION)).toBe(
      [
        `Seeded the demo workspace "Demo workspace" (plan team) on ${DESCRIPTION}.`,
        "  Alex Morgan <alex.morgan@hs-copilot.test> admin, active",
        "  Mina Patel <mina.patel@hs-copilot.test> reviewer, active",
        "  Jordan Lee <jordan.lee@hs-copilot.test> analyst, active",
        "  Sam Rivera <sam.rivera@hs-copilot.test> admin, active",
        "  Taylor Kim <taylor.kim@hs-copilot.test> analyst, invited (no token is shown, an admin can resend the invite)",
        "Every active user has the password from SEED_PASSWORD. It is not shown.",
        "Added 8 sample classifications (sample data, not real tariff codes) and the matching usage.",
        "",
      ].join("\n"),
    );
  });

  it("says only the samples were added when the demo existed without them", () => {
    expect(formatToppedUp(DESCRIPTION)).toBe(
      [
        `The demo workspace "Demo workspace" already exists on ${DESCRIPTION}. Its members were not changed.`,
        "Added 8 sample classifications (sample data, not real tariff codes) and the matching usage.",
        "",
      ].join("\n"),
    );
  });

  it("says nothing was changed when the data already exists", () => {
    expect(formatAlreadySeeded(DESCRIPTION)).toBe(
      `The demo data already exists on ${DESCRIPTION}, with sample classifications. Nothing was changed.\n`,
    );
  });

  it("explains a partial state and says nothing was changed", () => {
    const text = formatPartial();
    expect(text).toContain("Refusing to seed");
    expect(text).toContain("Nothing was changed");
  });

  it.each(REASONS)("prints the fixed text of the refusal %s", (reason) => {
    expect(formatRefusal(reason)).toBe(`db:seed refused: ${SEED_REFUSAL_MESSAGES[reason]}\n`);
  });

  it("lists config problems by variable and rule text", () => {
    expect(
      formatConfigProblems([
        { variable: "SEED_PASSWORD", message: "is required" },
        { variable: "DATABASE_DIRECT_URL", message: "is required" },
      ]),
    ).toBe(
      [
        "db:seed refused: invalid environment configuration:",
        "  - SEED_PASSWORD: is required",
        "  - DATABASE_DIRECT_URL: is required",
        "",
      ].join("\n"),
    );
  });

  describe("formatFailure", () => {
    it("prints a database code and the migrate hint for a missing table", () => {
      expect(formatFailure("23505")).toBe("Seeding failed (code 23505). Nothing was written.\n");
      expect(formatFailure("42P01")).toBe(
        "Seeding failed (code 42P01). Nothing was written.\nRun npm run db:migrate first.\n",
      );
    });

    it("prints a system error code such as ECONNREFUSED", () => {
      expect(formatFailure("ECONNREFUSED")).toContain("(code ECONNREFUSED)");
    });

    it("prints none without a code", () => {
      expect(formatFailure(undefined)).toBe("Seeding failed (code none). Nothing was written.\n");
    });

    it.each([
      "password=hunter2",
      "connect to postgresql://u:s3cretpass@host/db",
      "a".repeat(17),
      "",
      "42P01\nRun it",
      "co de",
    ])("prints none for a value that is not a plain code: %j", (value) => {
      const text = formatFailure(value);
      expect(text).toBe("Seeding failed (code none). Nothing was written.\n");
    });
  });

  it("never contains a password, a connection URL or a hash", () => {
    for (const text of everyOutput()) {
      for (const sentinel of SENTINELS) {
        expect(text).not.toContain(sentinel);
      }
    }
  });

  it("has no function that takes an error or a secret, so nothing else can get in", () => {
    const failure = formatFailure("password=hunter2 s3cretpass");
    expect(failure).not.toContain("hunter2");
    expect(failure).not.toContain("s3cretpass");
  });

  it("uses no long dash", () => {
    const dashes = [String.fromCharCode(0x2014), String.fromCharCode(0x2013)];
    for (const text of everyOutput()) {
      for (const dash of dashes) {
        expect(text).not.toContain(dash);
      }
    }
  });
});
