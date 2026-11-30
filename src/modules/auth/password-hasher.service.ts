import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { readErrorCode } from "../../common/errors/error-code.js";
import { APP_CONFIG } from "../../config/app-config.js";
import type { AppConfig } from "../../config/app-config.js";
import {
  KEY_BYTES,
  SALT_BYTES,
  SCRYPT_P,
  SCRYPT_R,
  formatHash,
  needsRehash,
  parseHash,
} from "./password-hash-format.js";
import type { ParsedHash } from "./password-hash-format.js";
import { Semaphore } from "./semaphore.js";

// Each hash can use up to 256 MiB, so only two run at the same time.
const MAX_CONCURRENT_HASHES = 2;

// The boundary schemas allow at most 128 characters. NFKC can make a string
// longer, so the hasher keeps a wider guard of its own.
const MAX_PASSWORD_LENGTH = 1024;

const EXTRA_MEMORY_BYTES = 1024 * 1024;

export interface VerifyResult {
  readonly isValid: boolean;
  readonly needsRehash: boolean;
}

// The message is fixed and there is no cause: neither may hold a password, a
// salt or a hash.
export class PasswordHashError extends Error {
  constructor() {
    super("Password hashing failed");
    this.name = "PasswordHashError";
  }
}

function deriveKey(
  password: string,
  salt: Buffer,
  logN: number,
  keyLength: number,
): Promise<Buffer> {
  const cost = 2 ** logN;
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      Buffer.from(password.normalize("NFKC"), "utf8"),
      salt,
      keyLength,
      {
        N: cost,
        r: SCRYPT_R,
        p: SCRYPT_P,
        // Node's default of 32 MiB is below what N=2^17 needs.
        maxmem: 128 * SCRYPT_R * (cost + SCRYPT_P + 2) + EXTRA_MEMORY_BYTES,
      },
      (error, key) => {
        if (error === null) {
          resolve(key);
        } else {
          reject(error);
        }
      },
    );
  });
}

@Injectable()
export class PasswordHasher {
  private readonly logger = new Logger(PasswordHasher.name);
  private readonly limiter = new Semaphore(MAX_CONCURRENT_HASHES);
  private readonly logN: number;
  // Random bytes at the configured cost. Nobody knows a password for it, and
  // building it costs no hashing.
  private readonly dummy: ParsedHash;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.logN = config.passwordHash.logN;
    this.dummy = { logN: this.logN, salt: randomBytes(SALT_BYTES), key: randomBytes(KEY_BYTES) };
  }

  async hash(password: string): Promise<string> {
    if (password.length > MAX_PASSWORD_LENGTH) {
      throw new PasswordHashError();
    }
    const salt = randomBytes(SALT_BYTES);
    try {
      const key = await this.derive(password, salt, this.logN, KEY_BYTES);
      return formatHash(this.logN, salt, key);
    } catch (error) {
      this.logFailure(error);
      throw new PasswordHashError();
    }
  }

  // Never throws. A malformed hash, a wrong password and a scrypt failure all
  // give isValid false. needsRehash is true only after a correct password.
  async verify(password: string, storedHash: string): Promise<VerifyResult> {
    const invalid: VerifyResult = { isValid: false, needsRehash: false };
    if (password.length > MAX_PASSWORD_LENGTH) {
      return invalid;
    }
    const parsed = parseHash(storedHash);
    if (parsed === undefined) {
      return invalid;
    }
    try {
      const derived = await this.derive(password, parsed.salt, parsed.logN, parsed.key.length);
      const isValid = timingSafeEqual(derived, parsed.key);
      return { isValid, needsRehash: isValid && needsRehash(parsed, this.logN) };
    } catch (error) {
      this.logFailure(error);
      return invalid;
    }
  }

  // Same work as a real verify, so an unknown email takes as long as a known one.
  async verifyAgainstDummy(password: string): Promise<void> {
    if (password.length > MAX_PASSWORD_LENGTH) {
      return;
    }
    try {
      const derived = await this.derive(password, this.dummy.salt, this.dummy.logN, KEY_BYTES);
      timingSafeEqual(derived, this.dummy.key);
    } catch (error) {
      this.logFailure(error);
    }
  }

  private derive(password: string, salt: Buffer, logN: number, keyLength: number): Promise<Buffer> {
    return this.limiter.run(() => deriveKey(password, salt, logN, keyLength));
  }

  // Only the error code is logged. The message can echo parameters or input.
  private logFailure(error: unknown): void {
    this.logger.error(`scrypt failed (code ${readErrorCode(error) ?? "none"})`);
  }
}
