import { checkImportCode } from "../../common/hs-code/hs-code.js";
import { DEMO_PEOPLE } from "./seed.plan.js";
import { SAMPLE_COUNT, SAMPLE_SPECS, buildSampleRecords } from "./seed.samples.js";
import type { SampleResult } from "./seed.samples.js";

const NOW = new Date("2026-03-01T12:00:00.000Z");

function results(): SampleResult[] {
  return SAMPLE_SPECS.map((spec) => ({
    suggestedCode: spec.jurisdiction === "TR_GTIP" ? "851713000000" : "8517130000",
    confidence: 88.5,
    candidates: [],
    evidence: [],
    model: { version: "stub-1", isSample: true },
    steps: [],
  }));
}

function build() {
  let counter = 0;
  return buildSampleRecords({
    now: NOW,
    ids: {
      newId: () => {
        counter += 1;
        return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
      },
    },
    results: results(),
    pathFor: (_jurisdiction, digits) => [
      { level: "national", code: digits, title: "x", isSample: true },
    ],
  });
}

describe("buildSampleRecords", () => {
  it("makes one record per spec with a run and unique ids", () => {
    const records = build();
    expect(records).toHaveLength(SAMPLE_COUNT);
    const ids = records.flatMap((record) => [
      record.classification.id,
      record.run.id,
      ...record.auditEntries.map((entry) => entry.id),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const record of records) {
      expect(record.run.classificationId).toBe(record.classification.id);
      expect(
        record.auditEntries.every((entry) => entry.classificationId === record.classification.id),
      ).toBe(true);
    }
  });

  it("covers all four statuses, one override, one pending record and one undo", () => {
    const records = build().map((record) => record.classification);
    expect(new Set(records.map((record) => record.status))).toEqual(
      new Set(["approved", "rejected", "needs_review", "pending"]),
    );
    expect(records.filter((record) => record.overridden)).toHaveLength(1);
    expect(records.filter((record) => record.status === "pending")).toHaveLength(1);
    expect(
      build().filter((record) => record.auditEntries.some((entry) => entry.action === "undone")),
    ).toHaveLength(1);
  });

  it("keeps the model marked as sample and the codes valid for the destination", () => {
    for (const { classification } of build()) {
      expect(classification.model.isSample).toBe(true);
      for (const code of [classification.suggestedCode, classification.finalCode]) {
        if (code !== null) {
          expect(checkImportCode(classification.jurisdiction, code).isValid).toBe(true);
        }
      }
    }
  });

  it("writes dates in the past, in order, and the actors are demo people or the agent", () => {
    const names = [...DEMO_PEOPLE.map((person) => person.name), "AI agent"];
    for (const record of build()) {
      const { classification, auditEntries } = record;
      expect(classification.createdAt.getTime()).toBeLessThan(NOW.getTime());
      expect(classification.updatedAt.getTime()).toBeLessThanOrEqual(NOW.getTime());
      const times = auditEntries.map((entry) => entry.at.getTime());
      expect([...times].sort((a, b) => a - b)).toEqual(times);
      expect(times.at(-1)).toBe(classification.updatedAt.getTime());
      expect(auditEntries[0]?.action).toBe("created");
      expect(auditEntries[1]?.action).toBe("research_completed");
      for (const entry of auditEntries) {
        expect(names).toContain(entry.actor);
      }
    }
  });

  it("keeps a one step undo snapshot only where a decision was not undone", () => {
    for (const { classification, auditEntries } of build()) {
      const last = auditEntries.at(-1)?.action;
      const isDecided = auditEntries.length > 2;
      expect(classification.snapshot === null).toBe(!isDecided || last === "undone");
    }
  });

  it("refuses a different number of engine results", () => {
    expect(() =>
      buildSampleRecords({
        now: NOW,
        ids: { newId: () => "x" },
        results: [],
        pathFor: () => [],
      }),
    ).toThrow("one engine result per sample");
  });
});
