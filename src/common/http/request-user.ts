import type { Role } from "../decorators/roles.decorator.js";
import type { WorkspaceId } from "../ids/workspace-id.js";

// The person behind a request, as the AuthGuard found them. It has no token, no
// hash and no session times.
export interface AuthenticatedUser {
  readonly userId: string;
  readonly workspaceId: WorkspaceId;
  readonly email: string;
  readonly name: string;
  readonly role: Role;
  readonly workspaceName: string;
}

// Kept beside the request, not on it: a client cannot fill a WeakMap through
// the body, the query or the headers, and no type augmentation is needed.
const USERS = new WeakMap<object, AuthenticatedUser>();

export function setRequestUser(request: object, user: AuthenticatedUser): void {
  USERS.set(request, user);
}

export function getRequestUser(request: object): AuthenticatedUser | undefined {
  return USERS.get(request);
}

// For code that only runs behind the guard. A missing user means a route that
// is public or has no guard, which is a bug in the route, so it throws.
export function requireRequestUser(request: object): AuthenticatedUser {
  const user = USERS.get(request);
  if (user === undefined) {
    throw new Error("No signed-in user on this request: is the route public?");
  }
  return user;
}
