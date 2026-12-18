import dns from 'node:dns/promises';
import net from 'node:net';

export class UnsafeUrlError extends Error {}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inCidr4(ipInt: number, base: string, prefixLen: number): boolean {
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(base) & mask);
}

/** Return true when an IPv4 or IPv6 address points to loopback, private, link-local, or reserved space. */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.split('%')[0].toLowerCase();
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return (
      inCidr4(n, '0.0.0.0', 8) ||
      inCidr4(n, '10.0.0.0', 8) ||
      inCidr4(n, '100.64.0.0', 10) ||
      inCidr4(n, '127.0.0.0', 8) ||
      inCidr4(n, '169.254.0.0', 16) ||
      inCidr4(n, '172.16.0.0', 12) ||
      inCidr4(n, '192.0.0.0', 24) ||
      inCidr4(n, '192.0.2.0', 24) ||
      inCidr4(n, '192.168.0.0', 16) ||
      inCidr4(n, '198.18.0.0', 15) ||
      inCidr4(n, '198.51.100.0', 24) ||
      inCidr4(n, '203.0.113.0', 24) ||
      inCidr4(n, '224.0.0.0', 4) ||
      inCidr4(n, '240.0.0.0', 4)
    );
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      const v4 = ip.slice('::ffff:'.length);
      if (net.isIPv4(v4)) return isPrivateOrReservedIp(v4);
    }
    const firstHextet = Number.parseInt(ip.split(':')[0] || '0', 16);
    if (!Number.isNaN(firstHextet)) {
      if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
      if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
      if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    }
    return false;
  }
  return true;
}

export interface ValidateUrlOptions {
  allowPrivate?: boolean;
  resolveDns?: boolean;
}

/** Validate that a user-supplied URL uses public HTTP(S) without credentials or internal network targets. */
export async function validatePublicHttpUrl(
  rawInput: string,
  options: ValidateUrlOptions = {},
): Promise<URL> {
  const trimmed = rawInput.trim();
  if (!trimmed) throw new UnsafeUrlError('Enter a web address.');
  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    throw new UnsafeUrlError('Enter a valid web address, for example https://example.gov/data.csv.');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new UnsafeUrlError('Only public http and https addresses are supported.');
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError('URLs with embedded usernames or passwords are not allowed.');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new UnsafeUrlError('Enter a valid web address.');

  if (!options.allowPrivate) {
    if (
      BLOCKED_HOSTNAMES.has(host) ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      throw new UnsafeUrlError('Private or local network addresses cannot be monitored.');
    }
    if (net.isIP(host)) {
      if (isPrivateOrReservedIp(host)) {
        throw new UnsafeUrlError('Private, loopback, or reserved IP addresses are not allowed.');
      }
    } else if (options.resolveDns !== false) {
      let records: { address: string }[];
      try {
        records = await dns.lookup(host, { all: true });
      } catch {
        throw new UnsafeUrlError(`Could not resolve hostname "${host}".`);
      }
      if (records.length === 0 || records.some((entry) => isPrivateOrReservedIp(entry.address))) {
        throw new UnsafeUrlError('That domain resolves to a private or reserved network address.');
      }
    }
  }

  return url;
}

/** Escape a single cell value for RFC 4180 CSV output and neutralize spreadsheet formula prefixes. */
export function csvEscapeCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
