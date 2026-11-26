import type { NestExpressApplication } from "@nestjs/platform-express";
import { AllExceptionsFilter } from "./common/filters/all-exceptions.filter.js";
import { jsonContentTypeMiddleware } from "./common/http/json-content-type.middleware.js";
import { noStoreMiddleware } from "./common/http/no-store.middleware.js";
import { requestIdMiddleware } from "./common/http/request-id.middleware.js";
import { createSchemaValidationPipe } from "./common/pipes/schema-validation.pipe.js";

export interface AppSetupOptions {
  corsOrigins: readonly string[];
}

export const GLOBAL_PREFIX = "api/v1";
export const JSON_BODY_LIMIT = "100kb";

// The app must be created with { bodyParser: false }: the JSON parser is
// registered here, after the request id and content type middleware, so an
// error from the parser still carries X-Request-Id.
export function configureApp(app: NestExpressApplication, options: AppSetupOptions): void {
  app.setGlobalPrefix(GLOBAL_PREFIX);
  app.use(requestIdMiddleware);
  app.use(noStoreMiddleware);
  app.enableCors({
    origin: [...options.corsOrigins],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    exposedHeaders: ["X-Request-Id"],
  });
  app.use(jsonContentTypeMiddleware);
  app.useBodyParser("json", { limit: JSON_BODY_LIMIT });
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(createSchemaValidationPipe());
}
