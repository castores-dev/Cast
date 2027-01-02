import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import { join } from 'node:path';
import { Transform, type Duplex } from 'node:stream';
import { refused } from '../origin.ts';

// The program that is previewed usually answers on this computer only, by one name, and may refuse to be shown inside
// another page. This stands in front of it, on a port of its own: the CEO's other devices reach it the way they reach
// the dashboard, and the program sees nothing but requests from this computer. The page has another origin than the
// dashboard, so whatever its scripts do, the dashboard's own checks (origin.ts) keep them out of it.

export type Target = {
  connect: string; // where it answers: '127.0.0.1' or 'localhost', which is either of the two addresses
  host: string; // the name it goes by, as it has printed it
  port: number;
  secure: boolean;
};
// What a picture is taken with: the user's cookies and storage, so that it shows what they see.
export type Moment = { path: string; x: number; y: number; local: Record<string, string>; session: Record<string, string>; cookie: string; hear?: (what: Heard) => void };
// What goes wrong in a page while it is looked at: a script that fails, an answer that is an error, what it writes to
// the console as one, nothing to see, wider than the window (in pixels); `long`: more screens than there are pictures.
// `page`: on which one, where it is not the first.
export type Heard = { kind: 'error' | 'answer' | 'console' | 'empty' | 'wide' | 'long'; text: string; page?: string };

const OWN = '/__cast/';
const MARK = 'cast_shot';
const HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
const PAGE = readFileSync(join(import.meta.dirname, 'page.js'), 'utf8');
const TAG = `<script src="${OWN}page.js"></script>`;
const LOOK_IN = 64 * 1024; // so far into a page its <head> is looked for

// Puts the same things back before the page starts, and scrolls to where the user was once it stands.
const restore = ({ local, session, x, y }: Moment) => `(() => {
  const put = (kind, all) => { try { for (const [k, v] of Object.entries(all)) window[kind].setItem(k, v); } catch {} };
  put('localStorage', ${JSON.stringify(local)});
  put('sessionStorage', ${JSON.stringify(session)});
  const go = () => scrollTo({ left: ${x}, top: ${y}, behavior: 'instant' });
  addEventListener('load', () => [0, 200, 600].forEach((ms) => setTimeout(go, ms)));
})();`;

// Listens from the first script of the page on. Only for a check: what the user has open stays with them.
const LISTEN = `(() => {
  const send = window.fetch.bind(window);
  const tell = (kind, text) => send('${OWN}heard', { method: 'POST', body: JSON.stringify({ kind, text: String(text).slice(0, 500) }), keepalive: true }).catch(() => {});
  const words = (e) => (e && e.stack && e.message ? e.name + ': ' + e.message : typeof e === 'object' ? JSON.stringify(e) : String(e));
  addEventListener('error', (e) => {
    if (e.target && e.target !== window) {
      const at = e.target.src || e.target.href;
      if (at && new URL(at, location.href).origin !== location.origin) tell('answer', at); // its own are heard where they pass through
    } else tell('error', e.message + (e.filename ? ' (' + e.filename.replace(location.origin, '') + ':' + e.lineno + ')' : ''));
  }, true);
  addEventListener('unhandledrejection', (e) => tell('error', words(e.reason)));
  const own = console.error;
  console.error = (...all) => (tell('console', all.map(words).join(' ')), own.apply(console, all));
  addEventListener('load', () => setTimeout(() => {
    const body = document.body;
    if (!body || (!body.innerText.trim() && !body.querySelector('img,svg,canvas,video,iframe,input,button'))) tell('empty', '');
    const over = document.documentElement.scrollWidth - innerWidth;
    if (over > 1) tell('wide', over);
  }, 900));
})();`;

