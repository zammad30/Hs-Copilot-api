import { FakeClock } from "../../../test/support/fake-clock.js";
import { LIFETIME_PERIOD_KEY, periodEndFor, periodKeyFor } from "./usage-period.js";

describe("periodKeyFor", () => {
  it("is the fixed key for a lifetime period, whatever the time", () => {
    const clock = new FakeClock("2026-06-15T10:00:00.000Z");
    expect(periodKeyFor("lifetime", clock.now())).toBe(LIFETIME_PERIOD_KEY);
    clock.set(new Date("2031-01-01T00:00:00.000Z"));
    expect(periodKeyFor("lifetime", clock.now())).toBe("lifetime");
  });

  it("is the UTC year and month for a monthly period", () => {
    const clock = new FakeClock("2026-06-15T10:00:00.000Z");
    expect(periodKeyFor("month", clock.now())).toBe("2026-06");
  });

  it("changes at the first instant of the month and not one millisecond before", () => {
    const clock = new FakeClock("2026-06-30T23:59:59.999Z");
    expect(periodKeyFor("month", clock.now())).toBe("2026-06");
    clock.advance(1);
    expect(periodKeyFor("month", clock.now())).toBe("2026-07");
  });

  it("rolls the year over from December to January", () => {
    const clock = new FakeClock("2026-12-31T23:59:59.999Z");
    expect(periodKeyFor("month", clock.now())).toBe("2026-12");
    clock.advance(1);
    expect(periodKeyFor("month", clock.now())).toBe("2027-01");
  });

  it("uses UTC, not the local zone, for an instant that is another day elsewhere", () => {
    // 23:30 on 30 June in UTC is already 1 July at UTC+2, and still June here.
    expect(periodKeyFor("month", new Date("2026-06-30T23:30:00.000Z"))).toBe("2026-06");
    // 00:30 on 1 July in UTC is still 30 June at UTC-5, and already July here.
    expect(periodKeyFor("month", new Date("2026-07-01T00:30:00.000Z"))).toBe("2026-07");
  });

  it("pads the month to two digits for January to September", () => {
    expect(periodKeyFor("month", new Date("2026-01-01T00:00:00.000Z"))).toBe("2026-01");
    expect(periodKeyFor("month", new Date("2026-09-30T23:59:59.999Z"))).toBe("2026-09");
    expect(periodKeyFor("month", new Date("2026-10-01T00:00:00.000Z"))).toBe("2026-10");
  });
});

describe("periodEndFor", () => {
  it("has no end for a lifetime period", () => {
    expect(periodEndFor("lifetime", new Date("2026-06-15T10:00:00.000Z"))).toBeUndefined();
  });

  it("is the first instant of the next UTC month", () => {
    expect(periodEndFor("month", new Date("2026-06-15T10:00:00.000Z"))).toEqual(
      new Date("2026-07-01T00:00:00.000Z"),
    );
  });

  it("is the next month when the time is the first instant of a month", () => {
    expect(periodEndFor("month", new Date("2026-06-01T00:00:00.000Z"))).toEqual(
      new Date("2026-07-01T00:00:00.000Z"),
    );
  });

  it("is still this month's end one millisecond before the boundary", () => {
    expect(periodEndFor("month", new Date("2026-06-30T23:59:59.999Z"))).toEqual(
      new Date("2026-07-01T00:00:00.000Z"),
    );
  });

  it("rolls the year over in December", () => {
    expect(periodEndFor("month", new Date("2026-12-31T23:59:59.999Z"))).toEqual(
      new Date("2027-01-01T00:00:00.000Z"),
    );
  });

  it("handles the end of February in a leap year and in a normal year", () => {
    expect(periodEndFor("month", new Date("2028-02-29T12:00:00.000Z"))).toEqual(
      new Date("2028-03-01T00:00:00.000Z"),
    );
    expect(periodEndFor("month", new Date("2027-02-28T12:00:00.000Z"))).toEqual(
      new Date("2027-03-01T00:00:00.000Z"),
    );
  });

  it("agrees with the key: the end is the first instant of the next key", () => {
    const now = new Date("2026-11-20T08:00:00.000Z");
    const end = periodEndFor("month", now);
    expect(end).toBeDefined();
    if (end === undefined) {
      return;
    }
    expect(periodKeyFor("month", now)).toBe("2026-11");
    expect(periodKeyFor("month", new Date(end.getTime() - 1))).toBe("2026-11");
    expect(periodKeyFor("month", end)).toBe("2026-12");
  });
});
