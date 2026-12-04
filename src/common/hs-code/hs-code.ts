import type { Jurisdiction } from "../jurisdictions/jurisdiction.js";

// Import code lengths in digits per destination (contract, Destinations). The EU
// also accepts the 8 digit CN level.
const ALLOWED_LENGTHS: Readonly<Record<Jurisdiction, readonly number[]>> = {
  US_HTS: [10],
  EU_CN: [8, 10],
  UK_UKGT: [10],
  CA_CCT: [10],
  AU_WT: [10],
  TR_GTIP: [12],
};

// The longest input that is looked at. A real code with separators is far
// shorter, so anything longer is not a code.
const MAX_INPUT_LENGTH = 64;

// Digits only, or undefined. Dots, spaces and hyphens are separators and are
// ignored (contract, Conventions). Any other character makes it not a code.
export function normalizeHsCode(input: string): string | undefined {
  if (input.length > MAX_INPUT_LENGTH) {
    return undefined;
  }
  const digits = input.replace(/[ .-]/g, "");
  return /^[0-9]+$/.test(digits) ? digits : undefined;
}

// The dotted form of the API: the first 4 digits, a dot, the next 2, a dot, then
// the rest (8518.30.0000). Shorter codes keep as many groups as they have digits.
export function formatHsCode(digits: string): string {
  if (digits.length <= 4) {
    return digits;
  }
  if (digits.length <= 6) {
    return `${digits.slice(0, 4)}.${digits.slice(4)}`;
  }
  return `${digits.slice(0, 4)}.${digits.slice(4, 6)}.${digits.slice(6)}`;
}

export type ImportCodeCheck =
  | { readonly isValid: true; readonly digits: string }
  | { readonly isValid: false; readonly message: string };

function describeLengths(lengths: readonly number[]): string {
  return `Code must have ${lengths.join(" or ")} digits`;
}

// The length rule of the destination only. Once real tariff data exists (Phase
// 7) a code that is not in the tariff is refused too, in the tariff module.
export function checkImportCode(jurisdiction: Jurisdiction, input: string): ImportCodeCheck {
  const digits = normalizeHsCode(input);
  if (digits === undefined) {
    return { isValid: false, message: "Invalid code format" };
  }
  const lengths = ALLOWED_LENGTHS[jurisdiction];
  if (!lengths.includes(digits.length)) {
    return { isValid: false, message: describeLengths(lengths) };
  }
  return { isValid: true, digits };
}

// The full import code length of a destination: the first 6 digits are the
// international HS code, the rest is national (contract, Destinations).
export function importCodeLength(jurisdiction: Jurisdiction): number {
  return Math.max(...ALLOWED_LENGTHS[jurisdiction]);
}

// A sample code: real first 6 digits and placeholder national digits (contract,
// Destinations, mock rule). Never present it as a real tariff code.
export function toSampleImportCode(hs6: string, jurisdiction: Jurisdiction): string {
  return hs6.padEnd(importCodeLength(jurisdiction), "0");
}
