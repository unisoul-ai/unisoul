import { BlockList, isIPv4, isIPv6 } from 'node:net';

const blockedV4 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT, includes one cloud's metadata address
  ['127.0.0.0', 8], // loopback
  ['168.63.129.16', 32], // cloud platform address reachable only from inside a VM
  ['169.254.0.0', 16], // link-local, includes cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments, includes cloud metadata
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved and broadcast
] as const) {
  blockedV4.addSubnet(net, prefix, 'ipv4');
}

/** Ranges inside global unicast (2000::/3) that are not ordinary public hosts. */
const blockedV6 = new BlockList();
for (const [net, prefix] of [
  ['2001::', 23], // protocol assignments, includes Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4, can wrap a private IPv4 address
  ['3fff::', 20], // documentation
] as const) {
  blockedV6.addSubnet(net, prefix, 'ipv6');
}

/** The eight 16-bit groups of an IPv6 address, or null when it does not parse. */
function ipv6Groups(address: string): number[] | null {
  let canonical: string;
  try {
    // The URL parser rewrites every spelling, dotted IPv4 tails included, as hex groups.
    canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head = '', tail] = canonical.split('::');
  const parse = (part: string) => (part ? part.split(':').map((g) => parseInt(g, 16)) : []);
  const left = parse(head);
  if (tail === undefined) return left.length === 8 ? left : null;
  const right = parse(tail);
  return [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/**
 * True unless the address is an ordinary public one. Anything that does not parse as an IP
 * address counts as blocked, so callers fail closed.
 */
export function isBlockedAddress(address: string): boolean {
  if (isIPv4(address)) return blockedV4.check(address, 'ipv4');
  if (!isIPv6(address) || address.includes('%')) return true;
  const groups = ipv6Groups(address);
  if (!groups) return true;
  const embeddedV4 = () => {
    const [hi = 0, lo = 0] = groups.slice(6);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  };
  const prefix = groups
    .slice(0, 6)
    .map((g) => g.toString(16))
    .join(':');
  // IPv4-mapped (::ffff:0:0/96) and NAT64 (64:ff9b::/96) are as public as the IPv4 inside.
  if (prefix === '0:0:0:0:0:ffff' || prefix === '64:ff9b:0:0:0:0') {
    return blockedV4.check(embeddedV4(), 'ipv4');
  }
  // Everything outside 2000::/3 is loopback, unique-local, link-local, multicast or reserved.
  if (((groups[0] ?? 0) & 0xe000) !== 0x2000) return true;
  return blockedV6.check(address, 'ipv6');
}

/** Names that only mean something inside a machine or private network. */
export function isBlockedHostname(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, '');
  return (
    name === '' ||
    /(^|\.)(localhost|local|internal|intranet|lan|home\.arpa)$/.test(name) ||
    name === 'metadata'
  );
}
