import { existsSync } from "node:fs";
import { Logger } from "@nestjs/common";
import { createApp } from "./app.factory.js";
import type { AppConfig } from "./config/app-config.js";
import { shouldLoadEnvFile } from "./config/env-file.js";
import { ConfigError, loadEnv } from "./config/load-env.js";

const logger = new Logger("Bootstrap");

function readConfig(): AppConfig | undefined {
  if (shouldLoadEnvFile(process.env) && existsSync(".env")) {
    process.loadEnvFile();
  }
  try {
    return loadEnv(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      logger.error(error.message);
      return undefined;
    }
    throw error;
  }
}

async function bootstrap(): Promise<void> {
  const config = readConfig();
  if (config === undefined) {
    process.exitCode = 1;
    return;
  }
  const app = await createApp(config);
  app.enableShutdownHooks();
  await app.listen(config.port);
  logger.log(`Listening on port ${config.port} (${config.nodeEnv})`);
}
await bootstrap();
