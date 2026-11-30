import { Semaphore } from "./semaphore.js";

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
}

describe("Semaphore", () => {
  it("rejects a limit below 1 or a fraction", () => {
    expect(() => new Semaphore(0)).toThrow(RangeError);
    expect(() => new Semaphore(1.5)).toThrow(RangeError);
  });

  it("never runs more than the limit at once", async () => {
    const semaphore = new Semaphore(2);
    const gates = Array.from({ length: 5 }, deferred);
    let active = 0;
    let maxActive = 0;
    const runs = gates.map((gate) =>
      semaphore.run(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await gate.promise;
        active -= 1;
      }),
    );
    await flush();
    expect(active).toBe(2);
    for (const gate of gates) {
      gate.resolve();
      await flush();
    }
    await Promise.all(runs);
    expect(maxActive).toBe(2);
  });

  it("starts waiting tasks in arrival order", async () => {
    const semaphore = new Semaphore(1);
    const gates = Array.from({ length: 4 }, deferred);
    const started: number[] = [];
    const runs = gates.map((gate, index) =>
      semaphore.run(async () => {
        started.push(index);
        await gate.promise;
      }),
    );
    for (const gate of gates) {
      await flush();
      gate.resolve();
    }
    await Promise.all(runs);
    expect(started).toEqual([0, 1, 2, 3]);
  });

  it("frees the slot when a task rejects", async () => {
    const semaphore = new Semaphore(1);
    const failing = semaphore.run(() => Promise.reject(new Error("boom")));
    await expect(failing).rejects.toThrow("boom");
    await expect(semaphore.run(() => Promise.resolve("ok"))).resolves.toBe("ok");
  });

  it("frees the slot when a task throws before it returns a promise", async () => {
    const semaphore = new Semaphore(1);
    const failing = semaphore.run(() => {
      throw new Error("sync boom");
    });
    await expect(failing).rejects.toThrow("sync boom");
    await expect(semaphore.run(() => Promise.resolve("ok"))).resolves.toBe("ok");
  });

  it("passes a freed slot to a waiter even when the first task rejects", async () => {
    const semaphore = new Semaphore(1);
    const gate = deferred();
    const first = semaphore.run(() => gate.promise);
    const second = semaphore.run(() => Promise.resolve("second"));
    gate.reject(new Error("first failed"));
    await expect(first).rejects.toThrow("first failed");
    await expect(second).resolves.toBe("second");
  });
});
