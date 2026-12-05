import { Injectable } from "@nestjs/common";
import type { PathLevel } from "../../common/classification/classification-constants.js";
import { checkImportCode, formatHsCode } from "../../common/hs-code/hs-code.js";
import type { ImportCodeCheck } from "../../common/hs-code/hs-code.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import type { Transaction } from "../../database/transaction.js";
import { TariffRepository } from "./tariff.repository.js";
import type { StoredTariffLine } from "./tariff.repository.js";

// The destinations with a verified source and a parser (docs/decisions.md, Phase 7).
// Every other destination is sample only (contract, Destinations).
const VERIFIED_SOURCES: readonly Jurisdiction[] = ["US_HTS"];

export const UNKNOWN_CODE_MESSAGE = "Unknown code for this destination";

// A real destination whose data has not been imported yet behaves like a sample
// destination: nothing is called real without data behind it.
export type PathResolver = (digits: string) => PathLevel[];

export interface TariffCandidate {
  // Digits only, a leaf line of the current edition.
  readonly code: string;
  // The part of the description below the heading and the subheading text.
  readonly title: string;
  // The text of the heading, for the evidence excerpt.
  readonly headingText: string;
  readonly rank: number;
}

export interface TariffSearchResult {
  readonly editionLabel: string;
  readonly source: string;
  readonly candidates: readonly TariffCandidate[];
}

const SEARCH_WORD = /[a-z]{3,}/g;
const SEARCH_MAX_WORDS = 12;

// The words of a free text as a websearch query: letters only, at least 3 of them,
// no repeats, joined with "or" so a long description still finds the lines that
// share some of its words (the rank puts the best first).
export function buildSearchQuery(text: string): string {
  const words = text.toLowerCase().match(SEARCH_WORD) ?? [];
  return [...new Set(words)].slice(0, SEARCH_MAX_WORDS).join(" or ");
}

function nationalTitle(line: StoredTariffLine): string {
  return [...line.ancestors.slice(2), line.title].filter((part) => part !== "").join(" > ");
}

// The tariff seam (contract, Destinations and Classification path). Destinations
// with a verified source and imported data check codes against the tariff and show
// real titles. Everything else keeps the sample behavior: the length rule alone and
// placeholder titles marked `isSample`.
@Injectable()
export class TariffService {
  constructor(private readonly repository: TariffRepository) {}

  // Static: true for a destination that has a parser. Whether data was imported is
  // `hasRealData`.
  hasVerifiedSource(jurisdiction: Jurisdiction): boolean {
    return VERIFIED_SOURCES.includes(jurisdiction);
  }

  async hasRealData(jurisdiction: Jurisdiction, tx?: Transaction): Promise<boolean> {
    if (!this.hasVerifiedSource(jurisdiction)) {
      return false;
    }
    return (await this.repository.findCurrentEdition(jurisdiction, tx)) !== undefined;
  }

  // The length rule of the destination, and for a destination with real data also
  // the tariff: the code must be a leaf line of the current edition (contract,
  // Destinations).
  async checkImportCode(
    jurisdiction: Jurisdiction,
    input: string,
    tx?: Transaction,
  ): Promise<ImportCodeCheck> {
    const check = checkImportCode(jurisdiction, input);
    if (!check.isValid || !(await this.hasRealData(jurisdiction, tx))) {
      return check;
    }
    return (await this.repository.hasLeaf(jurisdiction, check.digits, tx))
      ? check
      : { isValid: false, message: UNKNOWN_CODE_MESSAGE };
  }

  // The sample path of an effective code, chapter down to the national line, in the
  // dotted form (contract, Classification path). The titles are placeholders, so
  // every level is marked as sample data. A 6 digit code has no national level of
  // its own.
  buildPath(_jurisdiction: Jurisdiction, digits: string): PathLevel[] {
    if (!/^[0-9]{6,12}$/.test(digits)) {
      throw new RangeError("A path needs a code of 6 to 12 digits");
    }
    const levels: PathLevel[] = [
      {
        level: "chapter",
        code: digits.slice(0, 2),
        title: `Chapter ${digits.slice(0, 2)} (sample title)`,
        isSample: true,
      },
      {
        level: "heading",
        code: digits.slice(0, 4),
        title: `Heading ${digits.slice(0, 4)} (sample title)`,
        isSample: true,
      },
      {
        level: "subheading",
        code: formatHsCode(digits.slice(0, 6)),
        title: `Subheading ${formatHsCode(digits.slice(0, 6))} (sample title)`,
        isSample: true,
      },
    ];
    if (digits.length > 6) {
      levels.push({
        level: "national",
        code: formatHsCode(digits),
        title: `National line ${formatHsCode(digits)} (sample title)`,
        isSample: true,
      });
    }
    return levels;
  }

