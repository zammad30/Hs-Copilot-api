import { z } from "zod";
import { ROLES } from "../../common/decorators/roles.decorator.js";
import { listResponseSchema } from "../../common/http/pagination.js";
import { strictObject } from "../../common/pipes/strict-object.js";
import type { MemberRow } from "./members.repository.js";

// The Member of the contract. It has no inviteToken: only the invite endpoint
// (task 3k) returns one, through its own schema. z.object drops unknown keys, so
// nothing else can reach a response through this schema.
export const memberResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
  status: z.enum(["active", "invited"]),
  lastActiveAt: z.string().optional(),
});

export type MemberResponse = z.infer<typeof memberResponseSchema>;

// Body of PATCH /members/:id. Only the role: any other field is 422.
export const updateMemberRoleSchema = strictObject({ role: z.enum(ROLES) });

export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;

export const memberListResponseSchema = listResponseSchema(memberResponseSchema);

export type MemberListResponse = z.infer<typeof memberListResponseSchema>;

// lastActiveAt is absent while the member is invited (contract, Types). An active
// member who never made a request has none either.
export function toMemberResponse(row: MemberRow): MemberResponse {
  const response: MemberResponse = {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
  };
  if (row.status === "active" && row.lastActiveAt !== null) {
    response.lastActiveAt = row.lastActiveAt.toISOString();
  }
  return response;
}
