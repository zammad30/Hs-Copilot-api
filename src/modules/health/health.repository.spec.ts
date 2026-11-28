import type { Database } from "../../database/database.tokens.js";
import { HealthRepository } from "./health.repository.js";

describe("HealthRepository", () => {
  it("runs one statement on the database", async () => {
    const execute = vi.fn().mockResolvedValue([]);
    await new HealthRepository({ execute } as unknown as Database).ping();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("lets a database failure through to the caller", async () => {
    const execute = vi.fn().mockRejectedValue(new Error("down"));
    await expect(new HealthRepository({ execute } as unknown as Database).ping()).rejects.toThrow(
      "down",
    );
  });
});
