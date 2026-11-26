import { StandardSchemaValidationPipe } from "@nestjs/common";
import { ValidationFailedError } from "../errors/app-error.js";
import { mapIssues } from "./validation-issues.js";

export function createSchemaValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    exceptionFactory: (issues) => new ValidationFailedError(mapIssues(issues)),
  });
}
