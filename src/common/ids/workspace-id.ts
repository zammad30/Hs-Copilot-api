declare const workspaceIdBrand: unique symbol;

// A workspace id that was checked once. Repository methods take this type, so a
// plain string (for example a value from a request body) does not compile.
export type WorkspaceId = string & { readonly [workspaceIdBrand]: true };

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Call it where the id comes from a trusted place (the session). A bad value
// there is a bug, so it throws. The message never repeats the value.
export function parseWorkspaceId(value: unknown): WorkspaceId {
  if (typeof value !== "string" || !UUID_V4.test(value)) {
    throw new TypeError("Invalid workspace id");
  }
  return value as WorkspaceId;
}
