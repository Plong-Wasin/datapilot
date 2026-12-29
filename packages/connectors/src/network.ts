import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { ConnectorError } from './errors.ts';

/** The operator's network setting (D6). */
export interface NetworkPolicy {
  /** Addresses or CIDR ranges reachable although they are refused by default. */
  allow?: string[];
  /** Further addresses or ranges to refuse, such as DataPilot's own services. */
  deny?: string[];
  /** Name resolution. Defaults to the system resolver. */
  lookup?: (host: string) => Promise<{ address: string }[]>;
}

const REFUSED = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10', // carrier-grade NAT, holds some cloud metadata services
  '127.0.0.0/8',
  '168.63.129.16/32', // Azure platform service
  '169.254.0.0/16', // link-local and cloud metadata
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '::/96', // unspecified, loopback and IPv4-compatible
  '::ffff:0:0/96', // IPv4-mapped
  '64:ff9b::/96', // NAT64, embeds an IPv4 address
  '64:ff9b:1::/48',
  '100::/64',
  '2001::/32', // Teredo
  '2001:db8::/32',
  '2002::/16', // 6to4
  'fc00::/7', // private, holds the AWS IPv6 metadata address
  'fe80::/10',
  'fec0::/10',
  'ff00::/8',
];

function ranges(entries: string[]): (address: string) => boolean {
  const v4 = new BlockList();
  const v6 = new BlockList();
  for (const entry of entries) {
    const [address = '', prefix] = entry.split('/');
    const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
    const list = family === 'ipv6' ? v6 : v4;
    if (prefix === undefined) list.addAddress(address, family);
    else list.addSubnet(address, Number(prefix), family);
  }
  // Kept apart so that an IPv6 range never matches an IPv4 address, or the reverse.
  return (address) => (isIP(address) === 6 ? v6.check(address, 'ipv6') : v4.check(address, 'ipv4'));
}

const refusedByDefault = ranges(REFUSED);

/**
 * Resolves a host, checks every address it has and returns the one to dial.
 * The caller must dial that address and not resolve the name again.
 */
export async function resolveAddress(host: string, policy: NetworkPolicy = {}): Promise<string> {
  const name = host.replace(/^\[(.*)\]$/, '$1');
  let addresses: string[];
  if (isIP(name)) {
    addresses = [name];
  } else {
    const resolve = policy.lookup ?? ((hostname) => lookup(hostname, { all: true }));
    try {
      addresses = (await resolve(name)).map(({ address }) => address);
    } catch {
      throw new ConnectorError('unreachable');
    }
  }

  const allowed = ranges(policy.allow ?? []);
  const denied = ranges(policy.deny ?? []);
  for (const address of addresses) {
    const bare = address.replace(/%.*$/, '');
    if (!allowed(bare) && (refusedByDefault(bare) || denied(bare))) {
      throw new ConnectorError('address_refused');
    }
  }
  const [first] = addresses;
  if (first === undefined) throw new ConnectorError('unreachable');
  return first;
}
