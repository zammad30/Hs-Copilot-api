import { Controller, Inject, Module, Post, Query } from "@nestjs/common";
import { Public } from "../../src/common/decorators/public.decorator.js";
import { DATABASE } from "../../src/database/database.tokens.js";
import type { Database } from "../../src/database/database.tokens.js";
import { TransactionRunner } from "../../src/database/transaction-runner.js";
import { TransactionProbeRepository } from "./transaction-probe.repository.js";

// Routes that exist only in tests: they use TransactionRunner inside real Nest
// requests, which the runner's own tests do not (docs/deploy-checklist.md).
@Public()
@Controller("tx-probe")
class TransactionProbeController {
  private readonly repository: TransactionProbeRepository;

  constructor(
    private readonly runner: TransactionRunner,
    @Inject(DATABASE) db: Database,
  ) {
    this.repository = new TransactionProbeRepository(db);
  }

  // Commits one workspace named by the query, after a pause that lets another
  // request run at the same time.
  @Post("commit")
  async commit(@Query("id") id: string, @Query("name") name: string): Promise<{ ok: true }> {
    await this.runner.run(async (tx) => {
      await this.repository.insertWorkspace(id, name, tx);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 50);
      });
    });
    return { ok: true };
  }

  // Inserts a row and then calls run again inside run. The inner call throws, so
  // the outer transaction rolls back and the row never appears.
  @Post("nested")
  async nested(@Query("id") id: string): Promise<{ ok: true }> {
    await this.runner.run(async (tx) => {
      await this.repository.insertWorkspace(id, "nested", tx);
      await this.runner.run(() => Promise.resolve());
    });
    return { ok: true };
  }
}

@Module({ controllers: [TransactionProbeController] })
export class TransactionRunnerRoutesModule {}
