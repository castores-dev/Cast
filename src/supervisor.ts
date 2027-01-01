import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { RESTART_EXIT_CODE, ROOT } from './config.ts';

// Keeps the coordinator running: `npm start` runs this, and it runs src/main.ts.
//  - exit code 75 (restart from the dashboard) → start again right away, on the code now on disk
//  - exit code 0 (Ctrl-C), or `stop` is aborted (SIGTERM, which only reaches this process) → stop
//  - Windows has no SIGTERM, and there the coordinator is ended at once together with this process. So whoever wants
//    both to stop calls at STOP_PIPE; then the line that the two hold is cut, and the coordinator shuts down (main.ts)
//  - a crash → start again after a pause, a longer one if it keeps crashing. It never gives up: nobody would start it again
const CRASH_PAUSE_MS = 5_000;
const MANY_CRASHES = 5;
const LONG_PAUSE_MS = 60_000;
const CRASH_WINDOW_MS = 5 * 60_000;
const STOP_MS = 30_000; // as long as launchd gives it on the Mac
const onWindows = process.platform === 'win32';
export const STOP_PIPE = `\\\\.\\pipe\\castores-${createHash('sha256').update(ROOT.toLowerCase()).digest('hex').slice(0, 16)}`;

export const pauseAfter = (crashes: number): number => (crashes >= MANY_CRASHES ? LONG_PAUSE_MS : CRASH_PAUSE_MS);

export function supervise(script: string, args: string[] = [], onExit?: (code: number) => void, stop?: AbortSignal): Promise<number> {
  const crashes: number[] = [];
  return new Promise((resolve) => {
    const start = () => {
      if (stop?.aborted) return resolve(0);
      const child = spawn(process.execPath, [script, ...args], {
        stdio: onWindows ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
        env: { ...process.env, COORD_SUPERVISED: '1' },
        windowsHide: !process.stdout.isTTY, // in a terminal it shares the window, and Ctrl-C reaches it
      });
      const terminate = () => {
        if (!onWindows) return void child.kill('SIGTERM');
        if (child.connected) child.disconnect();
        setTimeout(() => child.kill(), STOP_MS).unref();
      };
      stop?.addEventListener('abort', terminate, { once: true });
      child.on('exit', (code, signal) => {
        stop?.removeEventListener('abort', terminate);
        const c = code ?? (signal ? 1 : 0);
        onExit?.(c);
        if (stop?.aborted) {
          resolve(0);
        } else if (c === RESTART_EXIT_CODE) {
          console.log('[supervisor] restarting on the current code…');
          start();
        } else if (c === 0) {
          resolve(0);
        } else {
          const now = Date.now();
          crashes.push(now);
          while (crashes.length && crashes[0] < now - CRASH_WINDOW_MS) crashes.shift();
          const pause = pauseAfter(crashes.length);
          console.error(`[supervisor] exited with ${c}${crashes.length > 1 ? ` (${crashes.length} times in 5 minutes)` : ''}; starting again in ${pause / 1000}s`);
          const wait = setTimeout(() => (stop?.removeEventListener('abort', giveUp), start()), pause);
          const giveUp = () => (clearTimeout(wait), resolve(0));
          stop?.addEventListener('abort', giveUp, { once: true });
        }
      });
    };
    start();
  });
}

if (import.meta.main) {
  const stop = new AbortController();
  process.on('SIGINT', () => stop.abort()); // Ctrl-C reaches the child too, and it shuts down; between two starts there is none
  process.on('SIGTERM', () => stop.abort());
  if (onWindows) createServer((caller) => (caller.on('error', () => undefined).end(), stop.abort())).on('error', () => undefined).listen(STOP_PIPE);
  process.exit(await supervise(join(ROOT, 'src', 'main.ts'), [], undefined, stop.signal));
}
