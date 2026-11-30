import { UNKNOWN_CLIENT, normalizeClientIp } from "./client-ip.js";

describe("normalizeClientIp", () => {
  it.each([
    ["127.0.0.1", "127.0.0.1"],
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:127.0.0.1", "127.0.0.1"],
    ["::FFFF:203.0.113.7", "203.0.113.7"],
    ["::ffff:7f00:1", "127.0.0.1"],
    ["0:0:0:0:0:ffff:cb00:7107", "203.0.113.7"],
  ])("turns %s into IPv4 %s", (raw, expected) => {
    expect(normalizeClientIp(raw)).toBe(expected);
  });

  it("cuts IPv6 to the /64 prefix", () => {
    expect(normalizeClientIp("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(normalizeClientIp("2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe("2001:db8:1:2::/64");
  });

  it("gives every spelling of one /64 the same text", () => {
    const spellings = [
      "2001:db8:0:0:1:2:3:4",
      "2001:0db8:0000:0000:0001:0002:0003:0004",
      "2001:DB8::1:2:3:4",
      "2001:db8::",
      "2001:db8::9",
      "2001:db8:0:0:a:b:c:d%eth0",
    ];
    const results = new Set(spellings.map((spelling) => normalizeClientIp(spelling)));
    expect([...results]).toEqual(["2001:db8:0:0::/64"]);
  });

  it("keeps different /64 prefixes apart", () => {
    expect(normalizeClientIp("2001:db8:0:1::1")).not.toBe(normalizeClientIp("2001:db8:0:2::1"));
  });

  it("handles the loopback and the unspecified address", () => {
    expect(normalizeClientIp("::1")).toBe("0:0:0:0::/64");
    expect(normalizeClientIp("::")).toBe("0:0:0:0::/64");
  });

  it.each([
    undefined,
    "",
    "unknown",
    "1.2.3",
    "1.2.3.4.5",
    "999.1.1.1",
    "01.2.3.4",
    "2001:db8:::1",
    "2001:db8:0:0:0:0:0:0:1",
    "g::1",
    "%eth0",
    "1.2.3.4, 5.6.7.8",
  ])("sends %j to the unknown bucket", (raw) => {
    expect(normalizeClientIp(raw)).toBe(UNKNOWN_CLIENT);
  });
});
