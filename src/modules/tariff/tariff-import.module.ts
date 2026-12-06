import { Module } from "@nestjs/common";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { ClockModule } from "../../common/time/clock.module.js";
import { TariffImportService } from "./tariff-import.service.js";
import { TariffRepository } from "./tariff.repository.js";

// Only for the db:tariff-import command, never imported by AppModule. It does not
// import DatabaseModule: tariff-import.context.ts adds the database and the config,
// the way seed.context.ts does for the seed.
@Module({
  imports: [ClockModule],
  providers: [TariffRepository, TariffImportService, IdGenerator],
})
export class TariffImportModule {}
