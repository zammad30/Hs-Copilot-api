import { Module } from "@nestjs/common";
import { TariffRepository } from "./tariff.repository.js";
import { TariffService } from "./tariff.service.js";

// Not global. The repository stays private, other modules use the service. Used by
// classifications, agent-runs and the seed. The import command has its own module
// (tariff-import.module.ts) and is never part of the app.
@Module({
  providers: [TariffRepository, TariffService],
  exports: [TariffService],
})
export class TariffModule {}
