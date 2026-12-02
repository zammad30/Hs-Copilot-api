import { Module } from "@nestjs/common";
import { PlanCatalog } from "./plan-catalog.js";
import { PlansController } from "./plans.controller.js";

@Module({
  controllers: [PlansController],
  providers: [PlanCatalog],
  exports: [PlanCatalog],
})
export class PlansModule {}
