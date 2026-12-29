import assert from 'node:assert/strict';
import { request } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { after, before, test } from 'node:test';
import { setupEnv } from './helpers.ts';

setupEnv();
process.env.DASHBOARD_URL = 'https://team.example.org/';
const { createApp } = await import('../src/server.ts');

// Which requests get past the door is all that matters here: the database only counts them.
let queries = 0;
const db = { query: async () => (queries++, { rows: [], rowCount: 0 }) } as any;
const server = createApp(db, null).listen(0, '127.0.0.1');
let port = 0;
before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  port = (server.address() as AddressInfo).port;
});
after(() => void server.close());

function send(method: string, path: string, headers: Record<string, string>, body = ''): Promise<{ status: number; headers: any; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('another website cannot make the browser act on the dashboard', async () => {
  const own = `127.0.0.1:${port}`;
  for (const origin of ['https://evil.example', 'null', 'http://localhost:3000', `http://127.0.0.1:${port + 1}`, `http://evil.example:${port}`]) {
    queries = 0;
    const r = await send('POST', '/api/projects/demo/pause', { Host: own, Origin: origin, 'Content-Type': 'text/plain' });
    assert.equal(r.status, 403, origin);
    assert.equal(queries, 0, `${origin} reached the database`);
  }
  const page = await send('GET', '/', { Host: own });
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'self'/, 'nor can it show the dashboard inside its own page');
});

test('a foreign name that points at this machine gets nothing, not even to read', async () => {
  for (const host of ['evil.example', `evil.example:${port}`, 'ts.net.evil.example', '127.0.0.1.evil.example', 'evil.example@127.0.0.1']) {
    queries = 0;
    for (const path of ['/', '/api/projects', '/mcp']) {
      const r = await send(path === '/mcp' ? 'POST' : 'GET', path, { Host: host, Authorization: 'Bearer x' });
      assert.ok(r.status === 403 || r.status === 400, `${host} ${path}: ${r.status}`);
    }
    assert.equal(queries, 0, `${host} reached the database`);
  }
  // Node's client fills in an empty Host by itself, so this one is written by hand
  const raw = await new Promise<string>((resolve, reject) => {
    const s = connect(port, '127.0.0.1', () => s.end('GET / HTTP/1.0\r\n\r\n'));
    let text = '';
    s.on('data', (c) => (text += c)).on('end', () => resolve(text)).on('error', reject);
  });
  assert.match(raw, /^HTTP\/1\.1 403/, 'no name at all');
});

test('the CEO’s own ways in keep working', async () => {
  const names = ['127.0.0.1', 'localhost', '[::1]', '100.101.5.7', 'mac.tail1a2b.ts.net', hostname().split('.')[0], 'team.example.org'];
  for (const name of names) {
    const host = `${name}:${port}`;
    assert.equal((await send('GET', '/', { Host: host })).status, 200, `open ${host}`);
    assert.equal((await send('POST', '/api/projects/demo/pause', { Host: host, Origin: `http://${host}` })).status, 200, `press a button on ${host}`);
  }
  // behind `tailscale serve`: https outside, http here
  assert.equal((await send('POST', '/api/projects/demo/pause', { Host: 'mac.tail1a2b.ts.net', Origin: 'https://mac.tail1a2b.ts.net' })).status, 200);
  // the agents, scripts and curl are no browser and send no Origin
  assert.equal((await send('POST', '/api/projects/demo/pause', { Host: `127.0.0.1:${port}` })).status, 200);
  assert.equal((await send('POST', '/mcp', { Host: `127.0.0.1:${port}`, Authorization: 'Bearer x' })).status, 401, 'an unknown token, as before');
});
