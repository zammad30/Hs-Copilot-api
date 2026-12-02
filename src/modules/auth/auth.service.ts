import { Injectable } from "@nestjs/common";
import { resetResponseSchema } from "./auth.schemas.js";
import type { ResetResponse } from "./auth.schemas.js";

@Injectable()
export class AuthService {
  // Demo mode (docs/decisions.md): the answer is the same for every email, no
  // email is sent and there is no second step. It takes no email and has no
  // repository, so it cannot tell whether an address exists.
  requestPasswordReset(): ResetResponse {
    return resetResponseSchema.parse({ ok: true });
  }
}
