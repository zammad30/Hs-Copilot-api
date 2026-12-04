import { FakeClock } from "../../../test/support/fake-clock.js";
import {
  expiresAtOf,
  expiringRange,
  expiringWindowDays,
  expiryCutoff,
  isExpired,
} from "./classification-expiry.js";

const DAY_MS = 24 * 3600 * 1000;
const NOW = "2026-06-15T12:00:00.000Z";

describe("expiresAtOf", () => {
  it("is the creation time plus the retention days", () => {
    expect(expiresAtOf(new Date(NOW), 30)).toEqual(new Date("2026-07-15T12:00:00.000Z"));
    expect(expiresAtOf(new Date(NOW), 730)).toEqual(new Date("2028-06-14T12:00:00.000Z"));
  });
});

describe("expiringWindowDays", () => {
  it.each([
    [30, 10],
    [365, 30],
    [730, 30],
    [90, 30],
    [60, 20],
  ])("is min(30, %i / 3) = %i days", (retention, expected) => {
    expect(expiringWindowDays(retention)).toBe(expected);
  });
});

describe("isExpired", () => {
  const clock = new FakeClock(NOW);
  const created = new Date(clock.now().getTime() - 30 * DAY_MS);

  it("is alive one millisecond before expiresAt and expired at that instant", () => {
    expect(isExpired(created, 30, new Date(clock.now().getTime() - 1))).toBe(false);
    expect(isExpired(created, 30, clock.now())).toBe(true);
    expect(isExpired(created, 30, new Date(clock.now().getTime() + 1))).toBe(true);
  });

  it("moves with the retention: the same record is alive on a longer plan", () => {
    expect(isExpired(created, 30, clock.now())).toBe(true);
    expect(isExpired(created, 365, clock.now())).toBe(false);
  });

  it("agrees with the cutoff: created_at <= cutoff is expired", () => {
    const cutoff = expiryCutoff(clock.now(), 30);
    expect(cutoff).toEqual(created);
    expect(isExpired(cutoff, 30, clock.now())).toBe(true);
    expect(isExpired(new Date(cutoff.getTime() + 1), 30, clock.now())).toBe(false);
  });
});

describe("expiringRange", () => {
  it("covers records whose expiresAt is in (now, now + N days] on a 30 day plan (N = 10)", () => {
    const now = new Date(NOW);
    const range = expiringRange(now, 30);
    expect(range.aliveAfter).toEqual(new Date(now.getTime() - 30 * DAY_MS));
    expect(range.expiringUntil).toEqual(new Date(now.getTime() - 20 * DAY_MS));
  });

  it("uses 30 days on the longer plans", () => {
    const now = new Date(NOW);
    const range = expiringRange(now, 365);
    expect(range.expiringUntil.getTime() - range.aliveAfter.getTime()).toBe(30 * DAY_MS);
  });

  it("puts the edges where expiresAt equals now (alive: no) and now + N (expiring: yes)", () => {
    const now = new Date(NOW);
    const { aliveAfter, expiringUntil } = expiringRange(now, 30);
    // created_at > aliveAfter is alive, so a record created exactly at aliveAfter has expired.
    expect(expiresAtOf(aliveAfter, 30).getTime()).toBe(now.getTime());
    // created_at <= expiringUntil is expiring, so expiresAt = now + 10 days is included.
    expect(expiresAtOf(expiringUntil, 30).getTime()).toBe(now.getTime() + 10 * DAY_MS);
  });
});
