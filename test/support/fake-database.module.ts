import { Module } from "@nestjs/common";
import type { DynamicModule } from "@nestjs/common";
import { DATABASE } from "../../src/database/database.tokens.js";
import type { Database } from "../../src/database/database.tokens.js";

export type FakeExecute = () => Promise<unknown>;

// Stands in for DatabaseModule in tests that do not need a real database. Tests
// that do use createTestDatabase(). Only execute is faked, which is all the
// health ping uses.
@Module({})
export class FakeDatabaseModule {
  static forTest(execute: FakeExecute = () => Promise.resolve([])): DynamicModule {
    const fake = { execute } as unknown as Database;
    return {
      module: FakeDatabaseModule,
      global: true,
      providers: [{ provide: DATABASE, useValue: fake }],
      exports: [DATABASE],
    };
  }
}
