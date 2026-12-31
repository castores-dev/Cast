import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { setupEnv } from './helpers.ts';

setupEnv();
const { tailscaleAddress } = await import('../src/remote.ts');
const { createApp } = await import('../src/server.ts');

const iface = (address: string, internal = false) => ({ address, family: 'IPv4', internal }) as any;

test('only an address on the Tailscale interface counts', () => {
  assert.equal(tailscaleAddress({ Tailscale: [iface('100.101.5.7')] }), '100.101.5.7');
  assert.equal(tailscaleAddress({ tailscale0: [iface('100.64.0.1')] }), '100.64.0.1');
  assert.equal(tailscaleAddress({ Ethernet: [iface('100.101.5.7')] }), null, 'carrier NAT on another interface');
  assert.equal(tailscaleAddress({ Tailscale: [iface('192.168.1.5')] }), null);
  assert.equal(tailscaleAddress({}), null);
});

test('on a Mac, Tailscale is the utun interface with a Tailscale IPv6 address', () => {
  const v6 = (address: string) => ({ address, family: 'IPv6', internal: false }) as any;
  const otherVpn = [v6('fe80::1'), iface('100.70.0.9')];
  assert.equal(tailscaleAddress({ utun3: otherVpn, utun4: [v6('fd7a:115c:a1e0::1234:5'), iface('100.101.5.7')] }), '100.101.5.7');
  assert.equal(tailscaleAddress({ utun3: otherVpn }), null, 'another VPN using the same range');
});

test('the remote instance serves the dashboard but never the agent endpoint', async () => {
  const app = createApp(null as any, null, undefined, { remote: true });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const mcp = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: 'Bearer x' } });
    assert.equal(mcp.status, 403);
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>Cast<\/title>/);
  } finally {
    server.close();
  }
});
