import { Body, Controller, Get, Module, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { z } from "zod";
import { Public } from "../../src/common/decorators/public.decorator.js";
import { RateLimitedError } from "../../src/common/errors/app-error.js";
import {
  clearSessionCookie,
  readSessionToken,
  setSessionCookie,
} from "../../src/common/http/session-cookie.js";
import { strictObject } from "../../src/common/pipes/strict-object.js";

export const TEST_SESSION_TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
export const TEST_COOKIE_NOW = new Date("2026-03-04T05:06:07.000Z");

const demoSchema = strictObject({ name: z.string().min(1), age: z.number().int().optional() });
type DemoBody = z.infer<typeof demoSchema>;

// Routes that exist only in tests, to exercise the pipe and the filter. Public,
// because these tests are not about the session.
@Public()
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

  @Get("rate-limited")
  rateLimited(): never {
    throw new RateLimitedError(30);
  }

  // Cookie helpers through a real HTTP stack (test/cookie.e2e-spec.ts).
  @Get("cookie/set")
  setCookie(@Res({ passthrough: true }) res: Response): { ok: true } {
    setSessionCookie(res, TEST_SESSION_TOKEN, { isSecure: false, now: TEST_COOKIE_NOW });
    return { ok: true };
  }

  @Get("cookie/clear")
  clearCookie(@Res({ passthrough: true }) res: Response): { ok: true } {
    clearSessionCookie(res, { isSecure: false });
    return { ok: true };
  }

  // Returns the raw Cookie header the server saw, to show how Node joins
  // duplicate headers. Test only: the real routes never echo a header.
  @Get("cookie/read")
  readCookie(@Req() req: Request): { hasSession: boolean; seenHeader: string | null } {
    return {
      hasSession: readSessionToken(req.headers.cookie) !== undefined,
      seenHeader: req.headers.cookie ?? null,
    };
  }
}

@Module({ controllers: [TestRoutesController] })
export class TestRoutesModule {}
