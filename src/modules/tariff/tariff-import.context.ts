import type { DynamicModule } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { AppConfig } from "../../config/app-config.js";
import { AppConfigModule } from "../../config/app-config.module.js";
import { DatabaseModule } from "../../database/database.module.js";
import { TariffImportModule } from "./tariff-import.module.js";
import { TariffImportService } from "./tariff-import.service.js";

export interface TariffImportContext {
  readonly service: TariffImportService;
  // Closes the application context, which ends the database pool.
  close(): Promise<void>;
}

// Builds the Nest application context of the import (no HTTP server) the way
// seed.context.ts does. The logger is off, so the command prints only its own text.
// This is the second file that may import src/database (docs/architecture.md section
// 4, rule 4).
export async function createTariffImportContext(config: AppConfig): Promise<TariffImportContext> {
  const root: DynamicModule = {
    module: TariffImportModule,
    imports: [AppConfigModule.forRoot(config), DatabaseModule.forRoot(config.database)],
  };
  const context = await NestFactory.createApplicationContext(root, {
    logger: false,
    abortOnError: false,
  });
  return {
    service: context.get(TariffImportService),
    close: () => context.close(),
  };
}
