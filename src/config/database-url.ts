const MAX_DATABASE_URL_LENGTH = 2048;

export function isPostgresUrl(value: string): boolean {
  if (value.length > MAX_DATABASE_URL_LENGTH || !URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  return (url.protocol === "postgres:" || url.protocol === "postgresql:") && url.hostname !== "";
}

// pg treats require, prefer and verify-ca as verify-full today but plans to
// weaken them in the next major version, so production names the strict mode.
export function hasVerifyFull(value: string): boolean {
  return URL.canParse(value) && new URL(value).searchParams.get("sslmode") === "verify-full";
}
