export const RATE_LIMIT_SCOPES = ["sign-in", "sign-up", "reset", "accept-invite"] as const;

export type RateLimitScope = (typeof RATE_LIMIT_SCOPES)[number];

export interface RateLimitedRoute {
  readonly scope: RateLimitScope;
  // Without the global prefix. Nest adds /api/v1. Every route is a POST.
  readonly path: string;
}

// The four rate-limited routes of the contract (docs/api-contract.md, "Auth and
// sessions"). Each has its own counter. A new auth route that needs a limit
// must be added here and tested in its own e2e file.
export const RATE_LIMITED_ROUTES: readonly RateLimitedRoute[] = [
  { scope: "sign-in", path: "auth/sign-in" },
  { scope: "sign-up", path: "auth/sign-up" },
  { scope: "reset", path: "auth/reset" },
  { scope: "accept-invite", path: "auth/accept-invite" },
];

export const RATE_LIMIT_MAX_REQUESTS = 10;
export const RATE_LIMIT_WINDOW_SECONDS = 15 * 60;
