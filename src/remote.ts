import type { Server } from 'node:http';
import { networkInterfaces } from 'node:os';
import type express from 'express';

// Tailscale gives each device an address in 100.64.0.0/10 on an interface named after it
// ("Tailscale" on Windows, "tailscale0" on Linux). Other networks can use that range too, so the
// interface name has to match as well. macOS calls every VPN "utun<n>": there the interface must
// also carry an address from Tailscale's own IPv6 range.
const TAILSCALE_V6 = /^fd7a:115c:a1e0:/i;

export function tailscaleAddress(ifaces = networkInterfaces()): string | null {
  for (const [name, addrs] of Object.entries(ifaces)) {
    const mac = /^utun\d+$/.test(name) && addrs?.some((a) => a.family === 'IPv6' && TAILSCALE_V6.test(a.address));
    if (!mac && !/tailscale/i.test(name)) continue;
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [p, q] = a.address.split('.').map(Number);
      if (p === 100 && q >= 64 && q <= 127) return a.address;
    }
  }
  return null;
}

// Serves the dashboard on the Tailscale address, so only the CEO's own devices can reach it.
// Tailscale may start after the coordinator (or reconnect with a new address): keep checking.
export function serveOnTailscale(app: express.Express, port: number, log = console.log): () => void {
  let server: Server | null = null;
  let address: string | null = null;
  const check = () => {
    const now = tailscaleAddress();
    if (now === address) return;
    server?.close();
    server = null;
    address = now;
    if (!now) {
      log('[remote] Tailscale is not connected; the dashboard is only on 127.0.0.1');
      return;
    }
    const s = app.listen(port, now, () => log(`[remote] dashboard on Tailscale: http://${now}:${port}`));
    s.on('error', (e) => {
      log(`[remote] cannot listen on ${now}:${port}: ${e.message}`);
      address = null; // try again on the next check
    });
    server = s;
  };
  check();
  const timer = setInterval(check, 30_000);
  return () => {
    clearInterval(timer);
    server?.close();
  };
}
