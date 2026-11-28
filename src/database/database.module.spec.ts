import { Test } from "@nestjs/testing";
import type { Pool } from "pg";
import { loadEnv } from "../config/load-env.js";
import { DatabaseModule } from "./database.module.js";
import { DATABASE } from "./database.tokens.js";

const config = loadEnv({
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://u:p@127.0.0.1:1/db",
}).database;

describe("DatabaseModule", () => {
  it("provides the Drizzle handle and closes the module cleanly", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule.forRoot(config)],
    }).compile();
    expect(moduleRef.get(DATABASE)).toBeDefined();
    await moduleRef.close();
  });

  it("closes the pool on application shutdown", async () => {
    const end = vi.fn().mockResolvedValue(undefined);
    await new DatabaseModule({ end } as unknown as Pool).onApplicationShutdown();
    expect(end).toHaveBeenCalledTimes(1);
  });
});
