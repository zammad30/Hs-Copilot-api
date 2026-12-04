export interface SearchTerms {
  // An ILIKE pattern for the description: "contains", case-insensitive, with the
  // wildcards of the term escaped so a % or _ typed by a user matches itself.
  readonly descriptionPattern: string;
  // Present when the term is only digits, dots, spaces and hyphens: the term with
  // the separators removed, matched against the digits-only stored codes (contract,
  // Lists: `8518.30` finds `8518.30.0000`).
  readonly codeDigits?: string;
}

const CODE_LIKE = /^[0-9.\- ]+$/;

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (character) => `\\${character}`);
}

// The term is already trimmed and not empty (the query schema).
export function buildSearchTerms(term: string): SearchTerms {
  const descriptionPattern = `%${escapeLike(term)}%`;
  const digits = term.replace(/[ .-]/g, "");
  if (CODE_LIKE.test(term) && digits !== "") {
    return { descriptionPattern, codeDigits: digits };
  }
  return { descriptionPattern };
}
