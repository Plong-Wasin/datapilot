import { describe, expect, test } from 'bun:test';
import { resolveAddress } from './network.ts';

const refused = { code: 'address_refused' };

describe('refused by default', () => {
  test.each([
    ['loopback', '127.0.0.1'],
    ['loopback, further in the range', '127.8.9.10'],
    ['loopback IPv6', '::1'],
    ['bracketed loopback IPv6', '[::1]'],
    ['unspecified', '0.0.0.0'],
    ['link-local', '169.254.10.20'],
    ['link-local IPv6', 'fe80::1'],
    ['link-local IPv6 with a zone', 'fe80::1%eth0'],
    ['private 10/8', '10.1.2.3'],
    ['private 172.16/12', '172.31.255.1'],
    ['private 192.168/16', '192.168.1.1'],
    ['private IPv6', 'fd12:3456::1'],
    ['cloud metadata', '169.254.169.254'],
    ['cloud metadata IPv6', 'fd00:ec2::254'],
    ['cloud metadata, Alibaba', '100.100.100.200'],
    ['cloud platform, Azure', '168.63.129.16'],
    ['IPv4-mapped loopback', '::ffff:127.0.0.1'],
    ['IPv4-mapped in hexadecimal', '::ffff:a9fe:a9fe'],
    ['NAT64 of loopback', '64:ff9b::7f00:1'],
  ])('%s: %s', async (_, address) => {
    await expect(resolveAddress(address)).rejects.toMatchObject(refused);
  });

  test.each(['localhost', '127.1', '2130706433'])(
    'a name that resolves to loopback: %s',
    async (name) => {
      await expect(resolveAddress(name)).rejects.toMatchObject(refused);
    },
  );

  test('a name is refused when any of its addresses is', async () => {
    const lookup = async () => [{ address: '93.184.215.14' }, { address: '10.0.0.5' }];
    await expect(resolveAddress('db.example.com', { lookup })).rejects.toMatchObject(refused);
  });
});

test('a public address is accepted, and a name gives the checked address', async () => {
  expect(await resolveAddress('93.184.215.14')).toBe('93.184.215.14');
  expect(await resolveAddress('2606:4700::1111')).toBe('2606:4700::1111');
  const lookup = async () => [{ address: '93.184.215.14' }];
  expect(await resolveAddress('db.example.com', { lookup })).toBe('93.184.215.14');
});

test('the operator setting allows an address or a range', async () => {
  expect(await resolveAddress('127.0.0.1', { allow: ['127.0.0.1'] })).toBe('127.0.0.1');
  expect(await resolveAddress('10.2.3.4', { allow: ['10.2.0.0/16'] })).toBe('10.2.3.4');
  await expect(resolveAddress('10.3.0.1', { allow: ['10.2.0.0/16'] })).rejects.toMatchObject(
    refused,
  );
});

test("the operator can refuse further addresses, such as DataPilot's own", async () => {
  await expect(
    resolveAddress('93.184.215.14', { deny: ['93.184.215.0/24'] }),
  ).rejects.toMatchObject(refused);
});

test('a name that does not resolve is unreachable', async () => {
  await expect(resolveAddress('nothing.invalid')).rejects.toMatchObject({ code: 'unreachable' });
});
