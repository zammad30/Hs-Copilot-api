import { Module } from "@nestjs/common";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { TokenGenerator } from "../../common/tokens/token-generator.js";
import { ClockModule } from "../../common/time/clock.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { PlansModule } from "../plans/plans.module.js";
import { MembersController } from "./members.controller.js";
import { MemberRepository } from "./members.repository.js";
import { MembersService } from "./members.service.js";

// Not global. The repository stays private, other modules use the service.
// IdGenerator and TokenGenerator are plain providers here, not global modules.
// PlansModule gives the plan catalog for the seat limit. This module never
// imports WorkspacesModule (docs/architecture.md, section 4, rule 2).
@Module({
  imports: [AuthModule, ClockModule, PlansModule],
  controllers: [MembersController],
  providers: [MemberRepository, MembersService, IdGenerator, TokenGenerator],
  exports: [MembersService],
})
export class MembersModule {}
