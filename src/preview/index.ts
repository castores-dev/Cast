import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, get as httpGet, type Server } from 'node:http';
import { get as httpsGet } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, matchesGlob, relative, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import express from 'express';
import { attachmentsDir } from '../attachments.ts';
import { emitChange } from '../bus.ts';
import { notLive, type Change } from '../changes.ts';
import { config } from '../config.ts';
import type { Db } from '../db/pool.ts';
import { fileAt, git, liveRef } from '../git.ts';
import { Trouble } from '../language.ts';
import { onlyOwnPages } from '../origin.ts';
import { currentOrg, paths, type Org } from '../project.ts';
import { tailscaleAddress } from '../remote.ts';
import { agentEnv } from '../runtimes/env.ts';
import { onWindows, stop } from '../runtimes/start.ts';
import { lastEvent, listAgents, logEvent, type Event } from '../store.ts';
import { projectPath } from '../workers.ts';
import { fenceFor, holdOf, stateOf } from './check.ts';
import { findHow, folderTree, installFor, MAX_COMMAND, type How, type Tree } from './how.ts';
import { Proxy, type Heard, type Moment, type Target } from './proxy.ts';
import { runCommand } from './run.ts';
import { canShoot, shoot, type Shoot } from './screenshot.ts';

// The pages that a project has, to look at beside the conversation: of any agent's version while it is still being
// worked on, or of what is live. A preview runs the project's own program on this computer, as the CEO would in a
// terminal, so nothing starts by itself: the command is shown, and pressing the button is the go-ahead for it. The
// same command does not have to be confirmed again. One preview runs per project; it ends twenty minutes after its page has
// been closed everywhere, so that a forgotten program does not keep its memory, and with the coordinator.
//
// A check is another thing: an agent has a version started, opened as computers and phones show it, and stopped again,
// before the CEO is asked to look at it. It is a run of its own, which the preview of the CEO does not notice.

export type Version = Pick<Change, 'key' | 'at' | 'agent' | 'worker' | 'title' | 'decision'>; // 'main': what is live
export type Way = How & { from: 'files' | 'agent' | 'ceo'; approved: boolean };
export type Status = 'starting' | 'ready' | 'failed' | 'stopped';
export type RunView = { key: string; command: string | null; dir: string; status: Status; why: Why | null; code: number | null; lines: string[]; port: number | null; path: string; at: number };
type Why = 'ended' | 'silent' | 'slow' | 'idle' | 'gone';
type Run = {
  projectId: string; key: string; command: string | null; dir: string; top: string; root: string; // the folder of the version, and the one in it where it starts
  status: Status; why: Why | null; code: number | null;
  lines: string[]; rest: string; heard: number; // when it last printed something
  child: ChildProcess | null; files: Server | null; port: number; // the port it is told to take
  proxy: Proxy | null; path: string; at: number;
  typed: boolean; // by the CEO, and nobody else's proposal
  check: { scratch: string; fenced: boolean } | null; // nobody has it on the screen
};
// What came of it. `pictures`: where they are; none where no browser is there to take them.
export type Opened = {
  ok: boolean; key: string; command: string | null; dir: string; state: string;
  why: Why | 'page' | null; lines: string[]; heard: Heard[]; pictures: string[]; fenced: boolean;
  pages: string[]; // the first is the one it opens with
  unsure: boolean; // it does not start in the sandbox, and the CEO has started it outside
};
// How things stand with the version that the CEO gets to see
export type Standing = { key: string; who: string; state: string; checked: boolean; failed: boolean };

