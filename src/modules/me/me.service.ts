import { Injectable } from "@nestjs/common";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { SessionService } from "../auth/session.service.js";
import { meResponseSchema, updateMeResponseSchema } from "./me.schemas.js";
import type { MeResponse, UpdateMeInput, UpdateMeResponse } from "./me.schemas.js";

@Injectable()
export class MeService {
  constructor(private readonly sessions: SessionService) {}

  // Everything comes from the session lookup of the guard, no extra query.
  get(user: AuthenticatedUser): MeResponse {
    return meResponseSchema.parse({
      userId: user.userId,
      email: user.email,
      name: user.name,
      workspaces: [{ id: user.workspaceId, name: user.workspaceName, role: user.role }],
    });
  }

  async updateName(user: AuthenticatedUser, input: UpdateMeInput): Promise<UpdateMeResponse> {
    await this.sessions.updateUserName(user, input.name);
    return updateMeResponseSchema.parse({ name: input.name });
  }
}
