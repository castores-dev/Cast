import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { which } from '../runtimes/program.ts';

// A picture of a page, without anything to install: macOS has a browser engine of its own to ask; elsewhere a Chrome,
// Edge or Chromium that is on the computer takes it.

const run = promisify(execFile);
const LIMIT_MS = 60_000;
export type Shoot = (url: string, width: number, height: number) => Promise<Buffer>;

const NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'];
const PROGRAMS = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'Chromium/Application/chrome.exe'];
export function browserHere(): string | null {
  if (process.platform !== 'win32') return NAMES.map((n) => which(n)).find((f) => f !== null) ?? null;
  const roots = ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].flatMap((k) => process.env[k] ?? []);
  return roots.flatMap((r) => PROGRAMS.map((p) => join(r, p))).find((f) => existsSync(f)) ?? null;
}
export const canShoot = (): boolean => process.platform === 'darwin' || browserHere() !== null;

export async function withBrowser(bin: string, url: string, width: number, height: number, dir: string): Promise<Buffer> {
  const file = join(dir, 'page.png');
  await run(bin, ['--headless=new', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(dir, 'profile')}`, `--window-size=${width},${height}`, '--virtual-time-budget=6000', `--screenshot=${file}`, url], { timeout: LIMIT_MS, windowsHide: true });
  return readFileSync(file);
}

export const shoot: Shoot = async (url, width, height) => {
  const dir = mkdtempSync(join(tmpdir(), 'cast-shot-'));
  try {
    if (process.platform !== 'darwin') return await withBrowser(browserHere()!, url, width, height, dir);
    const file = join(dir, 'page.png');
    await run('/usr/bin/osascript', ['-l', 'JavaScript', join(import.meta.dirname, 'webkit.js'), url, String(width), String(height), file], { timeout: LIMIT_MS });
    return readFileSync(file);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
};
