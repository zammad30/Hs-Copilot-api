import { ROLES } from "../../common/decorators/roles.decorator.js";
import { MEMBER_ROLES } from "../../database/schema/members.table.js";
import { isRoleAllowed } from "./role-check.js";

describe("isRoleAllowed", () => {
  it("allows every role when the route has no @Roles", () => {
    for (const role of ROLES) {
      expect(isRoleAllowed(undefined, role)).toBe(true);
    }
  });

  it("allows only the listed roles", () => {
    expect(isRoleAllowed(["admin"], "admin")).toBe(true);
    expect(isRoleAllowed(["admin"], "reviewer")).toBe(false);
    expect(isRoleAllowed(["reviewer", "admin"], "reviewer")).toBe(true);
    expect(isRoleAllowed(["reviewer", "admin"], "analyst")).toBe(false);
  });

  it("allows nobody for an empty list", () => {
    expect(isRoleAllowed([], "admin")).toBe(false);
  });
});

describe("ROLES", () => {
  it("stays equal to the roles of the members table", () => {
    expect([...ROLES]).toEqual([...MEMBER_ROLES]);
  });
});
