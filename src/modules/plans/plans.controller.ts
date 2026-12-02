import { Controller, Get, Header } from "@nestjs/common";
import { Public } from "../../common/decorators/public.decorator.js";
import { PlanCatalog } from "./plan-catalog.js";
import { plansResponseSchema } from "./plans.schemas.js";
import type { PlansResponse } from "./plans.schemas.js";

@Controller("plans")
export class PlansController {
  constructor(private readonly catalog: PlanCatalog) {}

  // Public and cacheable for every caller. The header replaces the global
  // no-store of this one handler on success only, so errors stay no-store. The
  // response carries no cookie and the guard never reads one on a public route.
  // X-Request-Id stays per response, so a cached copy carries an old id.
  @Public()
  @Get()
  @Header("Cache-Control", "public, max-age=300")
  list(): PlansResponse {
    return plansResponseSchema.parse({ items: this.catalog.list() });
  }
}
