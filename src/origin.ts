import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import type { RequestHandler } from 'express';

// The dashboard has no login: whoever gets a request through can answer cards, a deploy included. The
// ports are only open to this machine and the CEO's own devices, but a browser there also runs other
// websites' pages, and those can send requests to 127.0.0.1. Two checks keep them out:
// - Host: a page can point its own name at 127.0.0.1 and would then count as the dashboard itself. An
//   address cannot be pointed elsewhere; of names, only our own are taken.
// - Origin: a browser says which page a request came from. It has to be the dashboard's own. Agents,
//   scripts and curl send none.

function nameOf(host: string): string | null {
  if (!/^[\w.:[\]-]+$/.test(host)) return null;
  try {
    return new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function ownNames(): string[] {
  const set = process.env.DASHBOARD_URL;
  const chosen = set && URL.canParse(set) ? new URL(set).hostname : null;
  return ['localhost', hostname().split('.')[0], chosen].flatMap((n) => (n ? [n.toLowerCase()] : []));
}

function trustedHost(host: string): boolean {
  const name = nameOf(host);
  if (!name) return false;
  // *.ts.net: Tailscale alone hands these names out, for devices in somebody's own network
  return isIP(name.replace(/^\[|\]$/g, '')) > 0 || ownNames().includes(name) || name.endsWith('.ts.net');
}

// Why a request is turned away; null = it is one of ours.
export function refused(headers: IncomingHttpHeaders): 'host' | 'origin' | null {
  const host = headers.host ?? '';
  if (!trustedHost(host)) return 'host';
  const { origin } = headers;
  return origin !== undefined && (!URL.canParse(origin) || new URL(origin).host !== host.toLowerCase()) ? 'origin' : null;
}

export const onlyOwnPages: RequestHandler = (req, res, next) => {
  res.set('Content-Security-Policy', "frame-ancestors 'self'"); // and nobody shows it inside their page
  const why = refused(req.headers);
  if (!why) return next();
  res.status(403).json({
    error: why === 'host'
      ? '看板不认识这个地址。请用 127.0.0.1 或这台电脑的 Tailscale 地址打开；要用别的域名，先在 .env 里设 DASHBOARD_URL。'
      : '这个请求来自别的网页，看板没有执行。',
  });
};
