import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { tariffEditions } from "../../database/schema/tariff-editions.table.js";
import { tariffLines } from "../../database/schema/tariff-lines.table.js";
import { executorOf } from "../../database/transaction.js";
import type { Transaction } from "../../database/transaction.js";
import type { TariffLineData } from "./tariff.types.js";

// Rows per INSERT. Seven bind values per row stay far below the 65535 limit.
const INSERT_CHUNK = 2000;

export interface NewTariffEdition {
  readonly id: string;
  readonly jurisdiction: Jurisdiction;
  readonly source: string;
  readonly editionLabel: string;
  readonly checksum: string;
  readonly lineCount: number;
  readonly importedAt: Date;
}

export interface TariffEditionRow {
  readonly id: string;
  readonly source: string;
  readonly editionLabel: string;
  readonly checksum: string;
  readonly lineCount: number;
  readonly importedAt: Date;
  readonly isCurrent: boolean;
}

export interface StoredTariffLine {
  readonly code: string;
  readonly title: string;
  readonly fullTitle: string;
  readonly ancestors: string[];
}

export interface TariffSearchHit extends StoredTariffLine {
  readonly rank: number;
}

// Public reference data, not tenant data: no method takes a workspaceId. This is the
// third repository without one, next to HealthRepository and RateLimitRepository
// (docs/architecture.md, section 4, rule 1). The import methods take the optional
// transaction last, like every repository. Reads see the current edition only.
@Injectable()
export class TariffRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async findEditionByChecksum(
    jurisdiction: Jurisdiction,
    checksum: string,
    tx?: Transaction,
  ): Promise<TariffEditionRow | undefined> {
    const rows = await executorOf(this.db, tx)
      .select()
      .from(tariffEditions)
      .where(
        and(eq(tariffEditions.jurisdiction, jurisdiction), eq(tariffEditions.checksum, checksum)),
      )
      .limit(1);
    return rows[0];
  }

  async findCurrentEdition(
    jurisdiction: Jurisdiction,
    tx?: Transaction,
  ): Promise<TariffEditionRow | undefined> {
    const rows = await executorOf(this.db, tx)
      .select()
      .from(tariffEditions)
      .where(and(eq(tariffEditions.jurisdiction, jurisdiction), eq(tariffEditions.isCurrent, true)))
      .limit(1);
    return rows[0];
  }

  // The import flips in this order inside one transaction: retire the current
  // edition, insert the new one as current, insert its lines, delete the others. The
  // partial unique index allows one current edition, so the order matters.
  async retireCurrent(jurisdiction: Jurisdiction, tx?: Transaction): Promise<void> {
    await executorOf(this.db, tx)
      .update(tariffEditions)
      .set({ isCurrent: false })
      .where(
        and(eq(tariffEditions.jurisdiction, jurisdiction), eq(tariffEditions.isCurrent, true)),
      );
  }

  async insertEdition(edition: NewTariffEdition, tx?: Transaction): Promise<void> {
    await executorOf(this.db, tx)
      .insert(tariffEditions)
      .values({ ...edition, isCurrent: true });
  }

  async insertLines(
    editionId: string,
    lines: readonly TariffLineData[],
    tx?: Transaction,
  ): Promise<void> {
    const executor = executorOf(this.db, tx);
    for (let start = 0; start < lines.length; start += INSERT_CHUNK) {
      await executor.insert(tariffLines).values(
        lines.slice(start, start + INSERT_CHUNK).map((line) => ({
          editionId,
          code: line.code,
          title: line.title,
          fullTitle: line.fullTitle,
          ancestors: [...line.ancestors],
          isLeaf: line.isLeaf,
          position: line.position,
        })),
      );
    }
  }

  // The lines go with their edition by cascade.
  async deleteOtherEditions(
    jurisdiction: Jurisdiction,
    keepId: string,
    tx?: Transaction,
  ): Promise<number> {
    const deleted = await executorOf(this.db, tx)
      .delete(tariffEditions)
      .where(and(eq(tariffEditions.jurisdiction, jurisdiction), ne(tariffEditions.id, keepId)))
      .returning({ id: tariffEditions.id });
    return deleted.length;
  }

  // True when the line exists in the current edition and can be imported under.
  async hasLeaf(jurisdiction: Jurisdiction, code: string, tx?: Transaction): Promise<boolean> {
    const rows = await executorOf(this.db, tx)
      .select({ code: tariffLines.code })
      .from(tariffLines)
      .innerJoin(tariffEditions, eq(tariffEditions.id, tariffLines.editionId))
      .where(
        and(
          eq(tariffEditions.jurisdiction, jurisdiction),
          eq(tariffEditions.isCurrent, true),
          eq(tariffLines.code, code),
          eq(tariffLines.isLeaf, true),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  // The lines of the current edition with these codes (any level), for a path.
  async findLines(
    jurisdiction: Jurisdiction,
    codes: readonly string[],
    tx?: Transaction,
  ): Promise<StoredTariffLine[]> {
    if (codes.length === 0) {
      return [];
    }
    const rows = await executorOf(this.db, tx)
      .select({
        code: tariffLines.code,
        title: tariffLines.title,
        fullTitle: tariffLines.fullTitle,
        ancestors: tariffLines.ancestors,
      })
      .from(tariffLines)
      .innerJoin(tariffEditions, eq(tariffEditions.id, tariffLines.editionId))
      .where(
        and(
          eq(tariffEditions.jurisdiction, jurisdiction),
          eq(tariffEditions.isCurrent, true),
          inArray(tariffLines.code, [...codes]),
        ),
      )
      .orderBy(asc(tariffLines.code));
    return rows;
  }

  // Full-text search over the leaf lines of the current edition, best first. The
  // query text is handed to websearch_to_tsquery as a bound value, which never
  // fails on odd input. The expression must match the partial index of migration
  // tariff_search_index (to_tsvector('english', full_title) where is_leaf). Ties by
  // code, so the order is stable.
  async searchLeaves(
    jurisdiction: Jurisdiction,
    query: string,
    limit: number,
    tx?: Transaction,
  ): Promise<TariffSearchHit[]> {
    const vector = sql`to_tsvector('english', ${tariffLines.fullTitle})`;
    const tsquery = sql`websearch_to_tsquery('english', ${query})`;
    const rows = await executorOf(this.db, tx)
      .select({
        code: tariffLines.code,
        title: tariffLines.title,
        fullTitle: tariffLines.fullTitle,
        ancestors: tariffLines.ancestors,
        rank: sql<number>`ts_rank(${vector}, ${tsquery})::float8`,
      })
      .from(tariffLines)
      .innerJoin(tariffEditions, eq(tariffEditions.id, tariffLines.editionId))
      .where(
        and(
          eq(tariffEditions.jurisdiction, jurisdiction),
          eq(tariffEditions.isCurrent, true),
          eq(tariffLines.isLeaf, true),
          sql`${vector} @@ ${tsquery}`,
        ),
      )
      .orderBy(sql`ts_rank(${vector}, ${tsquery}) desc`, asc(tariffLines.code))
      .limit(limit);
    return rows.map((row) => ({ ...row, rank: Number(row.rank) }));
  }
}
