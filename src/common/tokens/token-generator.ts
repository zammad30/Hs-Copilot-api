import { Injectable } from "@nestjs/common";
import { generateToken } from "./opaque-token.js";

// The one place that makes invite tokens, so a test can replace it with a fixed
// value. A plain provider in the module that needs it, not a global module.
@Injectable()
export class TokenGenerator {
  newToken(): string {
    return generateToken();
  }
}
