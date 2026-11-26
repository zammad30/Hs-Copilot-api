import { z } from "zod";

// z.strictObject (and a catchall of z.never(), which zod treats the same way)
// reports one issue at the parent path with its own message. The contract wants
// one issue per unknown key (path = the key, message "Unknown field"), so the
// catchall is a schema that always fails and zod runs it once per unknown key.
// Its inferred type would add an index signature that turns every known
// property into never, so the result is typed as a plain strict object, which
// it behaves like.
const REJECT_UNKNOWN_FIELD = z.unknown().refine(() => false, { error: "Unknown field" });

export function strictObject<T extends z.ZodRawShape>(shape: T): z.ZodObject<T, z.core.$strict> {
  const schema: unknown = z.object(shape).catchall(REJECT_UNKNOWN_FIELD);
  return schema as z.ZodObject<T, z.core.$strict>;
}
