import { isIP } from "node:net";

// Requests without a usable address share this one bucket. They still count,
// so a missing address cannot be used to skip the limit.
export const UNKNOWN_CLIENT = "unknown";

function parseIpv4Tail(text: string): [number, number] | undefined {
  const parts = text.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return undefined;
  }
  const [a = 0, b = 0, c = 0, d = 0] = parts;
  return [a * 256 + b, c * 256 + d];
}

// Eight 16-bit groups of a valid IPv6 address, or undefined.
function expandIpv6(address: string): number[] | undefined {
  let text = address.toLowerCase();
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const pair = parseIpv4Tail(tail);
    if (pair === undefined) {
      return undefined;
    }
    text = `${text.slice(0, lastColon + 1)}${pair[0].toString(16)}:${pair[1].toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const head = halves[0] === "" || halves[0] === undefined ? [] : halves[0].split(":");
  let groups: string[];
  if (halves.length === 2) {
    const rest = halves[1] === "" || halves[1] === undefined ? [] : halves[1].split(":");
    const missing = 8 - head.length - rest.length;
    if (missing < 1) {
      return undefined;
    }
    groups = [...head, ...Array.from({ length: missing }, () => "0"), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) {
    return undefined;
  }
  return groups.map((group) => Number.parseInt(group, 16));
}

// The text that goes into the rate limit key. IPv4 stays as it is. An
// IPv4-mapped IPv6 address becomes plain IPv4. Any other IPv6 address is cut to
// its /64 prefix, because one customer controls a whole /64 and could rotate
// addresses inside it to avoid the limit.
export function normalizeClientIp(raw: string | undefined): string {
  if (raw === undefined) {
    return UNKNOWN_CLIENT;
  }
  const address = raw.split("%")[0] ?? "";
  const family = isIP(address);
  if (family === 4) {
    return address;
  }
  if (family !== 6) {
    return UNKNOWN_CLIENT;
  }
  const groups = expandIpv6(address);
  if (groups === undefined) {
    return UNKNOWN_CLIENT;
  }
  const isMapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (isMapped) {
    const high = groups[6] ?? 0;
    const low = groups[7] ?? 0;
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}