  // Loads what the paths of these codes need (one query for all of them) and
  // returns a plain function, so the pure decision rules stay synchronous. A
  // destination without real data gets the sample path. With real data a level whose
  // title is in the tariff is `isSample: false`. A level without a title in the
  // data (the chapter titles may be missing from the source file) gets a plain label
  // and stays `isSample: true`, because a title that is not from the source is a
  // placeholder. A code that was not asked for at load time, or is not in the
  // tariff, gets the sample path.
  async pathResolver(
    jurisdiction: Jurisdiction,
    codes: readonly string[],
    tx?: Transaction,
  ): Promise<PathResolver> {
    const sample: PathResolver = (digits) => this.buildPath(jurisdiction, digits);
    if (codes.length === 0 || !(await this.hasRealData(jurisdiction, tx))) {
      return sample;
    }
    const wanted = new Set<string>();
    for (const digits of codes) {
      if (/^[0-9]{6,12}$/.test(digits)) {
        for (const length of [2, 4, 6, digits.length]) {
          wanted.add(digits.slice(0, length));
        }
      }
    }
    const lines = new Map(
      (await this.repository.findLines(jurisdiction, [...wanted], tx)).map((line) => [
        line.code,
        line,
      ]),
    );
    return (digits) => {
      const leaf = lines.get(digits);
      if (leaf === undefined || !/^[0-9]{6,12}$/.test(digits)) {
        return sample(digits);
      }
      return this.buildRealPath(digits, leaf, lines);
    };
  }

  private buildRealPath(
    digits: string,
    leaf: StoredTariffLine,
    lines: ReadonlyMap<string, StoredTariffLine>,
  ): PathLevel[] {
    const chapter = lines.get(digits.slice(0, 2));
    const heading = lines.get(digits.slice(0, 4));
    const subheading = lines.get(digits.slice(0, 6));
    const subheadingTitle = subheading?.title ?? leaf.ancestors[1] ?? heading?.title;
    const levels: PathLevel[] = [
      {
        level: "chapter",
        code: digits.slice(0, 2),
        title: chapter?.title ?? `Chapter ${digits.slice(0, 2)}`,
        isSample: chapter === undefined,
      },
      {
        level: "heading",
        code: digits.slice(0, 4),
        title: heading?.title ?? `Heading ${digits.slice(0, 4)}`,
        isSample: heading === undefined,
      },
      {
        level: "subheading",
        code: formatHsCode(digits.slice(0, 6)),
        title: subheadingTitle ?? `Subheading ${formatHsCode(digits.slice(0, 6))}`,
        isSample: subheadingTitle === undefined,
      },
    ];
    if (digits.length > 6) {
      levels.push({
        level: "national",
        code: formatHsCode(digits),
        title: nationalTitle(leaf),
        isSample: false,
      });
    }
    return levels;
  }

  // Candidates for a free text from the tariff (full-text search over the leaf
  // lines), best first. Undefined when the destination has no real data or nothing
  // matches, so the caller falls back to its sample behavior.
  async searchCandidates(
    jurisdiction: Jurisdiction,
    text: string,
    limit: number,
    tx?: Transaction,
  ): Promise<TariffSearchResult | undefined> {
    const query = buildSearchQuery(text);
    if (query === "" || !this.hasVerifiedSource(jurisdiction)) {
      return undefined;
    }
    const edition = await this.repository.findCurrentEdition(jurisdiction, tx);
    if (edition === undefined) {
      return undefined;
    }
    const hits = await this.repository.searchLeaves(jurisdiction, query, limit, tx);
    if (hits.length === 0) {
      return undefined;
    }
    return {
      editionLabel: edition.editionLabel,
      source: edition.source,
      candidates: hits.map((hit) => ({
        code: hit.code,
        title: nationalTitle(hit),
        headingText: hit.ancestors[0] ?? hit.title,
        rank: hit.rank,
      })),
    };
  }
}
