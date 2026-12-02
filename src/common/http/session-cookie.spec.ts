import type { Response } from "express";
import {
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  SESSION_TOKEN_PATTERN,
  buildClearingCookie,
  buildSessionCookie,
  clearSessionCookie,
  isSecureCookie,
  readSessionToken,
  setSessionCookie,
} from "./session-cookie.js";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const OTHER_TOKEN = "ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-ZyXwV";
const NOW = new Date("2026-03-04T05:06:07.000Z");

describe("the test tokens", () => {
  it("are 43 base64url characters", () => {
    expect(TOKEN).toMatch(SESSION_TOKEN_PATTERN);
    expect(OTHER_TOKEN).toMatch(SESSION_TOKEN_PATTERN);
    expect(TOKEN).toHaveLength(43);
  });
});

describe("readSessionToken", () => {
  it.each([
    ["only the cookie", `hs_session=${TOKEN}`],
    ["after other cookies", `theme=dark; a=b; hs_session=${TOKEN}`],
    ["before other cookies", `hs_session=${TOKEN}; theme=dark`],
    ["between other cookies", `a=1; hs_session=${TOKEN}; b=2`],
    ["with extra spaces around the pair", `a=1;    hs_session=${TOKEN}   ; b=2`],
    ["with no space after the semicolon", `a=1;hs_session=${TOKEN};b=2`],
    ["next to junk pairs", `;;; novalue; =empty-name; hs_session=${TOKEN}; =`],
  ])("reads the token %s", (_name, header) => {
    expect(readSessionToken(header)).toBe(TOKEN);
  });

  it.each([
    ["no header", undefined],
    ["an empty header", ""],
    ["only spaces", "   "],
    ["no session cookie", "theme=dark; a=b"],
    ["an empty value", "hs_session="],
    ["a name that is only similar (prefix)", `xhs_session=${TOKEN}`],
    ["a name that is only similar (suffix)", `hs_session2=${TOKEN}`],
    ["another letter case in the name", `HS_SESSION=${TOKEN}`],
    ["a space before the equals sign", `hs_session =${TOKEN}`],
    ["a quoted value", `hs_session="${TOKEN}"`],
    ["a percent-encoded value", `hs_session=${TOKEN.replace("A", "%41")}`],
    ["a fully percent-encoded value", `hs_session=${encodeURIComponent(TOKEN)}%3D`],
    ["a value with base64 padding", `hs_session=${TOKEN.slice(0, 42)}=`],
    ["a value one character short", `hs_session=${TOKEN.slice(0, 42)}`],
    ["a value one character long", `hs_session=${TOKEN}A`],
    ["standard base64 characters", `hs_session=${TOKEN.slice(0, 41)}+/`],
    ["a non-ASCII character", `hs_session=${TOKEN.slice(0, 42)}é`],
    ["a space inside the value", `hs_session=${TOKEN.slice(0, 20)} ${TOKEN.slice(21)}`],
    ["a pair with no equals sign", `hs_session`],
  ])("returns no session for %s", (_name, header) => {
    expect(readSessionToken(header)).toBeUndefined();
  });

  it("returns no session when the name appears twice, even with the same value", () => {
    expect(readSessionToken(`hs_session=${TOKEN}; hs_session=${OTHER_TOKEN}`)).toBeUndefined();
    expect(readSessionToken(`hs_session=${TOKEN}; hs_session=${TOKEN}`)).toBeUndefined();
    expect(readSessionToken(`hs_session=${TOKEN}; a=1; hs_session=bad`)).toBeUndefined();
  });

  it("does not count a similar name as a duplicate", () => {
    expect(readSessionToken(`hs_session2=${OTHER_TOKEN}; hs_session=${TOKEN}`)).toBe(TOKEN);
  });

  it("returns no session for a header over 8192 characters, even when it holds the cookie", () => {
    const padding = `pad=${"x".repeat(8200)}`;
    expect(padding.length).toBeGreaterThan(8192);
    expect(readSessionToken(`${padding}; hs_session=${TOKEN}`)).toBeUndefined();
  });

  it("reads a header of exactly 8192 characters", () => {
    const cookie = `hs_session=${TOKEN}`;
    const padding = `; pad=${"x".repeat(8192 - cookie.length - "; pad=".length)}`;
    const header = `${cookie}${padding}`;
    expect(header).toHaveLength(8192);
    expect(readSessionToken(header)).toBe(TOKEN);
  });

  it("does not throw on odd input", () => {
    for (const header of ["=", ";", "=;=", "\u0000", "hs_session=\u0000", "a".repeat(100_000)]) {
      expect(() => readSessionToken(header)).not.toThrow();
      expect(readSessionToken(header)).toBeUndefined();
    }
  });
});

