import { Logger } from "@nestjs/common";
import type { Response } from "express";
import { readDatabaseErrorCode } from "../errors/error-code.js";

const logger = new Logger("AfterResponse");

// Runs background work after the response was sent (`finish`), so it can never
// slow or change the response. Used for the cleanup after write requests. The task
// should not reject, the catch is a last resort and logs the error code only,
// never a message (it can hold SQL or parameters).
export function runAfterResponse(
  response: Response,
  label: string,
  task: () => Promise<void>,
): void {
  response.once("finish", () => {
    task().catch((error: unknown) => {
      logger.error(`${label} failed (code ${readDatabaseErrorCode(error) ?? "none"})`);
    });
  });
}
