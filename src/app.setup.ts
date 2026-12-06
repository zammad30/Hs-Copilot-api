import type { NestExpressApplication } from "@nestjs/platform-express";
import { AllExceptionsFilter } from "./common/filters/all-exceptions.filter.js";
import { jsonContentTypeMiddleware } from "./common/http/json-content-type.middleware.js";
import { noStoreMiddleware } from "./common/http/no-store.middleware.js";
import { createOriginCheckMiddleware } from "./common/http/origin-check.middleware.js";
import { requestIdMiddleware } from "./common/http/request-id.middleware.js";
import { createSchemaValidationPipe } from "./common/pipes/schema-validation.pipe.js";
import type { AppConfig } from "./config/app-config.js";

export const GLOBAL_PREFIX = "api/v1";
export const JSON_BODY_LIMIT = "100kb";

// The app must be created with { bodyParser: false }: the JSON parser is
// registered here, after the request id and content type middleware, so an
// error from the parser still carries X-Request-Id. Use createApp, not this
// function, to build an app.
export function configureApp(app: NestExpressApplication, config: AppConfig): void {
  app.disable("x-powered-by");
  // Decides what req.ip is: the socket address at 0, or the address N proxies
  // back from the right of X-Forwarded-For. A count that is too high lets a
  // client choose its own address (docs/deploy-checklist.md).
  app.set("trust proxy", config.trustProxyHops);
  app.setGlobalPrefix(GLOBAL_PREFIX);
  app.use(requestIdMiddleware);
  app.use(noStoreMiddleware);
  app.enableCors({
    origin: [...config.corsOrigins],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    // The export download needs the file name and the truncation flag in the browser.
    exposedHeaders: ["X-Request-Id", "Retry-After", "Content-Disposition", "X-Export-Truncated"],
  });
  // After CORS (which answers the preflight itself) and before the content type
  // check and the body parser, so a bad Origin gets 403 before any 400 or 413.
  app.use(createOriginCheckMiddleware(config.corsOrigins));
  app.use(jsonContentTypeMiddleware);
  app.useBodyParser("json", { limit: JSON_BODY_LIMIT });
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(createSchemaValidationPipe());
}