// The script goes first in the head; a page without one gets it in front of everything but its doctype.
function withScript(): Transform {
  let held: Buffer | null = Buffer.alloc(0);
  const put = (all: Buffer): Buffer => {
    const text = all.toString('latin1', 0, LOOK_IN);
    const at = /<head(\s[^>]*)?>/i.exec(text) ?? /<html(\s[^>]*)?>/i.exec(text) ?? /<!doctype[^>]*>/i.exec(text);
    const cut = at ? at.index + at[0].length : 0;
    return Buffer.concat([all.subarray(0, cut), Buffer.from(TAG), all.subarray(cut)]);
  };
  return new Transform({
    transform(chunk: Buffer, _, done) {
      if (!held) return done(null, chunk);
      held = Buffer.concat([held, chunk]);
      if (held.length < LOOK_IN && !/<head(\s[^>]*)?>/i.test(held.toString('latin1'))) return done();
      const out = put(held);
      held = null;
      done(null, out);
    },
    flush(done) {
      done(null, held?.length ? put(held) : undefined);
    },
  });
}

const cookies = (header = ''): string[] => header.split(/;\s*/).filter(Boolean);
const wantsPage = (h: IncomingHttpHeaders) => ['document', 'iframe'].includes(String(h['sec-fetch-dest'])) || (!h['sec-fetch-dest'] && /text\/html/.test(h.accept ?? ''));
// Of the policies of a page only the part about who may show it is not for the program to say here.
const withoutFrames = (policy: string): string =>
  policy.split(',').map((p) => p.split(';').filter((d) => !/^\s*frame-ancestors(\s|$)/i.test(d)).join(';')).filter((p) => p.trim()).join(',');
// The page is reached without encryption, at the address of the dashboard.
const plainCookie = (c: string): string => c.replace(/;\s*(secure|partitioned|domain=[^;]*|samesite=none)(?=;|$)/gi, '');

export class Proxy {
  readonly target: Target;
  readonly passing: boolean; // for a check: it leaves the port alone that the user's own preview has each time
  port = 0;
  seen = Date.now(); // when somebody last asked for something
  #live = 0; // connections that stay open while a page is on somebody's screen
  #dashboard: number;
  #servers = new Map<string, Server>(); // by address
  #sockets = new Set<Duplex>();
  #moments = new Map<string, Moment>();

  constructor(target: Target, dashboard: number, passing = false) {
    this.target = target;
    this.passing = passing;
    this.#dashboard = dashboard;
  }

