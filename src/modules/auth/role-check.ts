import type { Role } from "../../common/decorators/roles.decorator.js";

// No list means the route has no @Roles: every signed-in role is allowed. A list
// that exists but is empty allows nobody.
export function isRoleAllowed(required: readonly Role[] | undefined, role: Role): boolean {
  return required === undefined || required.includes(role);
}
