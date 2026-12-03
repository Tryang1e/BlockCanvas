import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicIp } from '../../src/lib/publicIp.ts';

test('public IPv4 and native/mapped IPv6 remain valid preview destinations', () => {
  for (const address of [
    '1.1.1.1', '8.8.8.8', '93.184.216.34', '172.15.255.255', '172.32.0.0',
    '100.63.255.255', '100.128.0.0', '198.17.255.255', '198.20.0.0',
    '2606:4700:4700::1111', '2001:4860:4860::8888',
    '2001:0486:0000:0000:0000:0000:0000:0001',
    '::ffff:8.8.8.8', '::ffff:808:808', '0:0:0:0:0:FFFF:0808:0808',
  ]) {
    assert.equal(isPublicIp(address), true, address);
  }
});

test('private, loopback, shared, multicast and reserved IPv4 are blocked', () => {
  for (const address of [
    '0.0.0.0', '0.255.255.255', '10.0.0.1', '10.255.255.255',
    '100.64.0.0', '100.127.255.255', '127.0.0.1', '127.255.255.255',
    '169.254.169.254', '172.16.0.0', '172.31.255.255', '192.168.255.255',
    '192.0.0.1', '192.0.2.1', '192.88.99.1', '198.18.0.0', '198.19.255.255',
    '198.51.100.42', '203.0.113.1', '224.0.0.1', '239.255.255.255',
    '240.0.0.1', '255.255.255.255',
  ]) {
    assert.equal(isPublicIp(address), false, address);
  }
});

test('mapped IPv6 cannot bypass IPv4 policy with dotted, hexadecimal or expanded forms', () => {
  for (const address of [
    '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1',
    '0000:0000:0000:0000:0000:FFFF:7F00:0001',
    '::ffff:169.254.169.254', '::ffff:a9fe:a9fe',
    '::ffff:10.1.2.3', '::ffff:a01:203', '::ffff:ac10:1',
    '::ffff:c0a8:101', '::ffff:6440:1', '::ffff:c612:1',
    '::ffff:0:0', '::ffff:e000:1', '::ffff:ffff:ffff',
  ]) {
    assert.equal(isPublicIp(address), false, address);
  }
});

test('expanded IPv6 and the entire link-local /10 and unique-local /7 are blocked', () => {
  for (const address of [
    '::', '::1', '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0000',
    'fe80::1', 'fe81::1', 'fe90::1', 'fea0::1', 'febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    'FE80:0000:0000:0000:0000:0000:0000:0001', 'fec0::1',
    'fc00::1', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'ff02::1',
  ]) {
    assert.equal(isPublicIp(address), false, address);
  }
});

test('IPv6 transition, documentation and unallocated ranges fail closed', () => {
  for (const address of [
    '::127.0.0.1', '::7f00:1', '::ffff:0:127.0.0.1',
    '64:ff9b::7f00:1', '64:ff9b:1::a9fe:a9fe', '100::1', '100:0:0:1::1',
    '2001::1', '2001:2::1', '2001:10::1', '2001:db8::1',
    '2002:7f00:1::', '3fff::1', '3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff',
    '4000::1', '5f00::1',
  ]) {
    assert.equal(isPublicIp(address), false, address);
  }
});

test('WHATWG URL normalization cannot hide an internal IP destination', () => {
  for (const url of [
    'http://127.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/',
    'http://[::ffff:127.0.0.1]/', 'http://[0:0:0:0:0:ffff:a9fe:a9fe]/',
    'http://[0:0:0:0:0:0:0:1]/', 'http://[fe90::1]/',
  ]) {
    const address = new URL(url).hostname.replace(/^\[|\]$/g, '');
    assert.equal(isPublicIp(address), false, url);
  }
});

test('invalid literals, hostname input and IPv6 scope IDs fail closed', () => {
  for (const address of [
    '', 'localhost', 'example.com', '[::1]', '8.8.8.8:80', '127.1', '0x7f000001',
    '127.000.000.001', '256.1.1.1', '1.2.3.4/24', ' 8.8.8.8', '8.8.8.8 ',
    '::ffff:999.0.0.1', 'fe80::1%eth0', '2606:4700::1111%1',
  ]) {
    assert.equal(isPublicIp(address), false, address);
  }
});
