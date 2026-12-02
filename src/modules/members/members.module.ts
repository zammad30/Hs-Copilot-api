import { Module } from "@nestjs/common";
import { MembersController } from "./members.controller.js";
import { MemberRepository } from "./members.repository.js";
import { MembersService } from "./members.service.js";

// Not global. The repository stays private, other modules use the service.
@Module({
  controllers: [MembersController],
  providers: [MemberRepository, MembersService],
  exports: [MembersService],
})
export class MembersModule {}
