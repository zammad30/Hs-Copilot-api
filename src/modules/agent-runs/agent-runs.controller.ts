import { Controller, Get, Param } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { AgentRunsService } from "./agent-runs.service.js";
import type { AgentRunResponse } from "./agent-runs.schemas.js";

// Every signed-in role can read a run (contract, Roles). `answer` and `retry`
// come with Phase 8, when a run can ask or fail.
@Controller("agent-runs")
export class AgentRunsController {
  constructor(private readonly agentRuns: AgentRunsService) {}

  @Get(":id")
  get(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string): Promise<AgentRunResponse> {
    return this.agentRuns.get(user.workspaceId, id);
  }
}
