// Limits of the scrypt cost parameter. Shared by the env schema (what an
// operator may set) and the password hasher (what a stored hash may claim), so
// the two cannot drift apart. The maximum bounds memory at about 256 MiB per hash.
export const PASSWORD_HASH_LOG_N_MIN = 10;
export const PASSWORD_HASH_LOG_N_MAX = 18;
export const PASSWORD_HASH_LOG_N_DEFAULT = 17;
export const PASSWORD_HASH_LOG_N_PRODUCTION_MIN = 15;
