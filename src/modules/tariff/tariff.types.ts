// One coded line of a tariff edition, as parsed from a source file and as stored.
export interface TariffLineData {
  // Digits only, 2 to 10 of them.
  readonly code: string;
  readonly title: string;
  // The descriptions above the line and its own, joined with " > ".
  readonly fullTitle: string;
  // The descriptions above the line, outermost first.
  readonly ancestors: readonly string[];
  // A line a code can be imported under (the 10 digit line for the United States).
  readonly isLeaf: boolean;
  readonly position: number;
}
