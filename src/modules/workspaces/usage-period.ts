// The period of a plan's classification limit, as in the contract (PlanLimits).
export type UsagePeriod = "lifetime" | "month";

export const LIFETIME_PERIOD_KEY = "lifetime";

// The key of the usage row that counts for this period at this moment: the
// fixed "lifetime" key, or the UTC calendar month as "YYYY-MM" (contract, Usage
// rules). The database CHECK accepts exactly these two forms.
export function periodKeyFor(period: UsagePeriod, now: Date): string {
  if (period === "lifetime") {
    return LIFETIME_PERIOD_KEY;
  }
  const year = String(now.getUTCFullYear()).padStart(4, "0");
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

// The first instant of the next UTC month, for monthly plans. A lifetime period
// never ends, so there is no periodEnd (contract, PlanUsage). Date.UTC carries
// December into January of the next year.
export function periodEndFor(period: UsagePeriod, now: Date): Date | undefined {
  if (period === "lifetime") {
    return undefined;
  }
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}
