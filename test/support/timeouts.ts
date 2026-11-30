// A test or hook that creates or drops a database does real work in the shared
// Docker Postgres: CREATE DATABASE, the migrations and DROP DATABASE. Measured
// while other files run: up to about 5 seconds, more on a cold container. The
// Vitest defaults (5 s for a test, 10 s for a hook) are too tight for that.
export const DATABASE_TEST_TIMEOUT_MS = 30_000;
