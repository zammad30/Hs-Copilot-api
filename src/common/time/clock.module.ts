import { Module } from "@nestjs/common";
import { Clock } from "./clock.js";

// Not global: a module that needs the time imports ClockModule, like any other
// module (docs/architecture.md, module rule 6).
@Module({
  providers: [Clock],
  exports: [Clock],
})
export class ClockModule {}
