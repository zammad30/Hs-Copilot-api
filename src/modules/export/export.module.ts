import { Module } from "@nestjs/common";
import { ClockModule } from "../../common/time/clock.module.js";
import { ClassificationsModule } from "../classifications/classifications.module.js";
import { ExportController } from "./export.controller.js";
import { ExportService } from "./export.service.js";
import { ExportLimits } from "./export-limits.js";

// Not global, no repository: the rows come through ClassificationsModule, which owns
// the table. Nothing below imports this module, so there is no cycle.
@Module({
  imports: [ClockModule, ClassificationsModule],
  controllers: [ExportController],
  providers: [ExportService, ExportLimits],
})
export class ExportModule {}
