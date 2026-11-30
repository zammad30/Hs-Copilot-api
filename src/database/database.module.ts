import { Inject, Logger, Module } from "@nestjs/common";
import type { DynamicModule, OnApplicationShutdown } from "@nestjs/common";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import type { DatabaseConfig } from "../config/app-config.js";
import { createPool } from "./create-pool.js";
import { DATABASE, DATABASE_POOL } from "./database.tokens.js";
import type { Database } from "./database.tokens.js";
import { TransactionRunner } from "./transaction-runner.js";

// Global infrastructure module (see docs/architecture.md, module rule 6).
@Module({})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool) {}

  static forRoot(config: DatabaseConfig): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [
        {
          provide: DATABASE_POOL,
          useFactory: (): Pool => createPool(config, new Logger("Database")),
        },
        {
          provide: DATABASE,
          useFactory: (pool: Pool): Database => drizzle({ client: pool }),
          inject: [DATABASE_POOL],
        },
        TransactionRunner,
      ],
      exports: [DATABASE, TransactionRunner],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