const MAIN = 'main';
const KEPT_LINES = 200;
const SHOWN_LINES = 40;
const QUIET_MS = 3 * 60_000; // nothing printed and nothing there: it will not come any more
const LONGEST_MS = 15 * 60_000;
const NOT_A_PAGE_MS = 5000; // something answers, but not with a page: perhaps the page comes up after it
const IDLE_MS = 20 * 60_000; // without a word from a page that shows it (web/desk/preview.js, page.js)
const STOP_MS = 10_000;
const CHECK_MS = 5 * 60_000; // the first time everything may have to be installed
const SIZES = [['computer', 1280, 800], ['phone', 390, 844]] as const;
const SCREENS = 5; // of a long page, at each size
const SCREENS_MORE = 3; // of each further page
const LOCAL = /\b(https?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|(?:[\w-]+\.)+localhost)(?![\w-]|\.\w)(?::(\d{1,5}))?(\/[\w\-.~%!$&*+,;=:@/?#]*)?/gi;

export function addressesIn(line: string): (Target & { path: string })[] {
  return [...line.matchAll(LOCAL)].map(([, scheme, name, port, path]) => {
    const secure = scheme.toLowerCase() === 'https';
    const host = ['0.0.0.0', '[::]'].includes(name) ? 'localhost' : name.toLowerCase();
    return { secure, host, connect: host === '127.0.0.1' ? host : 'localhost', port: Number(port ?? (secure ? 443 : 80)), path: path?.replace(/[.,;:!]+$/, '') || '/' };
  });
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer().on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

// What answers there: a page, something else, or nothing yet. A first page may have to be built.
function probe(t: Target & { path: string }): Promise<'page' | 'other' | null> {
  return new Promise((resolve) => {
    const options = { host: t.connect, port: t.port, path: t.path.split('#')[0], headers: { host: `${t.host}:${t.port}`, accept: 'text/html,*/*' }, timeout: 30_000, ...(t.secure && { rejectUnauthorized: false }) };
    const req = (t.secure ? httpsGet : httpGet)(options, (res) => {
      const status = res.statusCode!;
      res.destroy();
      resolve((status < 300 && /^text\/html/i.test(res.headers['content-type'] ?? '')) || (status >= 300 && status < 400) ? 'page' : 'other');
    });
    req.on('error', () => resolve(null)).on('timeout', () => req.destroy());
  });
}

// The files as they are. A link in the project may not lead out of it, and what the agents may not read stays unread.
function fileServer(root: string, denied: string[]): Promise<Server> {
  const top = realpathSync(root);
  const app = express();
  app.use(onlyOwnPages);
  app.use((req, res, next) => {
    let path = '';
    try {
      path = realpathSync(join(top, decodeURIComponent(req.path)));
    } catch {
      return void res.status(404).end();
    }
    const rel = relative(top, path).replaceAll(sep, '/');
    if (rel.startsWith('..') || rel.split('/').some((p) => p.startsWith('.')) || denied.some((g) => matchesGlob(rel, g))) return void res.status(404).end();
    next();
  });
  app.use(express.static(top, { cacheControl: false }));
  return new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
}

const whole = ({ install, command }: How): string | null => (install && command ? `${install} && ${command}` : command);
// The program and everything it has started.
function signal(run: Run, name: NodeJS.Signals | 0): boolean {
  if (!run.child?.pid) return false;
  try {
    return process.kill(-run.child.pid, name);
  } catch {
    return false; // none of them is left
  }
}

export class Previews {
  #db: Db;
  #dashboard: number;
  #shoot: Shoot;
  #closed: () => number[]; // ports of the coordinator, which no preview leads to
  #runs = new Map<string, Run>();
  #turn = new Map<string, Promise<unknown>>(); // one start or stop after the other, per project
  #shooting: Promise<unknown> | null = null;
  #checks = new Set<Run>();
  #checking = new Map<string, Promise<unknown>>(); // one after the other, per project
  #idle: NodeJS.Timeout;
  #idleMs: number;
  #told = new Map<string, NodeJS.Timeout>();
  #last = () => [...this.#runs.values(), ...this.#checks].forEach((r) => (onWindows ? r.child && stop(r.child) : signal(r, 'SIGTERM'))); // also when the coordinator ends on an error

  constructor(db: Db, { dashboard = config.port, closed = () => [], picture = shoot, idleMs = IDLE_MS }: { dashboard?: number; closed?: () => number[]; picture?: Shoot; idleMs?: number } = {}) {
    this.#db = db;
    this.#dashboard = dashboard;
    this.#closed = closed;
    this.#shoot = picture;
    this.#idleMs = idleMs;
    this.#idle = setInterval(() => this.#sweep(), idleMs / 20);
    this.#idle.unref();
  }

  // ---- what there is to look at, and how it is started ----

  async #versions(projectId: string): Promise<Version[]> {
    const { repo } = paths(projectId);
    if (!existsSync(repo)) return [];
    const [open, last] = await Promise.all([notLive(this.#db, projectId), git(repo, 'log', '-1', '--format=%cI%x1f%s', liveRef(currentOrg(projectId))).catch(() => '')]);
    const [at, title] = last.split('\x1f');
    return [
      ...open.map(({ key, at, agent, worker, title, decision }) => ({ key, at, agent, worker, title, decision })),
      ...(at ? [{ key: MAIN, at, title, agent: null, worker: null, decision: null }] : []),
    ];
  }

  async #folderOf(projectId: string, key: string): Promise<string | null> {
    const p = paths(projectId);
    if (key === MAIN) return join(p.base, 'preview');
    const [, kind, id] = /^([aw])(\d{1,15})$/.exec(key) ?? [];
    if (!kind) return null;
    const dir = kind === 'a'
      ? (await listAgents(this.#db, projectId)).filter((a) => a.id === Number(id)).map((a) => p.worktree(a.name))[0]
      : (await this.#db.query('SELECT worktree FROM workers WHERE id = $1 AND project_id = $2', [id, projectId])).rows[0]?.worktree;
    return dir && existsSync(dir) ? dir : null;
  }

  // What is live has a folder of its own, made when it is first started; until then its files are read from Git.
  async #treeOf(projectId: string, key: string): Promise<Tree | null> {
    const dir = await this.#folderOf(projectId, key);
    if (!dir) return null;
    if (key !== MAIN) return folderTree(dir);
    const { repo } = paths(projectId);
    const live = liveRef(currentOrg(projectId));
    const files = new Set<string>();
    for (const f of (await git(repo, 'ls-tree', '-r', '--name-only', '-z', live).catch(() => '')).split('\0')) {
      const parts = f.split('/');
      for (let i = 1; i <= parts.length; i++) files.add(parts.slice(0, i).join('/'));
    }
    return { has: (path) => files.has(path) || (/(^|\/)node_modules$/.test(path) && existsSync(join(dir, path))), read: (path) => fileAt(repo, live, path) };
  }

  async #wayOf(projectId: string, key: string): Promise<Way | null> {
    const tree = await this.#treeOf(projectId, key);
    if (!tree) return null;
    const [agent, ceo] = await Promise.all([lastEvent(this.#db, projectId, 'preview.suggested'), lastEvent(this.#db, projectId, 'preview.typed')]);
    const told = [agent, ceo].filter((e) => e !== null).sort((a, b) => b.id - a.id)[0];
    let way: How & Pick<Way, 'from'>;
    if (told && (!told.payload.dir || tree.has(told.payload.dir))) {
      const { command, dir } = told.payload;
      // it was told where everything was installed already; another version has a folder of its own
      const install = /\b(install|ci|sync)\b/.test(command) ? undefined : await installFor(tree, dir);
      way = { command, dir, ...(install && { install }), from: told === agent ? 'agent' : 'ceo' };
    }
    else {
      const found = await findHow(tree);
      if (!found) return null;
      way = { ...found, from: 'files' };
    }
    const command = whole(way);
    return { ...way, approved: command === null || (await lastEvent(this.#db, projectId, 'preview.approved', { covers: [command], dir: way.dir })) !== null };
  }

  async look(projectId: string, key?: string): Promise<{ versions: Version[]; key: string | null; way: { command: string | null; dir: string; approved: boolean } | null; run: RunView | null; pictures: boolean }> {
    const versions = await this.#versions(projectId);
    const run = this.run(projectId);
    // one that has gone live while it was being looked at
    const agent = Number(/^a(\d+)$/.exec(run?.key ?? '')?.[1]);
    if (agent && run!.port && !versions.some((v) => v.key === run!.key)) versions.unshift({ key: run!.key, at: versions[0]?.at ?? '', agent, worker: null, title: '', decision: null });
    let at = versions.find((v) => v.key === (key ?? (run && run.status !== 'stopped' ? run.key : undefined)))?.key ?? null;
    let way = at && (await this.#wayOf(projectId, at));
    // the latest work that has something to show
    if (!at) for (const v of versions) if ((way = await this.#wayOf(projectId, v.key)) && (at = v.key)) break;
    return { versions, key: at ?? versions[0]?.key ?? null, way: way ? { command: whole(way), dir: way.dir, approved: way.approved } : null, run, pictures: this.#shoot !== shoot || canShoot() };
  }

  // `looking`: somebody has it open, which a page that asks for nothing more does not show by itself.
  run(projectId: string, looking = false): RunView | null {
    const r = this.#runs.get(projectId);
    if (!r) return null;
    if (r.proxy && looking) r.proxy.seen = Date.now();
    if (r.proxy) void this.#reach(r.proxy).catch(() => undefined);
    const lines = r.rest.trim() ? [...r.lines, r.rest] : r.lines;
    return { key: r.key, command: r.command, dir: r.dir, status: r.status, why: r.why, code: r.code, lines: lines.slice(-SHOWN_LINES), port: r.proxy?.port ?? null, path: r.path, at: r.at };
  }

  // ---- starting and stopping ----

  #inTurn<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.#turn.get(projectId) ?? Promise.resolve()).then(work, work);
    this.#turn.set(projectId, next.catch(() => undefined));
    return next;
  }

  // `command` as the CEO has it on the screen: that and nothing else is what they have agreed to.
  start(projectId: string, key: string, how: How): Promise<RunView> {
    return this.#inTurn(projectId, async () => {
      const org = currentOrg(projectId);
      const command = how.command?.trim() ?? null;
      if (command !== null && (!command || command.length > MAX_COMMAND || /[\x00-\x1f\x7f]/.test(command))) throw new Trouble(`One line of at most ${MAX_COMMAND} characters`, `命令要写在一行里，最多 ${MAX_COMMAND} 个字符`);
      const top = await this.#folderOf(projectId, key);
      if (!top) throw new Trouble('This version is not there any more', '这个版本已经不在了，请刷新');
      const way = await this.#wayOf(projectId, key);
      if (key === MAIN) await this.#checkOut(paths(projectId).repo, top, liveRef(org));
      const at = projectPath(top, how.dir || '.', org.denied_paths);
      const root = 'error' in at ? '' : join(top, at.rel);
      if (!root || !existsSync(root) || relative(realpathSync(top), realpathSync(root)).startsWith('..')) throw new Trouble('This folder is not in the project', '项目里没有这个文件夹');
      const known = way !== null && whole(way) === command && way.dir === how.dir;
      // what needs to be installed first now may be there the next time
      if (command !== null && !(known && way.approved)) await logEvent(this.#db, projectId, null, 'preview.approved', { command, dir: how.dir, covers: known && way.command ? [command, way.command] : [command] });
      await this.#end(projectId);
      const run: Run = { projectId, key, command, dir: how.dir, top, root, status: 'starting', why: null, code: null, lines: [], rest: '', heard: Date.now(), child: null, files: null, port: await freePort(), proxy: null, path: '/', at: Date.now(), typed: command !== null && !known, check: null };
      this.#runs.set(projectId, run);
      if (command === null) {
        await this.#serve(run, org);
      } else {
        this.#launch(run, org);
        void this.#watch(run).catch((e) => {
          console.error('[preview]', e);
          if (run.status === 'starting') this.#over(run, 'failed', 'silent');
          return this.#kill(run);
        });
      }
      this.#tell(run, true);
      return this.run(projectId)!;
    });
  }

  async #serve(run: Run, org: Org): Promise<void> {
    run.files = await fileServer(run.root, org.denied_paths);
    await this.#ready(run, { connect: '127.0.0.1', host: '127.0.0.1', port: (run.files.address() as AddressInfo).port, secure: false, path: '/' });
  }

  async #checkOut(repo: string, dir: string, live: string): Promise<void> {
    await git(repo, 'fetch', 'origin', '--prune').catch(() => undefined); // without a network: as it was last known
    if (existsSync(dir)) return void (await git(dir, 'checkout', '--quiet', '--force', '--detach', live));
    await git(repo, 'worktree', 'prune');
    await git(repo, 'worktree', 'add', '--quiet', '--detach', dir, live);
  }

  #launch(run: Run, org: Org): void {
    process.off('exit', this.#last).on('exit', this.#last);
    const fence = run.check?.fenced ? fenceFor(org, run.top, run.check.scratch) : null;
    const env = { ...agentEnv(org.agent_env), ...fence?.env, PORT: String(run.port), BROWSER: 'none', PYTHONUNBUFFERED: '1' };
    const child = runCommand(run.command!, { cwd: run.root, env, fence: fence?.profile });
    run.child = child;
    const hear = (chunk: string) => {
      run.heard = Date.now();
      const parts = (run.rest + stripVTControlCharacters(chunk)).split(/\r\n|\n|\r/);
      run.rest = parts.pop()!.slice(-2000);
      run.lines.push(...parts.filter((l) => l.trim()).map((l) => l.slice(0, 500)));
      run.lines.splice(0, run.lines.length - KEPT_LINES);
      this.#tell(run);
    };
    child.stdout!.setEncoding('utf8').on('data', hear);
    child.stderr!.setEncoding('utf8').on('data', hear);
    child.stdin!.on('error', () => undefined);
    child.stdio[3]?.on('error', () => undefined);
    child.on('error', (e) => hear(`${e.message}\n`));
    child.on('close', (code) => {
      signal(run, 'SIGTERM'); // what it has left behind
      run.child = null; // its number may belong to somebody else from now on
      run.code = code;
      if (run.status === 'starting' || run.status === 'ready') this.#over(run, 'failed', 'ended');
    });
  }

  // Until the page is there. The program says where in what it prints, or it has taken the port it was given.
  async #watch(run: Run): Promise<void> {
    const began = Date.now();
    const others = new Map<number, number>(); // port → since when something answers there that is no page
    while (run.status === 'starting') {
      const closed = [this.#dashboard, ...this.#closed(), ...[...this.#runs.values(), ...this.#checks].flatMap((r) => r.proxy?.port ?? [])];
      const said = [...run.lines, run.rest].flatMap(addressesIn);
      const given = { connect: 'localhost', host: 'localhost', port: run.port, secure: false, path: '/' };
      const all = [...said, given].filter((t, i, list) => !closed.includes(t.port) && list.findIndex((x) => x.port === t.port) === i);
      for (const t of all) {
        const got = await probe(t);
        if (run.status !== 'starting') return;
        if (got === 'other' && !others.has(t.port)) others.set(t.port, Date.now());
        if (got === 'page' || (got === 'other' && Date.now() - others.get(t.port)! > NOT_A_PAGE_MS)) return void (await this.#ready(run, t));
      }
      if (Date.now() - run.heard > QUIET_MS || Date.now() - began > LONGEST_MS) {
        this.#over(run, 'failed', 'silent');
        return void (await this.#kill(run));
      }
      await later(300);
    }
  }

  async #ready(run: Run, { path, ...target }: Target & { path: string }): Promise<void> {
    const proxy = new Proxy(target, this.#dashboard, run.check !== null);
    await (run.check ? proxy.listen(['127.0.0.1']) : this.#reach(proxy));
    if (run.status !== 'starting') return proxy.close(); // stopped meanwhile
    Object.assign(run, { proxy, path, status: 'ready' satisfies Status });
    // one that works is how it starts from now on
    if (run.typed) await logEvent(this.#db, run.projectId, null, 'preview.typed', { command: run.command, dir: run.dir });
    this.#tell(run, true);
  }
  #reach(proxy: Proxy): Promise<void> {
    const far = config.remoteAccess === 'tailscale' ? tailscaleAddress() : null;
    return proxy.listen(['127.0.0.1', ...(far ? [far] : [])]);
  }

  #over(run: Run, status: Status, why: Why | null): void {
    Object.assign(run, { status, why });
    run.proxy?.close();
    run.proxy = null;
    run.files?.close();
    run.files = null;
    this.#tell(run, true);
  }

  // Asks it to stop, and makes it when it does not.
  async #kill(run: Run): Promise<void> {
    if (!run.child?.pid) return;
    if (onWindows) return stop(run.child);
    signal(run, 'SIGTERM');
    const until = Date.now() + STOP_MS;
    while (signal(run, 0)) {
      if (Date.now() > until) return void signal(run, 'SIGKILL');
      await later(50);
    }
  }
  async #end(projectId: string, why: Why | null = null): Promise<void> {
    const run = this.#runs.get(projectId);
    if (run) await this.#close(run, why);
  }
  async #close(run: Run, why: Why | null = null): Promise<void> {
    if (run.status === 'starting' || run.status === 'ready') this.#over(run, 'stopped', why);
    await this.#kill(run);
  }
  stop(projectId: string, why: Why | null = null): Promise<void> {
    return this.#inTurn(projectId, () => this.#end(projectId, why));
  }
  async stopAll(): Promise<void> {
    clearInterval(this.#idle);
    await Promise.all([...[...this.#runs.keys()].map((id) => this.stop(id)), ...[...this.#checks].map((r) => this.#close(r, 'gone'))]);
  }
  #sweep(): void {
    for (const r of this.#runs.values()) {
      if (r.status !== 'starting' && r.status !== 'ready') continue;
      if (!existsSync(r.root)) void this.stop(r.projectId, 'gone'); // its version was merged or thrown away
      else if (r.proxy && r.proxy.idleMs > this.#idleMs) void this.stop(r.projectId, 'idle');
    }
  }

  // What it prints comes in bursts: the page is told twice a second at most.
  #tell({ projectId, check }: Run, now = false): void {
    if (check) return;
    if (now) {
      clearTimeout(this.#told.get(projectId));
      this.#told.delete(projectId);
      return emitChange({ projectId, type: 'preview' });
    }
    if (this.#told.has(projectId)) return;
    this.#told.set(projectId, setTimeout(() => {
      this.#told.delete(projectId);
      emitChange({ projectId, type: 'preview' });
    }, 500).unref());
  }

  // ---- pictures ----

  async picture(projectId: string, { width, height, ...moment }: Moment & { width: number; height: number }): Promise<Buffer> {
    const proxy = this.#runs.get(projectId)?.proxy;
    if (!proxy) throw new Trouble('The preview is not running', '预览没有在运行');
    const number = (x: unknown, from: number, to: number) => Math.min(to, Math.max(from, Math.round(Number(x)) || 0));
    const path = /^\/(?![/\\])[^\s\\]*$/.test(moment.path) ? moment.path : '/';
    if (this.#shooting) throw new Trouble('The last picture is still being taken', '上一张还没有截完，请稍等');
    try {
      const { pictures } = await this.#shot(() => proxy.during({ ...moment, path, x: number(moment.x, 0, 1e6), y: number(moment.y, 0, 1e6) }, (url) => this.#shoot(url, number(width, 200, 3000), number(height, 200, 3000), 1)));
      return pictures[0];
    } catch (e) {
      console.error('[preview] no picture:', e);
      throw new Trouble('No picture could be taken', '没有截成，请重试');
    }
  }
  // One at a time: each starts a browser.
  async #shot<T>(work: () => Promise<T>): Promise<T> {
    while (this.#shooting) await this.#shooting.catch(() => undefined);
    const mine = work();
    this.#shooting = mine;
    try {
      return await mine;
    } finally {
      this.#shooting = null;
    }
  }

  // ---- opened by an agent, before the CEO is asked to look ----

  // The version that the CEO gets to see, and whether it has been opened as it is now; null: there is none, or Cast may
  // not open it by itself here.
  async standing(projectId: string, key?: string): Promise<Standing | null> {
    const at = await this.#toShow(projectId, key);
    if (!at || ['ask', 'never'].includes(holdOf(currentOrg(projectId), whole(at.way), { approved: at.way.approved, lead: at.who }).how)) return null;
    const state = await this.#stateOf(projectId, at.version.key);
    if (!state) return null;
    const last = await this.checkedAs(projectId, state);
    // the CEO has had it running, and it only does not in the sandbox: that says nothing about the page
    if (last?.payload.unsure) return null;
    return { key: at.version.key, who: at.who ?? MAIN, state, checked: last?.payload.ok === true, failed: last?.payload.ok === false };
  }
  checkedAs(projectId: string, state: string): Promise<Event | null> {
    return lastEvent(this.#db, projectId, 'preview.checked', { state });
  }

  async #toShow(projectId: string, key?: string): Promise<{ version: Pick<Version, 'key' | 'agent'>; who: string | null; way: Way } | null> {
    const own = Number(/^a(\d+)$/.exec(key ?? '')?.[1]);
    const all: Pick<Version, 'key' | 'agent'>[] = own ? [{ key: key!, agent: own }] : (await this.#versions(projectId)).filter((v) => !key || v.key === key);
    for (const version of all) {
      const way = await this.#wayOf(projectId, version.key);
      if (way) return { version, way, who: version.agent === null ? null : ((await listAgents(this.#db, projectId)).find((a) => a.id === version.agent)?.name ?? null) };
    }
    return null;
  }
  async #stateOf(projectId: string, key: string): Promise<string | null> {
    if (key === MAIN) return git(paths(projectId).repo, 'rev-parse', `${liveRef(currentOrg(projectId))}^{tree}`).catch(() => null);
    const dir = await this.#folderOf(projectId, key);
    return dir && stateOf(dir);
  }

  // `how`: as an agent proposes to start it; else as it is known to be started. Says why not, where it is not for Cast
  // to start it: no way to start it is known, or the project does not let an agent run it.
  // `more`: pages to open besides the first.
  check(projectId: string, key: string, by: number, how?: How, more: string[] = []): Promise<Opened | 'none' | 'ask' | 'never'> {
    const next = (this.#checking.get(projectId) ?? Promise.resolve()).then(() => this.#check(projectId, key, by, how, more));
    this.#checking.set(projectId, next.catch(() => undefined));
    return next;
  }
  async #check(projectId: string, key: string, by: number, how: How | undefined, more: string[]): Promise<Opened | 'none' | 'ask' | 'never'> {
    const org = currentOrg(projectId);
    const at = how ? null : await this.#toShow(projectId, key);
    if (!how && !at) return 'none';
    const way: How & { approved: boolean } = at?.way ?? { ...how!, approved: how!.command !== null && (await lastEvent(this.#db, projectId, 'preview.approved', { covers: [how!.command], dir: how!.dir })) !== null };
    const command = whole(way);
    const lead = (await listAgents(this.#db, projectId)).find((a) => `a${a.id}` === key)?.name;
    const { how: hold } = holdOf(org, command, { approved: way.approved, lead });
    if (hold === 'ask' || hold === 'never') return hold;
    const top = await this.#folderOf(projectId, key);
    if (!top || !existsSync(join(top, way.dir))) return 'none';
    const scratch = mkdtempSync(join(tmpdir(), 'cast-check-'));
    const run: Run = { projectId, key, command, dir: way.dir, top, root: join(top, way.dir), status: 'starting', why: null, code: null, lines: [], rest: '', heard: Date.now(), child: null, files: null, port: await freePort(), proxy: null, path: '/', at: Date.now(), typed: false, check: { scratch, fenced: hold === 'fence' } };
    this.#checks.add(run);
    try {
      if (command === null) await this.#serve(run, org);
      else {
        this.#launch(run, org);
        const watched = this.#watch(run);
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise((r) => (timer = setTimeout(r, CHECK_MS, 'late')));
        if ((await Promise.race([watched, late])) === 'late') this.#over(run, 'failed', 'slow');
        clearTimeout(timer);
      }
      // it may be one that cannot run twice: then what the CEO has open is the same version
      const open = this.#runs.get(projectId);
      const proxy = run.proxy ?? (open?.key === key && open.command === command ? open.proxy : null);
      const heard: Heard[] = [];
      const first = run.proxy ? run.path : (open?.path ?? '/');
      const pages = [...new Set([first, ...more])];
      const pictures = proxy ? await this.#look(proxy, pages, join(attachmentsDir(projectId), 'preview', key), heard) : [];
      const bad = heard.some((h) => h.kind === 'error' || h.kind === 'empty' || (h.kind === 'answer' && h.text.endsWith(` ${h.page ?? first}`)));
      const lines = (run.rest.trim() ? [...run.lines, run.rest] : run.lines).slice(-SHOWN_LINES);
      const done: Opened = { ok: proxy !== null && !bad, key, command, dir: way.dir, state: (await this.#stateOf(projectId, key)) ?? '', why: proxy ? (bad ? 'page' : null) : run.why, lines, heard, pictures, pages, fenced: hold === 'fence', unsure: !proxy && hold === 'fence' && way.approved };
      await logEvent(this.#db, projectId, by, 'preview.checked', { state: done.state, ok: done.ok, key, command, dir: way.dir, why: done.why, pictures, unsure: done.unsure });
      return done;
    } finally {
      await this.#close(run);
      this.#checks.delete(run);
      rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  // The pages as a computer and as a phone shows them. Each thing that is wrong counts once.
  async #look(proxy: Proxy, pages: string[], to: string, heard: Heard[]): Promise<string[]> {
    rmSync(to, { recursive: true, force: true, maxRetries: 3 }); // a shorter page leaves none of the longer one
    mkdirSync(to, { recursive: true });
    const files: string[] = [];
    for (const [i, path] of pages.entries()) files.push(...(await this.#lookAt(proxy, path, to, heard, i)));
    return files;
  }
  async #lookAt(proxy: Proxy, path: string, to: string, heard: Heard[], nth: number): Promise<string[]> {
    const files: string[] = [];
    const [screens, page] = nth ? [SCREENS_MORE, { page: path }] : [SCREENS, {}];
    for (const [name, width, height] of this.#shoot === shoot && !canShoot() ? [] : SIZES) {
      const hear = (h: Heard) => {
        if (h.kind === 'wide') h = { ...h, text: `${name} ${h.text}` };
        const ofPage = h.kind === 'wide' || h.kind === 'empty';
        if (heard.length < 20 && !heard.some((x) => x.kind === h.kind && x.text === h.text && (!ofPage || x.page === page.page))) heard.push({ ...h, ...page });
      };
      const shot = () => this.#shot(() => proxy.during({ path, x: 0, y: 0, local: {}, session: {}, cookie: '', hear }, (url) => this.#shoot(url, width, height, screens)));
      const got = await shot().catch(shot).catch((e) => void console.error('[preview] no picture:', e));
      if (!got) continue;
      if (got.all > screens) heard.push({ kind: 'long', text: `${name} ${got.all}`, ...page });
      for (const [i, png] of got.pictures.entries()) {
        const file = join(to, `${nth ? `page-${nth + 1}-` : ''}${name}${i ? `-${i + 1}` : ''}.png`);
        writeFileSync(file, png);
        files.push(file);
      }
    }
    if (files.length) return files;
    // without a browser: whether the page answers at all
    const status = await fetch(`http://127.0.0.1:${proxy.port}${path}`, { headers: { accept: 'text/html' } }).then((r) => (void r.body?.cancel(), r.status), () => 0);
    if (!status || status >= 400) heard.push({ kind: 'answer', text: `${status || 502} ${path}`, ...page });
    return [];
  }
}
