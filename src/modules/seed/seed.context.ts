import type { DynamicModule } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { AppConfig } from "../../config/app-config.js";
import { AppConfigModule } from "../../config/app-config.module.js";
import { DatabaseModule } from "../../database/database.module.js";
import { SeedModule } from "./seed.module.js";
import { SeedService } from "./seed.service.js";

export interface SeedContext {
  readonly service: SeedService;
  // Closes the application context, which ends the database pool.
  close(): Promise<void>;
}

// Builds the Nest application context of the seed (no HTTP server) the way
// app.factory.ts wires the app: the config and the database are added around the
// module. The logger is off, so the command prints only its own text. This is the
// one seed file that may import src/database (docs/architecture.md section 4,
// rule 4).
export async function createSeedContext(config: AppConfig): Promise<SeedContext> {
  const root: DynamicModule = {
    module: SeedModule,
    imports: [AppConfigModule.forRoot(config), DatabaseModule.forRoot(config.database)],
  };
  const context = await NestFactory.createApplicationContext(root, {
    logger: false,
    abortOnError: false,
  });
  return {
    service: context.get(SeedService),
    close: () => context.close(),
  };
}
