import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Clock } from "../../common/time/clock.js";
import type { Database } from "../../database/database.tokens.js";
import { openTransaction } from "../../database/transaction.js";
import type { TransactionRunner } from "../../database/transaction-runner.js";
import type { ClassificationEngine } from "../agent-runs/classification-engine.js";
import type { ClassificationBatchRowsService } from "../classifications/classification-batch-rows.service.js";
import { BATCH_CHUNK_SIZE, BATCH_MAX_CHUNKS, BatchProcessor } from "./batch-processor.js";
import type { BatchRepository, BatchRow } from "./batches.repository.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NOW = new Date("2026-03-01T12:00:00.000Z");
const ID = "00000000-0000-4000-8000-0000000000aa";
const BATCH: BatchRow = {
  id: ID,
  filename: "a.csv",
  jurisdiction: "US_HTS",
  total: 100,
  classified: 0,
  failed: 0,
  isPaused: false,
  startedAt: NOW,
};
const RESULT = {
  suggestedCode: "8518300000",
  confidence: 88.5,
  candidates: [],
  evidence: [],
  model: { version: "stub-1", isSample: true },
  steps: [],
};

function row(index: number) {
  return {
    id: `r${index}`,
    description: `d${index}`,
    material: index % 2 === 0 ? "steel" : null,
    jurisdiction: "US_HTS" as const,
  };
}

function harness(options: { batch?: BatchRow | undefined; pending?: number[] } = {}) {
  const tx = openTransaction({} as Database);
  const queue = [...(options.pending ?? [2])];
  const repository = {
    lock: vi.fn().mockResolvedValue("batch" in options ? options.batch : BATCH),
    addClassified: vi.fn().mockResolvedValue(undefined),
  };
  const rows = {
    claimPending: vi.fn(() =>
      Promise.resolve(Array.from({ length: queue.shift() ?? 0 }, (_, i) => row(i))),
    ),
    complete: vi.fn().mockResolvedValue(undefined),
  };
  const engine = { classify: vi.fn().mockResolvedValue(RESULT) };
  const processor = new BatchProcessor(
    repository as unknown as BatchRepository,
    {
      run: vi.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)),
    } as unknown as TransactionRunner,
    { now: () => NOW } as unknown as Clock,
    engine as unknown as ClassificationEngine,
    rows as unknown as ClassificationBatchRowsService,
  );
  return { processor, repository, rows, engine, tx };
}

describe("BatchProcessor.processChunk", () => {
  it("takes the batch row with SKIP LOCKED, claims a chunk, completes each row and adds them to classified", async () => {
    const h = harness({ pending: [3] });
    expect(await h.processor.processChunk(WORKSPACE_ID, ID)).toBe(3);
    expect(h.repository.lock).toHaveBeenCalledWith(WORKSPACE_ID, ID, { skipLocked: true }, h.tx);
    expect(h.rows.claimPending).toHaveBeenCalledWith(WORKSPACE_ID, ID, BATCH_CHUNK_SIZE, NOW, h.tx);
    expect(h.rows.complete).toHaveBeenCalledTimes(3);
    expect(h.repository.addClassified).toHaveBeenCalledWith(WORKSPACE_ID, ID, 3, NOW, h.tx);
    expect(h.engine.classify).toHaveBeenCalledWith({
      description: "d0",
      attributes: { material: "steel" },
      jurisdiction: "US_HTS",
    });
    expect(h.engine.classify).toHaveBeenCalledWith({
      description: "d1",
      attributes: {},
      jurisdiction: "US_HTS",
    });
  });

  it.each([
    ["a batch another caller holds (or a missing one)", undefined],
    ["a paused batch", { ...BATCH, isPaused: true }],
    ["a complete batch", { ...BATCH, classified: 90, failed: 10 }],
  ])("does nothing for %s", async (_name, batch) => {
    const h = harness({ batch });
    expect(await h.processor.processChunk(WORKSPACE_ID, ID)).toBe(0);
    expect(h.rows.claimPending).not.toHaveBeenCalled();
  });

  it("writes nothing when no row is pending", async () => {
    const h = harness({ pending: [0] });
    expect(await h.processor.processChunk(WORKSPACE_ID, ID)).toBe(0);
    expect(h.repository.addClassified).not.toHaveBeenCalled();
  });
});

describe("BatchProcessor.run", () => {
  it("runs chunks until one finds nothing", async () => {
    const h = harness({ pending: [25, 25, 4, 0] });
    await h.processor.run(WORKSPACE_ID, ID);
    expect(h.rows.claimPending).toHaveBeenCalledTimes(4);
  });

  it("stops at the chunk limit, the next poll continues", async () => {
    const h = harness({ pending: Array.from({ length: BATCH_MAX_CHUNKS + 5 }, () => 1) });
    await h.processor.run(WORKSPACE_ID, ID);
    expect(h.rows.claimPending).toHaveBeenCalledTimes(BATCH_MAX_CHUNKS);
  });

  it("runs one loop per batch at a time", async () => {
    const h = harness({ pending: [1, 0] });
    await Promise.all([h.processor.run(WORKSPACE_ID, ID), h.processor.run(WORKSPACE_ID, ID)]);
    expect(h.rows.claimPending).toHaveBeenCalledTimes(2);
  });

  it("never rejects: a failure is swallowed and the batch can be run again", async () => {
    const h = harness({ pending: [1, 1, 0] });
    h.engine.classify.mockRejectedValueOnce(
      Object.assign(new Error("select 1"), { code: "XX000" }),
    );
    await expect(h.processor.run(WORKSPACE_ID, ID)).resolves.toBeUndefined();
    await h.processor.run(WORKSPACE_ID, ID);
    expect(h.rows.complete).toHaveBeenCalledTimes(1);
  });
});
