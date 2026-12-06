import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { JURISDICTIONS } from "../../common/jurisdictions/jurisdiction.js";
import { isOneOf } from "./check-helpers.js";

// One row per imported tariff file of a destination (docs/decisions.md, Phase 7).
// Tariff data is public reference data, not tenant data: there is no workspace_id.
// At most one edition per destination is current, and the import deletes the older
// ones in the same transaction, so the tables hold one edition per destination.
export const tariffEditions = pgTable(
  "tariff_editions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jurisdiction: text("jurisdiction").notNull(),
    // The publisher, for example "USITC HTS".
    source: text("source").notNull(),
    // The edition as the operator named it at import, for example "2026 Revision 3".
    editionLabel: text("edition_label").notNull(),
    // SHA-256 of the imported file. The same file is never imported twice.
    checksum: text("checksum").notNull(),
    lineCount: integer("line_count").notNull(),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
    isCurrent: boolean("is_current").notNull().default(false),
  },
  (table) => [
    unique("tariff_editions_jurisdiction_checksum_key").on(table.jurisdiction, table.checksum),
    uniqueIndex("tariff_editions_one_current_idx")
      .on(table.jurisdiction)
      .where(sql`${table.isCurrent}`),
    check("tariff_editions_jurisdiction_valid", isOneOf(table.jurisdiction, JURISDICTIONS)),
    check("tariff_editions_checksum_format", sql`${table.checksum} ~ '^[0-9a-f]{64}$'`),
    check("tariff_editions_line_count_valid", sql`${table.lineCount} > 0`),
    check(
      "tariff_editions_label_length",
      sql`char_length(${table.editionLabel}) between 1 and 100`,
    ),
  ],
);
