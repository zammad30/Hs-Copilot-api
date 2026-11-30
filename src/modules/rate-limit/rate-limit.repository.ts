import { Inject, Injectable } from "@nestjs/common";
import { inArray, lt, sql } from "drizzle-orm";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { rateLimits } from "../../database/schema/rate-limits.table.js";

export interface RateLimitHit {
  readonly windowStart: Date;
  readonly count: number;
}

// The second repository without a workspaceId, next to HealthRepository
// (docs/architecture.md, section 10). The table holds no tenant data: its keys
// are hashes of a scope and a client address.
@Injectable()
export class RateLimitRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  // One atomic statement. The row lock of the conflict makes concurrent hits on
  // one key count one after the other, so there is no read-then-write race. A
  // window that has ended is restarted by the same statement.
  async hit(keyHash: string, now: Date, windowSeconds: number): Promise<RateLimitHit> {
    const nowText = sql`${now.toISOString()}::timestamptz`;
    const isExpired = sql`${rateLimits.windowStart} + make_interval(secs => ${windowSeconds}::double precision) <= ${nowText}`;
    const rows = await this.db
      .insert(rateLimits)
      .values({ keyHash, windowStart: now, count: 1 })
      .onConflictDoUpdate({
        target: rateLimits.keyHash,
        set: {
          windowStart: sql`case when ${isExpired} then ${nowText} else ${rateLimits.windowStart} end`,
          count: sql`case when ${isExpired} then 1 else ${rateLimits.count} + 1 end`,
        },
      })
      .returning({ windowStart: rateLimits.windowStart, count: rateLimits.count });
    const row = rows[0];
    if (row === undefined) {
      throw new Error("Rate limit upsert returned no row");
    }
    return row;
  }

  // Removes at most `limit` rows whose window started before `cutoff`. Rows
  // that another statement holds are skipped, so the cleanup never waits.
  async deleteExpired(cutoff: Date, limit: number): Promise<number> {
    const expired = this.db
      .select({ keyHash: rateLimits.keyHash })
      .from(rateLimits)
      .where(lt(rateLimits.windowStart, cutoff))
      .orderBy(rateLimits.windowStart)
      .limit(limit)
      .for("update", { skipLocked: true });
    const deleted = await this.db
      .delete(rateLimits)
      .where(inArray(rateLimits.keyHash, expired))
      .returning({ keyHash: rateLimits.keyHash });
    return deleted.length;
  }
}
