import { rmSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { setTimeout as later } from 'node:timers/promises';

// On Windows a file cannot be moved or deleted while somebody has it open, and a virus scanner opens whatever has just
// been written. A moment later it works. Elsewhere the first try counts.

export async function move(from: string, to: string): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await rename(from, to);
    } catch (e: any) {
      if (process.platform !== 'win32' || tries === 30 || !['EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) throw e;
      await later(100);
    }
  }
}

export const clear = (path: string): void => rmSync(path, { recursive: true, force: true, ...(process.platform === 'win32' && { maxRetries: 10, retryDelay: 50 }) });
