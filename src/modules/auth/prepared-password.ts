// A password that was hashed once, for a flow that must hash before it opens a
// transaction (sign-up, later accept-invite). Other modules only hold the
// handle and give it back to AuthService. The hash sits in a WeakMap that only
// this file and AuthService read, so it is not a property that a log, a JSON
// response or a spread could copy.
const hashes = new WeakMap<PreparedPassword, string>();

export class PreparedPassword {
  // Nominal marker: a plain object with the same shape does not satisfy the type.
  declare private readonly nominal: never;

  toJSON(): string {
    return "[prepared password]";
  }

  toString(): string {
    return "[prepared password]";
  }
}

export function createPreparedPassword(hash: string): PreparedPassword {
  const prepared = new PreparedPassword();
  hashes.set(prepared, hash);
  return prepared;
}

// For AuthService only.
export function readPreparedHash(prepared: PreparedPassword): string {
  const hash = hashes.get(prepared);
  if (hash === undefined) {
    throw new TypeError("Not a prepared password");
  }
  return hash;
}
