import { Logger } from "@nestjs/common";
import type { DatabaseConfig } from "../config/app-config.js";
import { createPool } from "./create-pool.js";

const config: DatabaseConfig = {
  url: "postgresql://u:p@127.0.0.1:1/db",
  poolMax: 3,
  connectionTimeoutMs: 4000,
  idleTimeoutMs: 5000,
};

describe("createPool", () => {
  it("passes the config to the pool and does not connect", async () => {
    const pool = createPool(config, new Logger("test"));
    expect(pool.options).toMatchObject({
      max: 3,
      connectionTimeoutMillis: 4000,
      idleTimeoutMillis: 5000,
    });
    expect(pool.totalCount).toBe(0);
    await pool.end();
  });

  it("handles idle client errors and logs only the code", async () => {
    const logger = new Logger("test");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const pool = createPool(config, logger);
    expect(pool.listenerCount("error")).toBe(1);
    pool.emit(
      "error",
      Object.assign(new Error("terminating connection for secret-user"), { code: "57P01" }),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = String(warn.mock.calls[0]?.[0]);
    expect(logged).toContain("57P01");
    expect(logged).not.toContain("secret-user");
    await pool.end();
  });
});
