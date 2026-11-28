import { Inject, Injectable } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";

// The only repository without a workspaceId: it reads no workspace data and no table.
@Injectable()
export class HealthRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async ping(): Promise<void> {
    await this.db.execute(sql`select 1`);
  }
}
