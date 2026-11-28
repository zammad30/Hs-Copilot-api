import type { NodePgDatabase } from "drizzle-orm/node-postgres";

// Only repositories inject DATABASE. DATABASE_POOL stays inside DatabaseModule.
export const DATABASE = Symbol("DATABASE");
export const DATABASE_POOL = Symbol("DATABASE_POOL");

export type Database = NodePgDatabase;
