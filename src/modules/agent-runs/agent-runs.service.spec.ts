import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Clock } from "../../common/time/clock.js";
import type { WorkspacesService } from "../workspaces/workspaces.service.js";
import type { AgentRunRepository } from "./agent-runs.repository.js";
import { AgentRunsService } from "./agent-runs.service.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const RUN_ID = "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11";
const NOW = new Date("2026-03-01T12:00:00.000Z");
const DAY_MS = 24 * 3600 * 1000;

const RUN = {
  id: RUN_ID,
  classificationId: "1d3c8a7e-5f55-4a0e-9f2b-3d7e6b1a4c22",
  steps: [{ id: "extract", title: "Extract product attributes", detail: "d", state: "done" }],
  question: null,
  error: null,
  createdAt: new Date(NOW.getTime() - DAY_MS),
  updatedAt: new Date(NOW.getTime() - DAY_MS),
};

function harness(run: unknown = RUN, retentionDays = 30) {
  const repository = { findById: vi.fn().mockResolvedValue(run) };
  const workspaces = {
    getPlanLimits: vi.fn().mockResolvedValue({ limits: { auditRetentionDays: retentionDays } }),
  };
  const service = new AgentRunsService(
    repository as unknown as AgentRunRepository,
    workspaces as unknown as WorkspacesService,
    { now: () => NOW } as unknown as Clock,
  );
  return { service, repository, workspaces };
}

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("AgentRunsService.get", () => {
  it("returns the AgentRun without a question or an error", async () => {
    const result = await harness().service.get(WORKSPACE_ID, RUN_ID);
    expect(result).toEqual({
      id: RUN_ID,
      classificationId: RUN.classificationId,
      steps: RUN.steps,
    });
  });

  it("includes a question and an error when the run has them", async () => {
    const question = { text: "Which?", options: [{ label: "A", hint: "a" }] };
    const error = { code: "ai_service_timeout", message: "Timed out" };
    const result = await harness({ ...RUN, question, error }).service.get(WORKSPACE_ID, RUN_ID);
    expect(result).toMatchObject({ question, error });
  });

  it.each(["", "abc", "7B0F3F3E-7A43-4C58-9F7C-0D1A5B1F2C11"])(
    "answers 404 for the malformed id %j without a query",
    async (id) => {
      const h = harness();
      expect(await errorOf(h.service.get(WORKSPACE_ID, id))).toMatchObject({ status: 404 });
      expect(h.repository.findById).not.toHaveBeenCalled();
    },
  );

  it("answers 404 for an unknown run, and reads the plan only for a run that exists", async () => {
    const h = harness();
    h.repository.findById.mockResolvedValue(undefined);
    expect(await errorOf(h.service.get(WORKSPACE_ID, RUN_ID))).toMatchObject({
      status: 404,
      code: "not_found",
    });
    expect(h.workspaces.getPlanLimits).not.toHaveBeenCalled();
  });

  it("answers 404 for an expired run, moving with the plan retention", async () => {
    const old = { ...RUN, createdAt: new Date(NOW.getTime() - 30 * DAY_MS) };
    expect(await errorOf(harness(old, 30).service.get(WORKSPACE_ID, RUN_ID))).toMatchObject({
      status: 404,
    });
    await expect(harness(old, 365).service.get(WORKSPACE_ID, RUN_ID)).resolves.toBeDefined();
  });
});
