import { Module } from "@nestjs/common";
import { TariffService } from "./tariff.service.js";

// Not global. Phase 5 has the sample implementation only, Phase 7 adds the real
// tariff data behind the same service. Used by classifications.
@Module({
  providers: [TariffService],
  exports: [TariffService],
})
export class TariffModule {}
