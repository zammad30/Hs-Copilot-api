import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { tariffEditions } from "./tariff-editions.table.js";

// The coded lines of one edition (chapter, heading, subheading, tariff line and
// statistical line), digits only, 2 to 10 digits in steps of 2. Rows without a code
// (group headings such as "Horses:") are not stored: their text lives in `ancestors`
// and `full_title` of the lines below them. A leaf is a line that can be imported
// under (for the United States, the 10 digit statistical line). No workspace_id:
// this is public reference data.
export const tariffLines = pgTable(
  "tariff_lines",
  {
    editionId: uuid("edition_id").notNull(),
    code: text("code").notNull(),
    // The line's own description, markup removed.
    title: text("title").notNull(),
    // The descriptions above this line, outermost first, then this line, joined with
    // " > ". Used for the national path level and for the search.
    fullTitle: text("full_title").notNull(),
    // The descriptions above this line, outermost first (the heading text first).
    ancestors: text("ancestors").array().notNull(),
    isLeaf: boolean("is_leaf").notNull(),
    // Order in the source file.
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ name: "tariff_lines_pkey", columns: [table.editionId, table.code] }),
    foreignKey({
      name: "tariff_lines_edition_id_fkey",
      columns: [table.editionId],
      foreignColumns: [tariffEditions.id],
    }).onDelete("cascade"),
    check("tariff_lines_code_format", sql`${table.code} ~ '^[0-9]{2}([0-9]{2}){0,4}$'`),
  ],
);
