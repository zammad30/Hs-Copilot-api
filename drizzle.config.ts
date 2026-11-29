import { defineConfig } from "drizzle-kit";

// Used by db:generate only. It needs no database, so it has no credentials.
// db:migrate uses drizzle.migrate.config.ts.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/database/schema/*.table.ts",
  out: "./drizzle",
  migrations: { table: "__drizzle_migrations", schema: "drizzle" },
});
