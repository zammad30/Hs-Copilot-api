import { PlanLimitReachedError } from "../../common/errors/app-error.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import type { IdGenerator } from "../../common/ids/id-generator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Clock } from "../../common/time/clock.js";
import type { Database } from "../../database/database.tokens.js";
import { openTransaction } from "../../database/transaction.js";
import type { TransactionRunner } from "../../database/transaction-runner.js";
import type { ClassificationBatchRowsService } from "../classifications/classification-batch-rows.service.js";
import type { ClassificationsCollectionService } from "../classifications/classifications-collection.service.js";
import type { UsageService } from "../workspaces/usage.service.js";
import type { UploadedCsvFile } from "./batch-upload.js";
import type { BatchRow } from "./batches.repository.js";
import type { BatchRepository } from "./batches.repository.js";
import { BatchesService } from "./batches.service.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NOW = new Date("2026-03-01T12:00:00.000Z");
const ID = "00000000-0000-4000-8000-0000000000aa";
const USER = {
  userId: "u",
  workspaceId: WORKSPACE_ID,
  name: "Jordan",
} as unknown as AuthenticatedUser;
const INPUT = { mapping: { description: "Description" }, jurisdiction: "US_HTS" } as const;

const BATCH: BatchRow = {
  id: ID,
  filename: "a.csv",
  jurisdiction: "US_HTS",
  total: 3,
  classified: 0,
  failed: 0,
  isPaused: false,
  startedAt: NOW,
};

function file(text: string): UploadedCsvFile {
  const buffer = Buffer.from(text);
  return { originalname: "dir/items.csv", mimetype: "text/csv", size: buffer.length, buffer };
}

function harness(options: { batch?: BatchRow | undefined; maxRows?: number } = {}) {
  const tx = openTransaction({} as Database);
  const events: string[] = [];
  const repository = {
    insert: vi.fn(() => {
      events.push("batch");
      return Promise.resolve();
    }),
    findById: vi.fn().mockResolvedValue("batch" in options ? options.batch : BATCH),
    lock: vi.fn().mockResolvedValue("batch" in options ? options.batch : BATCH),
    setPaused: vi.fn().mockResolvedValue(undefined),
    deleteEmpty: vi.fn().mockResolvedValue(0),
  };
  const usage = {
    assertBatchUploadAllowed: vi
      .fn()
      .mockResolvedValue({ uploadsPerMonth: 10, maxRows: options.maxRows ?? 500 }),
    consumeBatch: vi.fn(() => {
      events.push("usage");
      return Promise.resolve();
    }),
  };
  const rows = {
    createPending: vi.fn(() => {
      events.push("rows");
      return Promise.resolve();
    }),
    approveBatchRows: vi.fn().mockResolvedValue({ approved: 2, skipped: 1 }),
  };
  let counter = 0;
  const service = new BatchesService(
    repository as unknown as BatchRepository,
    {
      run: vi.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)),
    } as unknown as TransactionRunner,
    { now: () => NOW } as unknown as Clock,
    {
      newId: () => `00000000-0000-4000-8000-${String((counter += 1)).padStart(12, "0")}`,
    } as unknown as IdGenerator,
    usage as unknown as UsageService,
    rows as unknown as ClassificationBatchRowsService,
    {} as unknown as ClassificationsCollectionService,
  );
  return { service, repository, usage, rows, events, tx };
}

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("BatchesService.create", () => {
  it("writes the batch, the rows and the usage last, in one transaction, and asks for processing", async () => {
    const h = harness();
    const outcome = await h.service.create(USER, file("Description\na\nb\n"), INPUT);
    expect(h.events).toEqual(["batch", "rows", "usage"]);
    expect(outcome.shouldProcess).toBe(true);
    expect(outcome.body).toMatchObject({
      total: 2,
      classified: 0,
      failed: 0,
      status: "processing",
      filename: "items.csv",
    });
    expect(h.usage.consumeBatch).toHaveBeenCalledWith(WORKSPACE_ID, 2, NOW, h.tx);
  });

  it("is 422 for a missing file before any plan check", async () => {
    const h = harness();
    expect(await errorOf(h.service.create(USER, undefined, INPUT))).toMatchObject({
      status: 422,
      details: { issues: [{ path: "file", message: "File is required" }] },
    });
    expect(h.usage.assertBatchUploadAllowed).not.toHaveBeenCalled();
  });

  it("checks the plan (feature, batch_uploads) before it parses, so a refusal does not read the file", async () => {
    const h = harness();
    h.usage.assertBatchUploadAllowed.mockRejectedValue(new PlanLimitReachedError("feature", 0, 0));
    expect(await errorOf(h.service.create(USER, file('"broken'), INPUT))).toMatchObject({
      status: 403,
      details: { reason: "feature" },
    });
    expect(h.events).toEqual([]);
  });

  it("is 422 invalid_csv with the issues and writes nothing", async () => {
    const h = harness();
    const error = await errorOf(h.service.create(USER, file("Description,Other\n ,1\n"), INPUT));
    expect(error).toMatchObject({
      status: 422,
      code: "invalid_csv",
      details: { issues: [{ row: 2, message: "Description is empty" }] },
    });
    expect(h.events).toEqual([]);
  });

  it("is 403 batch_rows over the plan's maxRows and for a file over 500 rows, before any write", async () => {
    const small = harness({ maxRows: 2 });
    expect(
      await errorOf(small.service.create(USER, file("Description\na\nb\nc\n"), INPUT)),
    ).toMatchObject({
      status: 403,
      details: { reason: "batch_rows", limit: 2, used: 3 },
    });
    const big = harness();
    const text = `Description\n${"a\n".repeat(600)}`;
    expect(await errorOf(big.service.create(USER, file(text), INPUT))).toMatchObject({
      details: { reason: "batch_rows", limit: 500, used: 501 },
    });
    expect(small.events).toEqual([]);
    expect(big.events).toEqual([]);
  });

  it("lets a refusal of the usage reach the caller (the transaction rolls back)", async () => {
    const h = harness();
    h.usage.consumeBatch.mockRejectedValue(new PlanLimitReachedError("classifications", 5, 5));
    expect(await errorOf(h.service.create(USER, file("Description\na\n"), INPUT))).toMatchObject({
      details: { reason: "classifications" },
    });
  });
});