describe("buildSessionCookie", () => {
  it("writes name, Max-Age, Path, Expires, HttpOnly and SameSite=Lax, and no Secure by default", () => {
    expect(buildSessionCookie(TOKEN, { isSecure: false, now: NOW })).toBe(
      `hs_session=${TOKEN}; Max-Age=604800; Path=/; Expires=Wed, 11 Mar 2026 05:06:07 GMT; HttpOnly; SameSite=Lax`,
    );
  });

  it("adds Secure when asked", () => {
    expect(buildSessionCookie(TOKEN, { isSecure: true, now: NOW })).toMatch(/; Secure$/);
  });

  it("lasts 7 days and has no Domain", () => {
    expect(SESSION_MAX_AGE_SECONDS).toBe(7 * 24 * 60 * 60);
    expect(buildSessionCookie(TOKEN, { isSecure: true, now: NOW })).not.toMatch(/domain/i);
  });

  it("takes the expiry from the given time, not from the system clock", () => {
    const later = new Date("2030-01-01T00:00:00.000Z");
    expect(buildSessionCookie(TOKEN, { isSecure: false, now: later })).toContain(
      "Expires=Tue, 08 Jan 2030 00:00:00 GMT",
    );
  });

  it.each(["", "short", `${TOKEN}A`, `${TOKEN.slice(0, 42)}=`, `${TOKEN.slice(0, 42)}!`])(
    "refuses the token %j without putting it in the message",
    (token) => {
      let message = "";
      try {
        buildSessionCookie(token, { isSecure: false, now: NOW });
      } catch (error) {
        message = error instanceof Error ? error.message : "";
      }
      expect(message).not.toBe("");
      if (token !== "") {
        expect(message).not.toContain(token);
      }
    },
  );
});

describe("buildClearingCookie", () => {
  it("writes an empty value, Max-Age=0 and an epoch Expires with the same other attributes", () => {
    expect(buildClearingCookie({ isSecure: false })).toBe(
      "hs_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax",
    );
    expect(buildClearingCookie({ isSecure: true })).toBe(
      "hs_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax; Secure",
    );
  });

  it.each([true, false])(
    "differs from the setting cookie only in value, Max-Age and Expires (isSecure %s)",
    (isSecure) => {
      const strip = (header: string): string =>
        header
          .replace(/^hs_session=[^;]*/, "hs_session=<value>")
          .replace(/Max-Age=\d+/, "Max-Age=<n>")
          .replace(/Expires=[^;]+/, "Expires=<date>");
      expect(strip(buildClearingCookie({ isSecure }))).toBe(
        strip(buildSessionCookie(TOKEN, { isSecure, now: NOW })),
      );
    },
  );
});

describe("setSessionCookie and clearSessionCookie", () => {
  it("append one Set-Cookie header each", () => {
    const append = vi.fn();
    const res = { append } as unknown as Response;

    setSessionCookie(res, TOKEN, { isSecure: false, now: NOW });
    clearSessionCookie(res, { isSecure: false });

    expect(append).toHaveBeenCalledTimes(2);
    expect(append).toHaveBeenNthCalledWith(
      1,
      "Set-Cookie",
      buildSessionCookie(TOKEN, { isSecure: false, now: NOW }),
    );
    expect(append).toHaveBeenNthCalledWith(
      2,
      "Set-Cookie",
      buildClearingCookie({ isSecure: false }),
    );
  });
});

describe("isSecureCookie", () => {
  it.each([
    ["production", true],
    ["development", false],
    ["test", false],
  ] as const)("for NODE_ENV %s is %s", (nodeEnv, expected) => {
    expect(isSecureCookie(nodeEnv)).toBe(expected);
  });
});

describe("SESSION_COOKIE_NAME", () => {
  it("is hs_session", () => {
    expect(SESSION_COOKIE_NAME).toBe("hs_session");
  });
});
