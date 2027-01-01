import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { which } from '../runtimes/program.ts';

// Pictures of a page, without anything to install: macOS has a browser engine of its own to ask; elsewhere a Chrome,
// Edge or Chromium that is on the computer takes them.

const run = promisify(execFile);
const LIMIT_MS = 60_000;
// One picture for each screen of the page, from where it opens down, `screens` at most. `all`: how many screens it has.
export type Shots = { pictures: Buffer[]; all: number };
export type Shoot = (url: string, width: number, height: number, screens: number) => Promise<Shots>;

const NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'];
const PROGRAMS = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'Chromium/Application/chrome.exe'];
export function browserHere(): string | null {
  if (process.platform !== 'win32') return NAMES.map((n) => which(n)).find((f) => f !== null) ?? null;
  const roots = ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].flatMap((k) => process.env[k] ?? []);
  return roots.flatMap((r) => PROGRAMS.map((p) => join(r, p))).find((f) => existsSync(f)) ?? null;
}
export const canShoot = (): boolean => process.platform === 'darwin' || browserHere() !== null;

// The browser is asked over a pipe (the DevTools protocol), which nothing else on the computer can reach. Its window is no
// measure for the page: on Windows none is narrower than about 500 pixels, and a phone is.
export async function withBrowser(bin: string, url: string, width: number, height: number, screens: number, dir: string): Promise<Shots> {
  const child = spawn(bin, ['--headless=new', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-extensions', `--user-data-dir=${join(dir, 'profile')}`, '--remote-debugging-pipe', 'about:blank'], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  child.once('error', () => undefined);
  if (child.pid === undefined) throw new Error(`cannot start ${bin}`);
  const gone = new Promise<void>((r) => child.once('close', () => r()));
  const waiting = new Map<number, { done: (x: any) => void; failed: (e: Error) => void }>();
  let loaded = () => {};
  const loading = new Promise<void>((r) => (loaded = r));
  const end = (why: string) => {
    for (const w of waiting.values()) w.failed(new Error(why));
    waiting.clear();
  };
  child.once('exit', (code) => end(`the browser ended (${code})`));
  const [to, from] = [child.stdio[3] as Writable, child.stdio[4] as Readable];
  to.on('error', () => undefined); // its end is heard above
  let rest = '';
  from.setEncoding('utf8').on('data', (chunk: string) => {
    const parts = (rest + chunk).split('\0');
    rest = parts.pop()!;
    for (const part of parts) {
      const m = JSON.parse(part);
      if (m.method === 'Page.loadEventFired') loaded();
      const w = waiting.get(m.id);
      if (!w) continue;
      waiting.delete(m.id);
      if (m.error) w.failed(new Error(m.error.message));
      else w.done(m.result);
    }
  }).on('error', () => undefined);
  let id = 0;
  let sessionId: string | undefined;
  const ask = (method: string, params: object = {}) => new Promise<any>((done, failed) => {
    if (child.exitCode !== null) return failed(new Error('the browser has ended'));
    waiting.set(++id, { done, failed });
    to.write(`${JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) })}\0`);
  });
  const limit = setTimeout(() => child.kill(), LIMIT_MS);
  try {
    const { targetId } = await ask('Target.createTarget', { url: 'about:blank' });
    sessionId = (await ask('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    await ask('Page.enable');
    await ask('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const { errorText } = await ask('Page.navigate', { url });
    if (errorText) throw new Error(errorText);
    await Promise.race([loading, sleep(20_000, undefined, { ref: false })]);
    await sleep(1500); // what a page fetches and draws by itself, and the way back to where the user was
    const shot = async () => Buffer.from((await ask('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const pictures = [await shot()];
    if (screens < 2) return { pictures, all: 1 };
    const told = await ask('Runtime.evaluate', { expression: 'document.documentElement.scrollHeight', returnByValue: true });
    const all = Math.max(1, Math.ceil((Number(told.result?.value) - 1) / height) || 1);
    while (pictures.length < Math.min(all, screens)) {
      await ask('Runtime.evaluate', { expression: `scrollTo({ left: 0, top: ${pictures.length * height}, behavior: 'instant' })` });
      await sleep(500); // what comes in as it is scrolled to
      pictures.push(await shot());
    }
    return { pictures, all };
  } finally {
    clearTimeout(limit);
    sessionId = undefined;
    void ask('Browser.close').catch(() => undefined);
    const stop = setTimeout(() => child.kill(), 5000);
    await gone; // it holds its files until then
    clearTimeout(stop);
  }
}

export const shoot: Shoot = async (url, width, height, screens) => {
  const dir = mkdtempSync(join(tmpdir(), 'cast-shot-'));
  try {
    if (process.platform !== 'darwin') return await withBrowser(browserHere()!, url, width, height, screens, dir);
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', join(import.meta.dirname, 'webkit.js'), url, String(width), String(height), String(screens), dir], { timeout: LIMIT_MS });
    const all = Number(stdout.trim()) || 1;
    return { pictures: Array.from({ length: Math.min(all, screens) }, (_, i) => readFileSync(join(dir, `${i + 1}.png`))), all };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
};
