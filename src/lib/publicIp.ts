import { BlockList, isIP } from 'node:net';

// Node's native address parser compares network bits, including expanded IPv6 and
// IPv4-mapped IPv6 (both ::ffff:127.0.0.1 and ::ffff:7f00:1), rather than spelling.
// Sources: https://nodejs.org/api/net.html#blocklistcheckaddress-type
// https://www.iana.org/assignments/iana-ipv4-special-registry/
// https://www.iana.org/assignments/iana-ipv6-special-registry/
const blockedIPv4 = new BlockList();
const ipv4Subnets: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],       // unspecified / current network
  ['10.0.0.0', 8],      // private
  ['100.64.0.0', 10],   // carrier-grade NAT
  ['127.0.0.0', 8],     // loopback
  ['169.254.0.0', 16],  // link-local, including cloud metadata
  ['172.16.0.0', 12],   // private
  ['192.0.0.0', 24],    // protocol assignments (conservatively includes anycast)
  ['192.0.2.0', 24],    // documentation
  ['192.88.99.0', 24],  // deprecated 6to4 relay
  ['192.168.0.0', 16],  // private
  ['198.18.0.0', 15],   // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24],  // documentation
  ['224.0.0.0', 4],    // multicast
  ['240.0.0.0', 4],    // reserved, including limited broadcast
];
for (const [address, prefix] of ipv4Subnets) {
  blockedIPv4.addSubnet(address, prefix, 'ipv4');
}

const mappedIPv4 = new BlockList();
mappedIPv4.addSubnet('::ffff:0:0', 96, 'ipv6');

// Public IPv6 unicast allocations are within 2000::/3. Fail closed outside that
// range: this also excludes local, multicast, IPv4-compatible and NAT64 ranges.
// NAT64/6to4/Teredo can embed a private IPv4 destination, so they are not preview
// destinations even when a translator/tunnel makes them reachable locally.
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
const blockedIPv6 = new BlockList();
blockedIPv6.addSubnet('2001::', 23, 'ipv6'); // protocol assignments, Teredo, benchmark
blockedIPv6.addSubnet('2001:db8::', 32, 'ipv6'); // documentation
blockedIPv6.addSubnet('2002::', 16, 'ipv6'); // 6to4
blockedIPv6.addSubnet('3fff::', 20, 'ipv6'); // documentation

/**
 * Whether an IP literal is an acceptable public HTTP preview destination.
 * The caller must apply this to every DNS answer and redirect, then pin the
 * verified address when connecting. Hostnames, brackets and scope IDs are not IPs
 * for this API; URL parsing and bracket removal belong to the caller.
 */
export function isPublicIp(address: string): boolean {
  if (address.includes('%')) return false;
  const family = isIP(address);
  if (family === 4) return !blockedIPv4.check(address, 'ipv4');
  if (family !== 6) return false;

  if (mappedIPv4.check(address, 'ipv6')) {
    return !blockedIPv4.check(address, 'ipv6');
  }
  return globalIPv6.check(address, 'ipv6') && !blockedIPv6.check(address, 'ipv6');
}
