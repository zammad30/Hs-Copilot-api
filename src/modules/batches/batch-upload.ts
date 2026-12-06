import { UnsupportedMediaTypeException } from "@nestjs/common";
import type { MulterOptions } from "@nestjs/platform-express/multer/interfaces/multer-options.interface.js";
import { BATCH_FILENAME_MAX } from "../../common/classification/classification-constants.js";

// The part of an uploaded file that this API reads. A local interface, so no
// @types/multer is needed. The file is kept in memory (at most 5 MB).
export interface UploadedCsvFile {
  readonly originalname: string;
  readonly mimetype: string;
  readonly size: number;
  readonly buffer: Buffer;
}

export const BATCH_FILE_MAX_BYTES = 5 * 1024 * 1024;

const CSV_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "text/csv",
  "application/csv",
  "application/vnd.ms-excel",
  "text/plain",
]);

// A file is accepted as a CSV by its name or by its declared type: browsers and
// operating systems disagree about the type of a .csv file (Windows says
// application/vnd.ms-excel). What is inside is checked by the parser.
export function isCsvUpload(filename: string, mediaType: string): boolean {
  const type = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return /\.csv$/i.test(filename) || CSV_MEDIA_TYPES.has(type);
}

// The name that is stored and shown: no directory part, no control characters, at
// most BATCH_FILENAME_MAX characters, never empty.
export function sanitizeFilename(original: string): string {
  const last = original.split(/[\\/]/).at(-1) ?? "";
  const cleaned = Array.from(last)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code > 0x1f && code !== 0x7f;
    })
    .join("")
    .trim();
  const cut = Array.from(cleaned).slice(0, BATCH_FILENAME_MAX).join("").trim();
  return cut === "" ? "upload.csv" : cut;
}

interface FilterFile {
  readonly originalname: string;
  readonly mimetype: string;
}

// The limits and the type filter of the upload (contract, Batches and CSV). The
// filter runs when the file part starts, before its data is read, so a file of the
// wrong type is 415 even when it is also too large (the contract order is 415,
// then 413). A file over the limit is the 413 that Nest maps from multer. Only one
// file and a few small text fields are accepted. The file name is read as UTF-8.
export const batchUploadOptions: MulterOptions = {
  limits: {
    fileSize: BATCH_FILE_MAX_BYTES,
    files: 1,
    fields: 5,
    fieldSize: 16 * 1024,
    parts: 8,
  },
  defParamCharset: "utf8",
  fileFilter: (
    _request: unknown,
    file: FilterFile,
    callback: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    if (isCsvUpload(file.originalname, file.mimetype)) {
      callback(null, true);
      return;
    }
    callback(new UnsupportedMediaTypeException(), false);
  },
};
