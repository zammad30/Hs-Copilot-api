import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { isOneOf } from "./check-helpers.js";

export const JURISDICTIONS = ["US_HTS", "EU_CN", "UK_UKGT", "CA_CCT", "AU_WT", "TR_GTIP"] as const;
export const PLAN_IDS = ["free", "solo", "team"] as const;

export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    defaultJurisdiction: text("default_jurisdiction").notNull().default("US_HTS"),
    plan: text("plan").notNull().default("free"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("workspaces_name_length", sql`char_length(${table.name}) between 1 and 80`),
    check(
      "workspaces_default_jurisdiction_valid",
      isOneOf(table.defaultJurisdiction, JURISDICTIONS),
    ),
    check("workspaces_plan_valid", isOneOf(table.plan, PLAN_IDS)),
  ],
);
