import { Controller, Get, Inject, Module } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { Public } from "../../src/common/decorators/public.decorator.js";
import { DATABASE } from "../../src/database/database.tokens.js";
import type { Database } from "../../src/database/database.tokens.js";

// Values that look like what real queries carry. They are the parameters of the
// failing query, so a log line that contains one has leaked a parameter.
export const FAILING_QUERY_EMAIL = "alice.logleak@example.test";
export const FAILING_QUERY_HASH = "$scrypt$ln=17,r=8,p=1$fakesaltfakesalt$fakehashfakehashfake";
export const FAILING_QUERY_TABLE = "no_such_table_for_log_test";

// A route that exists only in tests: its query fails in the database (the table
// does not exist) and the error is not caught, so it reaches the global filter.
@Public()
@Controller("failing-query")
class FailingQueryController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get()
  async fail(): Promise<{ ok: true }> {
    await this.db.execute(
      sql`select ${FAILING_QUERY_EMAIL} as email, ${FAILING_QUERY_HASH} as hash from ${sql.identifier(FAILING_QUERY_TABLE)}`,
    );
    return { ok: true };
  }
}

@Module({ controllers: [FailingQueryController] })
export class FailingQueryRoutesModule {}
