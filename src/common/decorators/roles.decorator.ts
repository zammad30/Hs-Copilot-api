import { SetMetadata } from "@nestjs/common";
import type { CustomDecorator } from "@nestjs/common";

// Same values as MEMBER_ROLES in the members table. common cannot import the
// schema, so a spec checks that the two lists stay equal.
export const ROLES = ["admin", "reviewer", "analyst"] as const;

export type Role = (typeof ROLES)[number];

export const ROLES_KEY = "roles";

// Limits a route to these roles. A route without @Roles allows every signed-in
// role. An empty list allows nobody.
export const Roles = (...roles: Role[]): CustomDecorator<string> => SetMetadata(ROLES_KEY, roles);
