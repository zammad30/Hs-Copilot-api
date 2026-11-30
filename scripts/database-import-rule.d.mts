export interface DatabaseImportViolation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

export const DATABASE_IMPORT_RULE: string;

export function findDatabaseImportViolations(
  filePath: string,
  text: string,
): DatabaseImportViolation[];
