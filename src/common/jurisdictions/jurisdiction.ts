// The one list of destinations (contract, Destinations). The CHECK on
// workspaces.default_jurisdiction and the workspace response schema both use it.
export const JURISDICTIONS = ["US_HTS", "EU_CN", "UK_UKGT", "CA_CCT", "AU_WT", "TR_GTIP"] as const;

export type Jurisdiction = (typeof JURISDICTIONS)[number];
