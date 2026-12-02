import { Module } from "@nestjs/common";
import { ClockModule } from "../../common/time/clock.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { MembersController } from "./members.controller.js";
import { MemberRepository } from "./members.repository.js";
import { MembersService } from "./members.service.js";

// Not global. The repository stays private, other modules use the service.
@Module({
  imports: [AuthModule, ClockModule],
  controllers: [MembersController],
  providers: [MemberRepository, MembersService],
  exports: [MembersService],
})
export class MembersModule {}
