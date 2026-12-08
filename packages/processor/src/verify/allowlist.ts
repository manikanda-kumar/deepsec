// Host allowlist for the `verify` stage.
//
// The PoC runner is the only place deepsec makes attacker-shaped network
// requests, so the guard is deliberately boring and default-deny. The model
// never executes anything: it proposes request specs, deepsec runs them, and
// every URL — the base, every request, and every redirect hop — is checked
// here first. There are no wildcards and no "allow private ranges" escape
// hatch; loopback is reachable only when the user lists it explicitly.

export interface AllowlistEntry {
  host: string;
  /** Undefined means "any port on this host". */
  port?: number;
}

export class AllowlistError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AllowlistError";
  }
}

/** Parse config `allowedHosts` strings into normalized entries. */
export function parseAllowlist(allowedHosts: string[]): AllowlistEntry[] {
  const entries: AllowlistEntry[] = [];
  for (const raw of allowedHosts) {
    const value = raw.trim();
    if (!value) continue;
    // Reject a scheme or path — an allowlist entry is a host, not a URL.
    if (value.includes("/") || value.includes("://")) {
      throw new AllowlistError(
        `Allowlist entry must be "host" or "host:port", not a URL: "${raw}"`,
      );
    }
    const colon = value.lastIndexOf(":");
    if (colon === -1) {
      entries.push({ host: value.toLowerCase() });
      continue;
    }
    const host = value.slice(0, colon).toLowerCase();
    const portStr = value.slice(colon + 1);
    const port = Number(portStr);
    if (!host || !/^\d+$/.test(portStr) || port < 1 || port > 65535) {
      throw new AllowlistError(`Invalid "host:port" allowlist entry: "${raw}"`);
    }
    entries.push({ host, port });
  }
  return entries;
}

function defaultPort(scheme: string): number | undefined {
  if (scheme === "https:") return 443;
  if (scheme === "http:") return 80;
  return undefined;
}

/**
 * Check one URL against the allowlist. Returns the parsed URL on success and
 * throws `AllowlistError` (never a generic Error) on any rejection so callers
 * can distinguish a policy denial from a transport failure.
 */
export function assertUrlAllowed(url: string, entries: AllowlistEntry[]): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new AllowlistError(`Not a valid URL: "${url}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AllowlistError(`Only http(s) targets are allowed, got "${parsed.protocol}"`);
  }
  // URL leaves `.port` empty for the scheme default; resolve it so a
  // `host:443` entry pins an implicit https port and vice versa.
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port ? Number(parsed.port) : defaultPort(parsed.protocol);
  const match = entries.some((e) => {
    if (e.host !== host) return false;
    return e.port === undefined || e.port === port;
  });
  if (!match) {
    const shown = port === undefined ? host : `${host}:${port}`;
    throw new AllowlistError(
      `Host "${shown}" is not in verify.allowedHosts. Add it to the allowlist to let a PoC reach it.`,
    );
  }
  return parsed;
}
