import { Injectable } from "@nestjs/common";

export const EXPORT_MAX_ROWS = 10_000;
export const EXPORT_CHUNK_SIZE = 1000;

// The limits as a provider with plain fields, so a test can lower them and show the
// truncation and the chunking with a few rows. Production never changes them.
@Injectable()
export class ExportLimits {
  maxRows = EXPORT_MAX_ROWS;
  chunkSize = EXPORT_CHUNK_SIZE;
}
