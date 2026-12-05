import type { TariffLineData } from "./tariff.types.js";

// A pure reader for the USITC Harmonized Tariff Schedule JSON export (public domain,
// docs/decisions.md, Phase 7). The file is a JSON array of records. The fields it
// reads are `htsno` (the code with dots, empty for a group heading such as
// "Horses:"), `indent` (the depth, a number or a numeric string) and `description`
// (text, may hold markup). The field names are the documented ones and were NOT
// checked against a real file in the task that wrote this: a missing field is
// reported with the record number and the field name, never with file content, so
// the operator can see what differs. Every other field (duties, units, footnotes) is
// ignored on purpose.

export const HTS_MAX_RECORDS = 200_000;
export const HTS_MAX_PROBLEMS = 20;
export const HTS_LEAF_LENGTH = 10;

export class TariffParseError extends Error {
  // Fixed texts with record numbers and field names only, never file content.
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super("The tariff file cannot be used");
    this.name = "TariffParseError";
    this.problems = problems;
  }
}

// A chapter (2 digits), or a heading with up to three more groups of 2 digits:
// 8518, 8518.30, 8518.30.20, 8518.30.20.00.
const HTS_NUMBER = /^(?:[0-9]{2}|[0-9]{4}(?:\.[0-9]{2}){0,3})$/;

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

// Markup out, a few entities decoded, white space collapsed. NUL is dropped because
// the database cannot store it.
export function cleanDescription(value: string): string {
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, (entity) => ENTITIES[entity] ?? entity)
    .replaceAll("\0", "")
    .replace(/\s+/g, " ")
    .trim();
}

function readIndent(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === "string" && /^[0-9]{1,3}$/.test(value.trim())) {
    return Number(value.trim());
  }
  return undefined;
}

interface Level {
  readonly indent: number;
  readonly text: string;
}

export function parseUsitcHts(text: string): TariffLineData[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TariffParseError(["The file is not valid JSON"]);
  }
  if (!Array.isArray(parsed)) {
    throw new TariffParseError(["The file is not a JSON array of records"]);
  }
  if (parsed.length === 0 || parsed.length > HTS_MAX_RECORDS) {
    throw new TariffParseError([`The file must have 1 to ${HTS_MAX_RECORDS} records`]);
  }

  const problems: string[] = [];
  const lines: TariffLineData[] = [];
  const seen = new Set<string>();
  let stack: Level[] = [];

  const report = (message: string): void => {
    if (problems.length < HTS_MAX_PROBLEMS) {
      problems.push(message);
    }
  };

  for (const [index, record] of parsed.entries()) {
    const number = index + 1;
    if (typeof record !== "object" || record === null || Array.isArray(record)) {
      report(`Record ${number} is not an object`);
      continue;
    }
    const description: unknown = "description" in record ? record.description : undefined;
    const indent = readIndent("indent" in record ? record.indent : undefined);
    const htsno: unknown = "htsno" in record ? record.htsno : undefined;
    if (typeof description !== "string") {
      report(`Record ${number} has no text field "description"`);
      continue;
    }
    if (indent === undefined) {
      report(`Record ${number} has no whole number field "indent"`);
      continue;
    }
    if (htsno !== undefined && htsno !== null && typeof htsno !== "string") {
      report(`Record ${number} has a field "htsno" that is not text`);
      continue;
    }

    const title = cleanDescription(description);
    stack = stack.filter((level) => level.indent < indent);
    const ancestors = stack.map((level) => level.text).filter((part) => part !== "");
    stack.push({ indent, text: title });

    const dotted = typeof htsno === "string" ? htsno.trim() : "";
    if (dotted === "") {
      continue;
    }
    if (!HTS_NUMBER.test(dotted)) {
      report(`Record ${number} has a field "htsno" in an unexpected format`);
      continue;
    }
    const code = dotted.replaceAll(".", "");
    if (seen.has(code)) {
      report(`Record ${number} repeats a code of an earlier record`);
      continue;
    }
    seen.add(code);
    lines.push({
      code,
      title,
      fullTitle: [...ancestors, title].filter((part) => part !== "").join(" > "),
      ancestors,
      isLeaf: code.length === HTS_LEAF_LENGTH,
      position: lines.length + 1,
    });
  }

  if (problems.length === 0 && !lines.some((line) => line.isLeaf)) {
    problems.push(`The file has no ${HTS_LEAF_LENGTH} digit lines`);
  }
  if (problems.length > 0) {
    throw new TariffParseError(problems);
  }
  return lines;
}
