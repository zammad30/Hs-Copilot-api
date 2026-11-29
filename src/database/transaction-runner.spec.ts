import { EventEmitter } from "node:events";
import { Logger } from "@nestjs/common";
import type { Pool } from "pg";
import { TransactionRunner } from "./transaction-runner.js";

type QueryText = "BEGIN" | "COMMIT" | "ROLLBACK";

interface Failures {
  begin?: Error;
  commit?: Error;
  rollback?: Error;
}

// A pooled client that records its queries and can fail on chosen statements.
function createFakeClient(failures: Failures = {}) {
  const queries: string[] = [];
  const failureFor: Record<QueryText, Error | undefined> = {
    BEGIN: failures.begin,
    COMMIT: failures.commit,
    ROLLBACK: failures.rollback,
  };
  const query = vi.fn((text: QueryText) => {
    queries.push(text);
    const failure = failureFor[text];
    return failure === undefined ? Promise.resolve({ rows: [] }) : Promise.reject(failure);
  });
  const client = Object.assign(new EventEmitter(), { query, release: vi.fn() });
  return { client, queries };
}

function createRunner(client: ReturnType<typeof createFakeClient>["client"]) {
  const connect = vi.fn().mockResolvedValue(client);
  const runner = new TransactionRunner({ connect } as unknown as Pool);
  return { runner, connect };
}

function codeError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

