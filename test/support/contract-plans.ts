// The sample catalog written out by hand from the table in docs/api-contract.md
// (Plans). It is deliberately not imported from the code under test, so a typo
// in either place makes a test fail.
export const CONTRACT_PLANS = [
  {
    id: "free",
    name: "Free",
    priceMonthlyCents: 0,
    limits: {
      classifications: { limit: 5, period: "lifetime" },
      seats: 1,
      batch: { uploadsPerMonth: 0, maxRows: 0 },
      secondApprover: false,
      auditRetentionDays: 30,
    },
    isSample: true,
  },
  {
    id: "solo",
    name: "Solo",
    priceMonthlyCents: 1499,
    limits: {
      classifications: { limit: 500, period: "month" },
      seats: 1,
      batch: { uploadsPerMonth: 3, maxRows: 50 },
      secondApprover: false,
      auditRetentionDays: 365,
    },
    isSample: true,
  },
  {
    id: "team",
    name: "Team",
    priceMonthlyCents: 2999,
    limits: {
      classifications: { limit: 1300, period: "month" },
      seats: 5,
      batch: { uploadsPerMonth: 10, maxRows: 500 },
      secondApprover: true,
      auditRetentionDays: 730,
    },
    isSample: true,
  },
] as const;
