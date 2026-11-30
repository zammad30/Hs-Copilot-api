import {
  PASSWORD_HASH_LOG_N_MAX,
  PASSWORD_HASH_LOG_N_MIN,
} from "../../config/password-hash-limits.js";

// Stored form: $scrypt$ln=17,r=8,p=1$<salt>$<hash>, base64 without padding.
// Pure functions only, so the format is testable without running scrypt.
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
export const SALT_BYTES = 16;
export const KEY_BYTES = 32;

// A real hash is about 90 characters. Anything much longer is not ours.
const MAX_STORED_HASH_LENGTH = 200;

const PHC_PATTERN = /^\$scrypt\$ln=([1-9]\d?),r=([1-9]\d?),p=([1-9]\d?)\$([^$]+)\$([^$]+)$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+$/;

export interface ParsedHash {
  readonly logN: number;
  readonly salt: Buffer;
  readonly key: Buffer;
}

function encodeBase64(bytes: Buffer): string {
  return bytes.toString("base64").replace(/=+$/, "");
}

// Accepts only the canonical unpadded form, so one hash has one spelling.
function decodeBase64(text: string): Buffer | undefined {
  if (!BASE64_PATTERN.test(text)) {
    return undefined;
  }
  const bytes = Buffer.from(text, "base64");
  return encodeBase64(bytes) === text ? bytes : undefined;
}

export function formatHash(logN: number, salt: Buffer, key: Buffer): string {
  return `$scrypt$ln=${logN},r=${SCRYPT_R},p=${SCRYPT_P}$${encodeBase64(salt)}$${encodeBase64(key)}`;
}

// Returns undefined for anything that is not a well-formed hash with parameters
// inside our limits. It never throws, and it never runs scrypt, so a bad row
// cannot cause a large allocation.
export function parseHash(stored: string): ParsedHash | undefined {
  if (stored.length > MAX_STORED_HASH_LENGTH) {
    return undefined;
  }
  const match = PHC_PATTERN.exec(stored);
  if (match === null) {
    return undefined;
  }
  const [, logNText, rText, pText, saltText, keyText] = match;
  if (
    logNText === undefined ||
    rText === undefined ||
    pText === undefined ||
    saltText === undefined ||
    keyText === undefined
  ) {
    return undefined;
  }
  const logN = Number(logNText);
  if (logN < PASSWORD_HASH_LOG_N_MIN || logN > PASSWORD_HASH_LOG_N_MAX) {
    return undefined;
  }
  if (Number(rText) !== SCRYPT_R || Number(pText) !== SCRYPT_P) {
    return undefined;
  }
  const salt = decodeBase64(saltText);
  const key = decodeBase64(keyText);
  if (salt?.length !== SALT_BYTES || key?.length !== KEY_BYTES) {
    return undefined;
  }
  return { logN, salt, key };
}

// r and p are fixed by parseHash, so only the cost can differ.
export function needsRehash(parsed: ParsedHash, currentLogN: number): boolean {
  return parsed.logN !== currentLogN;
}
