import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { RESTART_EXIT_CODE, ROOT } from './config.ts';

// Keeps the coordinator running: `npm start` runs this, and it runs src/main.ts.
//  - exit code 75 (restart from the dashboard) → start again right away, on the code now on disk
//  - exit code 0 (Ctrl-C), or `stop` is aborted (SIGTERM, which only reaches this process) → stop
//  - a crash → start again after a pause, unless it keeps crashing
const CRASH_PAUSE_MS = 5_000;
const MAX_CRASHES = 5;
const CRASH_WINDOW_MS = 5 * 60_000;

export function supervise(script: string, args: string[] = [], onExit?: (code: number) => void, stop?: AbortSignal): Promise<number> {
  const crashes: number[] = [];
  return new Promise((resolve) => {
    const start = () => {
      if (stop?.aborted) return resolve(0);
      const child = spawn(process.execPath, [script, ...args], {
        stdio: 'inherit',
        env: { ...process.env, COORD_SUPERVISED: '1' },
      });
      const terminate = () => void child.kill('SIGTERM');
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
          if (crashes.length >= MAX_CRASHES) {
            console.error(`[supervisor] crashed ${crashes.length} times in 5 minutes; giving up`);
            resolve(c);
          } else {
            console.error(`[supervisor] exited with ${c}; starting again in ${CRASH_PAUSE_MS / 1000}s`);
            setTimeout(start, CRASH_PAUSE_MS);
          }
        }
      });
    };
    start();
  });
}

if (import.meta.main) {
  // Ctrl-C reaches the child too; it shuts down cleanly and exits 0, which ends this process.
  process.on('SIGINT', () => undefined);
  const stop = new AbortController();
  process.on('SIGTERM', () => stop.abort());
  process.exit(await supervise(join(ROOT, 'src', 'main.ts'), [], undefined, stop.signal));
}
