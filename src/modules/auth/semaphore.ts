// Lets at most `limit` tasks run at once. Waiting tasks start in the order they
// arrived. A freed slot goes straight to the next waiter, so a newcomer cannot
// overtake it. The queue is unbounded on purpose (docs/deploy-checklist.md).
export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError("limit must be an integer of at least 1");
    }
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waiting.push(resolve);
    });
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next === undefined) {
      this.active -= 1;
      return;
    }
    // The slot passes to the waiter, so `active` stays the same.
    next();
  }
}
