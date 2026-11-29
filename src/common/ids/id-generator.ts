import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";

// The one place that makes record ids (lowercase UUID v4). Tests replace it to
// get fixed ids. The database default gen_random_uuid() is only a safety net.
@Injectable()
export class IdGenerator {
  newId(): string {
    return randomUUID();
  }
}
