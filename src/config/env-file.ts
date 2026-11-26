// The .env file is a development convenience only. A host (Render) sets real
// variables, and tests must not depend on a developer's file.
export function shouldLoadEnvFile(raw: NodeJS.ProcessEnv): boolean {
  return raw.NODE_ENV === undefined || raw.NODE_ENV === "" || raw.NODE_ENV === "development";
}
