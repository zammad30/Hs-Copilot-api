import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// One row per rate limit bucket. key_hash is the SHA-256 of "<scope>:<client ip>",
// so the table holds no readable address. It is pseudonymized, not anonymous:
// the IPv4 space is small enough to hash every address, so the rows count as
// personal data and are removed after their window. No workspace column: the
// table holds no tenant data (docs/architecture.md, section 10).
export const rateLimits = pgTable(
  "rate_limits",
  {
    keyHash: text("key_hash").primaryKey(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull(),
  },
  (table) => [
    // Serves the cleanup of expired windows.
    index("rate_limits_window_start_idx").on(table.windowStart),
    check("rate_limits_key_hash_format", sql`${table.keyHash} ~ '^[0-9a-f]{64}$'`),
    check("rate_limits_count_positive", sql`${table.count} >= 1`),
  ],
);