describe("BatchesService reads", () => {
  it("is 404 for a malformed id without a query, and for a missing batch", async () => {
    const h = harness({ batch: undefined });
    expect(await errorOf(h.service.get(USER, "nope"))).toMatchObject({ status: 404 });
    expect(h.repository.findById).not.toHaveBeenCalled();
    expect(await errorOf(h.service.get(USER, ID))).toMatchObject({ status: 404 });
  });

  it.each([
    [{ ...BATCH }, true],
    [{ ...BATCH, isPaused: true }, false],
    [{ ...BATCH, classified: 3 }, false],
  ])("asks for processing only when the batch is processing: %j", async (batch, expected) => {
    const h = harness({ batch });
    expect((await h.service.get(USER, ID)).shouldProcess).toBe(expected);
  });
});

describe("BatchesService.setPaused", () => {
  it("pauses a running batch, writes once, and asks for no processing", async () => {
    const h = harness();
    const outcome = await h.service.setPaused(USER, ID, true);
    expect(h.repository.setPaused).toHaveBeenCalledWith(WORKSPACE_ID, ID, true, NOW, h.tx);
    expect(outcome).toMatchObject({ body: { status: "paused" }, shouldProcess: false });
  });

  it("resumes a paused batch and asks for processing", async () => {
    const h = harness({ batch: { ...BATCH, isPaused: true } });
    const outcome = await h.service.setPaused(USER, ID, false);
    expect(outcome).toMatchObject({ body: { status: "processing" }, shouldProcess: true });
  });

  it("writes nothing when the batch is already in the asked state", async () => {
    const h = harness();
    await h.service.setPaused(USER, ID, false);
    expect(h.repository.setPaused).not.toHaveBeenCalled();
  });

  it("is 409 invalid_state on a complete batch and 404 for a missing one", async () => {
    const complete = harness({ batch: { ...BATCH, classified: 2, failed: 1 } });
    expect(await errorOf(complete.service.setPaused(USER, ID, true))).toMatchObject({
      status: 409,
      code: "invalid_state",
    });
    const missing = harness({ batch: undefined });
    expect(await errorOf(missing.service.setPaused(USER, ID, true))).toMatchObject({ status: 404 });
  });
});

describe("BatchesService.bulkApprove and cleanupEmptyIfDue", () => {
  it("looks the batch up first (404) and returns the counts", async () => {
    const missing = harness({ batch: undefined });
    expect(await errorOf(missing.service.bulkApprove(USER, ID, 80))).toMatchObject({ status: 404 });
    expect(missing.rows.approveBatchRows).not.toHaveBeenCalled();
    const h = harness();
    expect(await h.service.bulkApprove(USER, ID, 80)).toEqual({ approved: 2, skipped: 1 });
    expect(h.rows.approveBatchRows).toHaveBeenCalledWith(USER, ID, 80, NOW, h.tx);
  });

  it("cleans at most once a minute, and never throws", async () => {
    const h = harness();
    await h.service.cleanupEmptyIfDue(WORKSPACE_ID);
    await h.service.cleanupEmptyIfDue(WORKSPACE_ID);
    expect(h.repository.deleteEmpty).toHaveBeenCalledTimes(1);

    const failing = harness();
    failing.repository.deleteEmpty.mockRejectedValue(new Error("select * from secrets"));
    await expect(failing.service.cleanupEmptyIfDue(WORKSPACE_ID)).resolves.toBeUndefined();
  });
});
