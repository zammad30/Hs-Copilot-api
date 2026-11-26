import { HealthService } from "./health.service.js";

describe("HealthService", () => {
  it("reports ok", () => {
    expect(new HealthService().check()).toEqual({ status: "ok" });
  });
});
