import { Injectable } from "@nestjs/common";

// The only place that reads the system clock. Code that needs the time injects
// Clock, so tests can replace it with a fake and never depend on real time.
@Injectable()
export class Clock {
  now(): Date {
    return new Date();
  }
}
