import { Body, Controller, Get, Module, Post } from "@nestjs/common";
import { z } from "zod";
import { strictObject } from "../../src/common/pipes/strict-object.js";

const demoSchema = strictObject({ name: z.string().min(1), age: z.number().int().optional() });
type DemoBody = z.infer<typeof demoSchema>;

// Routes that exist only in tests, to exercise the pipe and the filter.
@Controller("test-support")
class TestRoutesController {
  @Post("validate")
  validate(@Body({ schema: demoSchema }) body: DemoBody): DemoBody {
    return body;
  }

  @Get("boom")
  boom(): never {
    throw new Error("secret internal detail");
  }
}

@Module({ controllers: [TestRoutesController] })
export class TestRoutesModule {}
