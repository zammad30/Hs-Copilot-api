import { Clock } from "../../src/common/time/clock.js";
import { FakeClock } from "./fake-clock.js";

describe("FakeClock", () => {
  it("is a Clock and starts at the given time", () => {
    const clock = new FakeClock("2026-05-06T07:08:09.010Z");
    expect(clock).toBeInstanceOf(Clock);
    expect(clock.now().toISOString()).toBe("2026-05-06T07:08:09.010Z");
  });

  it("does not move on its own", () => {
    const clock = new FakeClock();
    const first = clock.now().getTime();
    expect(clock.now().getTime()).toBe(first);
  });

  it("advances by milliseconds, forward and backward", () => {
    const clock = new FakeClock("2026-01-01T00:00:00.000Z");
    clock.advance(5 * 60 * 1000);
    expect(clock.now().toISOString()).toBe("2026-01-01T00:05:00.000Z");
    clock.advance(-1000);
    expect(clock.now().toISOString()).toBe("2026-01-01T00:04:59.000Z");
  });

  it("is set to an exact time", () => {
    const clock = new FakeClock();
    clock.set(new Date("2027-02-03T04:05:06.007Z"));
    expect(clock.now().toISOString()).toBe("2027-02-03T04:05:06.007Z");
  });

  it("returns copies, so a caller cannot change the fake time", () => {
    const clock = new FakeClock("2026-01-01T00:00:00.000Z");
    clock.now().setFullYear(1999);
    expect(clock.now().toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("does not keep a reference to the date it was given", () => {
    const given = new Date("2026-01-01T00:00:00.000Z");
    const clock = new FakeClock();
    clock.set(given);
    given.setFullYear(1999);
    expect(clock.now().toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("rejects an invalid date and a non-finite step", () => {
    expect(() => new FakeClock("not a date")).toThrow(RangeError);
    const clock = new FakeClock();
    expect(() => clock.set(new Date("nope"))).toThrow(RangeError);
    expect(() => clock.advance(Number.NaN)).toThrow(RangeError);
    expect(() => clock.advance(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
