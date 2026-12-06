import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { IdGenerator } from "../../common/ids/id-generator.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import { Clock } from "../../common/time/clock.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import { TariffRepository } from "./tariff.repository.js";
import { TariffParseError, parseUsitcHts } from "./usitc-hts-parser.js";

// The destinations that have a verified source and a parser. Every other destination
// stays sample data (contract, Destinations).
export const IMPORTABLE_JURISDICTIONS = ["US_HTS"] as const satisfies readonly Jurisdiction[];
export type ImportableJurisdiction = (typeof IMPORTABLE_JURISDICTIONS)[number];

const SOURCES: Readonly<Record<ImportableJurisdiction, string>> = {
  US_HTS: "USITC HTS",
};

export const EDITION_LABEL_MAX = 100;

export type TariffImportResult =
  | { readonly status: "imported"; readonly lineCount: number; readonly leafCount: number }
  | { readonly status: "unchanged"; readonly lineCount: number };

export function checksumOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// Loads one tariff file as the current edition of its destination. Idempotent: a
// file with the same checksum changes nothing. Parsing and hashing happen before
// the transaction, so it holds a connection only for the writes. One transaction:
// retire the current edition, insert the new one, its lines, and delete the older
// editions, so a reader sees the old edition or the new one and never a mix, and a
// failure leaves the old edition current. Runs only from the db:tariff-import
// command, never from a request.
@Injectable()
export class TariffImportService {
  constructor(
    private readonly repository: TariffRepository,
    private readonly runner: TransactionRunner,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  async importFile(
    jurisdiction: ImportableJurisdiction,
    bytes: Uint8Array,
    editionLabel: string,
  ): Promise<TariffImportResult> {
    const checksum = checksumOf(bytes);
    const existing = await this.repository.findEditionByChecksum(jurisdiction, checksum);
    if (existing !== undefined) {
      return { status: "unchanged", lineCount: existing.lineCount };
    }

    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new TariffParseError(["The file is not valid UTF-8 text"]);
    }
    const lines = parseUsitcHts(text);
    const editionId = this.ids.newId();
    const importedAt = this.clock.now();
    await this.runner.run(async (tx) => {
      await this.repository.retireCurrent(jurisdiction, tx);
      await this.repository.insertEdition(
        {
          id: editionId,
          jurisdiction,
          source: SOURCES[jurisdiction],
          editionLabel,
          checksum,
          lineCount: lines.length,
          importedAt,
        },
        tx,
      );
      await this.repository.insertLines(editionId, lines, tx);
      await this.repository.deleteOtherEditions(jurisdiction, editionId, tx);
    });
    return {
      status: "imported",
      lineCount: lines.length,
      leafCount: lines.filter((line) => line.isLeaf).length,
    };
  }
}
