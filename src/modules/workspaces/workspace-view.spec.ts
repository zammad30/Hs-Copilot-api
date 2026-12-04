import { PlanCatalog } from "../plans/plan-catalog.js";
import { buildWorkspaceView } from "./workspace-view.js";
import { workspaceLimitsSchema, workspaceResponseSchema } from "./workspaces.schemas.js";

const catalog = new PlanCatalog();
const COUNTS = { classificationsUsed: 12, batchUploadsUsed: 2 };

function view(plan: "free" | "solo" | "team", now: string, seatsUsed = 1) {
  return buildWorkspaceView({
    workspace: { id: "w-1", name: "Acme", defaultJurisdiction: "UK_UKGT", plan },
    limits: catalog.get(plan).limits,
    counts: COUNTS,
    seatsUsed,
    now: new Date(now),
  });
}

describe("buildWorkspaceView", () => {
  it("builds the free workspace without a periodEnd", () => {
    expect(view("free", "2026-06-15T10:00:00.000Z")).toEqual({
      id: "w-1",
      name: "Acme",
      defaultJurisdiction: "UK_UKGT",
      plan: "free",
      limits: catalog.get("free").limits,
      usage: { classificationsUsed: 12, batchUploadsUsed: 2, seatsUsed: 1 },
    });
  });

  it.each(["solo", "team"] as const)(
    "builds the %s workspace with the first instant of the next UTC month",
    (plan) => {
      const result = view(plan, "2026-06-15T10:00:00.000Z", 3);
      expect(result.plan).toBe(plan);
      expect(result.limits).toEqual(catalog.get(plan).limits);
      expect(result.usage).toEqual({
        classificationsUsed: 12,
        batchUploadsUsed: 2,
        seatsUsed: 3,
        periodEnd: "2026-07-01T00:00:00.000Z",
      });
    },
  );

  it("has the key periodEnd only for monthly plans", () => {
    expect("periodEnd" in view("free", "2026-06-15T00:00:00.000Z").usage).toBe(false);
    expect("periodEnd" in view("solo", "2026-06-15T00:00:00.000Z").usage).toBe(true);
    expect("periodEnd" in view("team", "2026-06-15T00:00:00.000Z").usage).toBe(true);
  });

  it("rolls the year over from December to January", () => {
    expect(view("team", "2026-12-31T23:59:59.999Z").usage.periodEnd).toBe(
      "2027-01-01T00:00:00.000Z",
    );
    expect(view("team", "2027-01-01T00:00:00.000Z").usage.periodEnd).toBe(
      "2027-02-01T00:00:00.000Z",
    );
  });

  it("shows used above the limit after a downgrade, without clamping", () => {
    const result = buildWorkspaceView({
      workspace: { id: "w-1", name: "Acme", defaultJurisdiction: "US_HTS", plan: "free" },
      limits: catalog.get("free").limits,
      counts: { classificationsUsed: 40, batchUploadsUsed: 0 },
      seatsUsed: 5,
      now: new Date("2026-06-15T00:00:00.000Z"),
    });
    expect(result.limits.classifications.limit).toBe(5);
    expect(result.usage.classificationsUsed).toBe(40);
    expect(result.usage.seatsUsed).toBe(5);
  });

  it("passes the strict response schema for every plan", () => {
    for (const plan of ["free", "solo", "team"] as const) {
      expect(() =>
        workspaceResponseSchema.parse(view(plan, "2026-06-15T00:00:00.000Z")),
      ).not.toThrow();
    }
  });
});

describe("workspace response schema", () => {
  it("accepts the limits of every catalog plan, so it cannot drift from the plans module", () => {
    for (const plan of catalog.list()) {
      expect(workspaceLimitsSchema.safeParse(plan.limits).success).toBe(true);
    }
  });

  it("refuses an extra field and a periodEnd that is not an ISO instant", () => {
    const good = view("team", "2026-06-15T00:00:00.000Z");
    expect(workspaceResponseSchema.safeParse({ ...good, extra: 1 }).success).toBe(false);
    expect(
      workspaceResponseSchema.safeParse({
        ...good,
        usage: { ...good.usage, periodEnd: "2026-07-01" },
      }).success,
    ).toBe(false);
  });
});
