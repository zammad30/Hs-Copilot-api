import { Controller, Get } from "@nestjs/common";
import { Public } from "../../common/decorators/public.decorator.js";
import { HealthService } from "./health.service.js";
import type { HealthStatus } from "./health.service.js";

@Controller("health")
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Public()
  @Get()
  async check(): Promise<HealthStatus> {
    return this.healthService.check();
  }
}
