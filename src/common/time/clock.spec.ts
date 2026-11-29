import { Clock } from "./clock.js";

describe("Clock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the current system time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-04T05:06:07.008Z"));
    expect(new Clock().now().toISOString()).toBe("2026-03-04T05:06:07.008Z");
  });

  it("returns a new Date object on every call", () => {
    const clock = new Clock();
    expect(clock.now()).not.toBe(clock.now());
  });
});
