const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_EXPIRING_WINDOW_DAYS = 30;

// expiresAt is not stored: it is the creation time plus the retention of the
// workspace's current plan, so a plan change moves it at once (contract, Expiry).
export function expiresAtOf(createdAt: Date, retentionDays: number): Date {
  return new Date(createdAt.getTime() + retentionDays * DAY_MS);
}

// N = min(30, retention / 3) days (contract, Expiry): 10 days on a 30 day plan,
// 30 days on the longer ones.
export function expiringWindowDays(retentionDays: number): number {
  return Math.min(MAX_EXPIRING_WINDOW_DAYS, retentionDays / 3);
}

// A record is expired from the instant expiresAt: created_at <= now - retention.
// Everything with a later created_at is alive.
export function expiryCutoff(now: Date, retentionDays: number): Date {
  return new Date(now.getTime() - retentionDays * DAY_MS);
}

export function isExpired(createdAt: Date, retentionDays: number, now: Date): boolean {
  return expiresAtOf(createdAt, retentionDays).getTime() <= now.getTime();
}

// The creation times of the records that expire soon: expiresAt in (now, now +
// N days], which is created_at in (aliveAfter, expiringUntil]. A repository
// filters with `created_at > aliveAfter and created_at <= expiringUntil`.
export interface ExpiringRange {
  readonly aliveAfter: Date;
  readonly expiringUntil: Date;
}

export function expiringRange(now: Date, retentionDays: number): ExpiringRange {
  const aliveAfter = expiryCutoff(now, retentionDays);
  return {
    aliveAfter,
    expiringUntil: new Date(aliveAfter.getTime() + expiringWindowDays(retentionDays) * DAY_MS),
  };
}
