import { Injectable, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Clock } from "./clock.js";
import { ClockModule } from "./clock.module.js";

@Injectable()
class NeedsTime {
  constructor(readonly clock: Clock) {}
}

@Module({ imports: [ClockModule], providers: [NeedsTime] })
class ConsumerModule {}

@Module({ providers: [NeedsTime] })
class ConsumerWithoutImport {}

describe("ClockModule", () => {
  it("gives a consumer that imports it a Clock", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ConsumerModule] }).compile();
    expect(moduleRef.get(NeedsTime).clock).toBeInstanceOf(Clock);
  });

  it("is not global: a module that does not import it gets no Clock", async () => {
    const build = Test.createTestingModule({
      imports: [ClockModule, ConsumerWithoutImport],
    }).compile();
    await expect(build).rejects.toThrow();
  });
});
