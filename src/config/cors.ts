export function parseCorsOrigins(raw: string | undefined): string[] {
  if (raw === undefined) {
    return [];
  }
  const origins = raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return [...new Set(origins)];
}