describe("TransactionRunner (unit, fake pool)", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("begins, runs the work, commits and releases the client without discarding it", async () => {
    const { client, queries } = createFakeClient();
    const { runner } = createRunner(client);
    const result = await runner.run(() => Promise.resolve("done"));
    expect(result).toBe("done");
    expect(queries).toEqual(["BEGIN", "COMMIT"]);
    expect(client.release).toHaveBeenCalledOnce();
    expect(client.release).toHaveBeenCalledWith(false);
    expect(client.listenerCount("error")).toBe(0);
  });

  it("rolls back and rethrows the same error when the work throws", async () => {
    const { client, queries } = createFakeClient();
    const { runner } = createRunner(client);
    const failure = new Error("work failed");
    await expect(runner.run(() => Promise.reject(failure))).rejects.toBe(failure);
    expect(queries).toEqual(["BEGIN", "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledOnce();
    expect(client.release).toHaveBeenCalledWith(false);
  });

  describe("connect fails", () => {
    it("rejects with the connect error and never releases", async () => {
      const failure = codeError("no connection", "ECONNREFUSED");
      const connect = vi.fn().mockRejectedValue(failure);
      const runner = new TransactionRunner({ connect } as unknown as Pool);
      const work = vi.fn();
      await expect(runner.run(work)).rejects.toBe(failure);
      expect(work).not.toHaveBeenCalled();
    });
  });

  describe("BEGIN fails", () => {
    it("rethrows, skips the work and the rollback, and discards the client", async () => {
      const failure = codeError("begin failed", "57P01");
      const { client, queries } = createFakeClient({ begin: failure });
      const { runner } = createRunner(client);
      const work = vi.fn();
      await expect(runner.run(work)).rejects.toBe(failure);
      expect(work).not.toHaveBeenCalled();
      expect(queries).toEqual(["BEGIN"]);
      expect(client.release).toHaveBeenCalledOnce();
      expect(client.release).toHaveBeenCalledWith(true);
      expect(client.listenerCount("error")).toBe(0);
    });
  });

  describe("ROLLBACK fails", () => {
    it("rethrows the original error, logs only the code and discards the client", async () => {
      const original = new Error("work failed");
      const rollbackFailure = codeError("secret host db.internal", "ECONNRESET");
      const { client } = createFakeClient({ rollback: rollbackFailure });
      const { runner } = createRunner(client);
      await expect(runner.run(() => Promise.reject(original))).rejects.toBe(original);
      expect(client.release).toHaveBeenCalledOnce();
      expect(client.release).toHaveBeenCalledWith(true);
      expect(warnSpy).toHaveBeenCalledOnce();
      const logged = String(warnSpy.mock.calls[0]?.[0]);
      expect(logged).toContain("ECONNRESET");
      expect(logged).not.toContain("db.internal");
    });
  });

  describe("COMMIT fails", () => {
    it("tries a rollback, rethrows the commit error and keeps a healthy client", async () => {
      const failure = codeError("commit failed", "40001");
      const { client, queries } = createFakeClient({ commit: failure });
      const { runner } = createRunner(client);
      await expect(runner.run(() => Promise.resolve(1))).rejects.toBe(failure);
      expect(queries).toEqual(["BEGIN", "COMMIT", "ROLLBACK"]);
      expect(client.release).toHaveBeenCalledOnce();
      expect(client.release).toHaveBeenCalledWith(false);
    });

    it("discards the client when the rollback after it fails too", async () => {
      const failure = codeError("commit failed", "08006");
      const { client } = createFakeClient({
        commit: failure,
        rollback: codeError("rollback failed", "08006"),
      });
      const { runner } = createRunner(client);
      await expect(runner.run(() => Promise.resolve(1))).rejects.toBe(failure);
      expect(client.release).toHaveBeenCalledOnce();
      expect(client.release).toHaveBeenCalledWith(true);
    });
  });

  describe("release happens exactly once", () => {
    const cases: { name: string; failures: Failures; workFails: boolean }[] = [
      { name: "everything works", failures: {}, workFails: false },
      { name: "the work fails", failures: {}, workFails: true },
      { name: "BEGIN fails", failures: { begin: new Error("b") }, workFails: false },
      { name: "COMMIT fails", failures: { commit: new Error("c") }, workFails: false },
      {
        name: "the work and ROLLBACK fail",
        failures: { rollback: new Error("r") },
        workFails: true,
      },
      {
        name: "COMMIT and ROLLBACK fail",
        failures: { commit: new Error("c"), rollback: new Error("r") },
        workFails: false,
      },
    ];

    it.each(cases)("when $name", async ({ failures, workFails }) => {
      const { client } = createFakeClient(failures);
      const { runner } = createRunner(client);
      const work = workFails ? () => Promise.reject(new Error("w")) : () => Promise.resolve(1);
      const outcome = await runner.run(work).then(
        () => "resolved",
        () => "rejected",
      );
      expect(outcome).toBe(workFails || Object.keys(failures).length > 0 ? "rejected" : "resolved");
      expect(client.release).toHaveBeenCalledTimes(1);
      expect(client.listenerCount("error")).toBe(0);
    });
  });

  it("does not crash on a client error between queries and discards the client", async () => {
    const { client } = createFakeClient();
    const { runner } = createRunner(client);
    await runner.run(() => {
      client.emit("error", codeError("connection lost", "ECONNRESET"));
      return Promise.resolve();
    });
    expect(client.release).toHaveBeenCalledOnce();
    expect(client.release).toHaveBeenCalledWith(true);
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain("ECONNRESET");
  });

  describe("nested run", () => {
    it("throws, uses one connection, rolls back the outer work and releases once", async () => {
      const { client, queries } = createFakeClient();
      const { runner, connect } = createRunner(client);
      await expect(
        runner.run(async () => {
          await runner.run(() => Promise.resolve());
        }),
      ).rejects.toThrow("Nested transaction");
      expect(connect).toHaveBeenCalledTimes(1);
      expect(queries).toEqual(["BEGIN", "ROLLBACK"]);
      expect(client.release).toHaveBeenCalledOnce();
    });

    it("allows a new run after the first one ended", async () => {
      const { client } = createFakeClient();
      const { runner } = createRunner(client);
      await runner.run(() => Promise.resolve());
      await expect(runner.run(() => Promise.resolve())).resolves.toBeUndefined();
    });
  });
});
