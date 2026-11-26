import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import { configureApp } from "./app.setup.js";
import { parseCorsOrigins } from "./config/cors.js";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  // 1b replaces this direct read with validated config.
  configureApp(app, { corsOrigins: parseCorsOrigins(process.env.CORS_ORIGINS) });
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