  get #origin(): string {
    return `${this.target.secure ? 'https' : 'http'}://${this.target.host}:${this.target.port}`;
  }

  get idleMs(): number {
    return this.#live ? 0 : Date.now() - this.seen;
  }

  // On this computer first, which decides the port; then on the same port wherever else the dashboard is.
  async listen(addresses: string[]): Promise<void> {
    for (const [address, server] of this.#servers) {
      if (addresses.includes(address)) continue;
      server.close();
      this.#servers.delete(address);
    }
    for (const address of addresses) if (!this.#servers.has(address)) await this.#open(address);
  }

  async #open(address: string): Promise<void> {
    // whatever is wrong with one request, it is not the end of the coordinator
    const server = createServer((req, res) => {
      try {
        this.#answer(req, res);
      } catch {
        res.destroy();
      }
    });
    server.on('upgrade', (req, socket, head) => {
      try {
        this.#upgrade(req, socket, head);
      } catch {
        socket.destroy();
      }
    });
    server.on('connection', (socket) => {
      this.#sockets.add(socket);
      socket.on('close', () => this.#sockets.delete(socket));
    });
    this.#servers.set(address, server);
    if (this.port) {
      // not there is not the end of it: asked again the next time somebody looks
      return void (await listening(server, this.port, address).catch(() => this.#servers.delete(address)));
    }
    // a port that stays the same from one time to the next: what the page keeps in the browser belongs to it
    if (!this.passing) for (let port = this.#dashboard + 1; port <= this.#dashboard + 20; port++) {
      if ((await answers(port)) || !(await listening(server, port, address).then(() => true, () => false))) continue;
      this.port = port;
      return;
    }
    await listening(server, 0, address);
    this.port = (server.address() as { port: number }).port;
  }

  close(): void {
    for (const server of this.#servers.values()) server.close();
    for (const socket of this.#sockets) socket.destroy();
    this.#servers.clear();
    this.#moments.clear();
  }

  // Lends a browser on this computer what the user sees for the time of one picture.
  async during<T>(moment: Moment, work: (url: string) => Promise<T>): Promise<T> {
    const key = randomUUID();
    this.#moments.set(key, moment);
    try {
      return await work(`http://127.0.0.1:${this.port}${OWN}shot?${key}`);
    } finally {
      this.#moments.delete(key);
    }
  }
  #momentOf(req: IncomingMessage): Moment | undefined {
    return this.#moments.get(cookies(req.headers.cookie).find((c) => c.startsWith(`${MARK}=`))?.slice(MARK.length + 1) ?? '');
  }

  #headersFor(req: IncomingMessage, upgrade = false): OutgoingHttpHeaders {
    const headers: OutgoingHttpHeaders = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.includes(k)));
    headers.host = `${this.target.host}:${this.target.port}`;
    if (headers.origin) headers.origin = this.#origin;
    if (req.headers.referer) headers.referer = URL.canParse(req.headers.referer) ? this.#origin + pathOf(new URL(req.headers.referer)) : this.#origin;
    const moment = this.#momentOf(req);
    // a cookie that the page has set since counts more than the one it was lent
    const own = cookies(req.headers.cookie).filter((c) => !c.startsWith(`${MARK}=`));
    const names = own.map((c) => c.split('=')[0]);
    const cookie = [...own, ...cookies(moment?.cookie).filter((c) => !names.includes(c.split('=')[0]))].join('; ');
    if (cookie) headers.cookie = cookie;
    else delete headers.cookie;
    if (upgrade) Object.assign(headers, { connection: 'Upgrade', upgrade: req.headers.upgrade });
    else if (wantsPage(req.headers)) headers['accept-encoding'] = 'identity'; // the script has to go in
    return headers;
  }
  #ask(req: IncomingMessage, headers: OutgoingHttpHeaders) {
    const { connect: host, port, secure } = this.target;
    // a connection of its own each time: a program that has just started again would have closed the old ones;
    // a certificate that a program has made for itself is no worse than none, on this computer
    return (secure ? httpsRequest : httpRequest)({ host, port, method: req.method, path: req.url, headers, agent: false, ...(secure && { rejectUnauthorized: false }) });
  }

  #answer(req: IncomingMessage, res: ServerResponse): void {
    const why = refused(req.headers);
    if (why) return void res.writeHead(403, { 'Content-Type': 'text/plain' }).end(why);
    const moment = this.#momentOf(req);
    if (!moment) this.seen = Date.now();
    if (req.url?.startsWith(OWN)) return this.#own(req, res, moment);

    const up = this.#ask(req, this.#headersFor(req));
    up.on('response', (from) => {
      if (moment?.hear && from.statusCode! >= 400 && !req.url!.startsWith('/favicon.ico')) moment.hear({ kind: 'answer', text: `${from.statusCode} ${req.url}` });
      const headers = this.#headersBack(from.headers, req.headers.host!);
      const page = req.method === 'GET' && /^text\/html/i.test(from.headers['content-type'] ?? '') && !from.headers['content-encoding'] && wantsPage(req.headers) && ![204, 304].includes(from.statusCode!);
      if (page) delete headers['content-length'];
      res.writeHead(from.statusCode!, headers);
      res.flushHeaders(); // a stream of events may have nothing to say for a while
      from.on('error', () => res.destroy());
      if (page) from.pipe(withScript()).pipe(res);
      else from.pipe(res);
    });
    up.on('error', () => {
      if (res.headersSent || res.destroyed) return void res.destroy();
      // it starts again after a change of its own code: ask until it is back
      res.writeHead(502, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', ...this.#frames(req.headers.host!) }).end(wantsPage(req.headers) ? '<meta http-equiv="refresh" content="1">' : '');
    });
    res.on('close', () => up.destroy());
    req.pipe(up);
  }

  #own(req: IncomingMessage, res: ServerResponse, moment?: Moment): void {
    const [path, key = ''] = req.url!.slice(OWN.length).split('?');
    if (path === 'page.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' }).end(moment ? (moment.hear ? LISTEN : '') + restore(moment) : PAGE);
    } else if (path === 'heard' && moment?.hear) this.#hear(req, res, moment.hear);
    else if (path === 'open') res.writeHead(204).end(); // heard above
    else if (path === 'shot' && this.#moments.has(key)) {
      res.writeHead(302, { Location: this.#moments.get(key)!.path, 'Set-Cookie': `${MARK}=${key}; Path=/; HttpOnly; SameSite=Lax`, 'Cache-Control': 'no-store' }).end();
    } else res.writeHead(404).end();
  }

  #hear(req: IncomingMessage, res: ServerResponse, hear: NonNullable<Moment['hear']>): void {
    let text = '';
    req.setEncoding('utf8').on('data', (d) => (text = (text + d).slice(0, 4000))).on('end', () => {
      res.writeHead(204).end();
      try {
        const { kind, text: said } = JSON.parse(text);
        if (['error', 'answer', 'console', 'empty', 'wide'].includes(kind)) hear({ kind, text: String(said) });
      } catch { /* the page may send anything here */ }
    });
  }

  // Who may show the page: the dashboard at the address that it was asked for by, and nobody else.
  #frames(host: string): OutgoingHttpHeaders {
    const name = new URL(`http://${host}`).hostname;
    return { 'Content-Security-Policy': `frame-ancestors 'self' http://${name}:${this.#dashboard} https://${name}:*` };
  }
  #headersBack(from: IncomingHttpHeaders, host: string): OutgoingHttpHeaders {
    const headers: OutgoingHttpHeaders = Object.fromEntries(Object.entries(from).filter(([k]) => ![...HOP, 'x-frame-options', 'strict-transport-security'].includes(k)));
    const policy = withoutFrames(String(from['content-security-policy'] ?? ''));
    delete headers['content-security-policy'];
    const frames = this.#frames(host)['Content-Security-Policy'] as string;
    headers['Content-Security-Policy'] = policy ? [policy, frames] : frames;
    if (from['set-cookie']) headers['set-cookie'] = from['set-cookie'].map(plainCookie);
    const to = from.location && URL.canParse(from.location) ? new URL(from.location) : null;
    if (to && Number(to.port) === this.target.port && [this.target.host, 'localhost', '127.0.0.1', '[::1]'].includes(to.hostname)) headers.location = pathOf(to);
    return headers;
  }

  #upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    if (refused(req.headers)) return void socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const up = this.#ask(req, this.#headersFor(req, true));
    up.on('upgrade', (from, far, first) => {
      const lines = Object.entries(from.headers).flatMap(([k, v]) => [v ?? []].flat().map((x) => `${k}: ${x}`));
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (first.length) socket.write(first);
      if (head.length) far.write(head);
      this.#live++;
      far.on('error', () => far.destroy()).on('close', () => socket.destroy());
      socket.on('close', () => {
        this.#live--;
        this.seen = Date.now();
        far.destroy();
      });
      far.pipe(socket).pipe(far);
    });
    up.on('response', (from) => {
      socket.end(`HTTP/1.1 ${from.statusCode} ${from.statusMessage}\r\nConnection: close\r\n\r\n`);
      from.resume();
    });
    up.on('error', () => socket.destroy());
    socket.on('close', () => up.destroy());
    up.end();
  }
}

const pathOf = (u: URL): string => u.pathname + u.search + u.hash;
const listening = (server: Server, port: number, address: string): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, address, () => {
      server.off('error', reject);
      server.on('error', () => undefined);
      resolve();
    });
  });
// Whether something answers at a port of this computer.
export const answers = (port: number, host = '127.0.0.1'): Promise<boolean> =>
  new Promise((resolve) => {
    const s = connect({ port, host, timeout: 1000 });
    const end = (yes: boolean) => (s.destroy(), resolve(yes));
    s.on('connect', () => end(true)).on('error', () => end(false)).on('timeout', () => end(false));
  });
