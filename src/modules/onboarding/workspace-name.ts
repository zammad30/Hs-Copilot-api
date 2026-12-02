// The contract: "<name>'s workspace" cut to its first 80 characters and trimmed
// at the end. Characters are code points (Array.from), so a surrogate pair is
// never cut in half. The name is already trimmed and non-empty.
export const MAX_WORKSPACE_NAME_LENGTH = 80;

export function deriveWorkspaceName(name: string): string {
  return Array.from(`${name}'s workspace`).slice(0, MAX_WORKSPACE_NAME_LENGTH).join("").trimEnd();
}
