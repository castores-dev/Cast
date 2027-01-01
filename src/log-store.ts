import { readFileSync } from 'node:fs';
import { readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gunzipSync, gzip } from 'node:zlib';
import { move } from './files.ts';
import { wordsFor } from './language.ts';
import { currentOrg, paths } from './project.ts';

// The logs of the turns: one file each, which is compressed when it is old (old-logs.ts). Whoever reads one gives the
// name that it was written under and gets what was written, compressed or not.

const small = promisify(gzip);
const whole = promisify(gunzip);

export const logName = (kind: 'run' | 'worker', id: number, agent: string | null): string => (kind === 'run' ? `${id}-${agent}.jsonl` : `w-${id}.jsonl`);
export const logFile = (projectId: string, kind: 'run' | 'worker', id: number, agent: string | null): string => join(paths(projectId).runs, logName(kind, id, agent));
export const packed = (file: string): string => `${file}.gz`;

const missing = (e: any): null => {
  if (e?.code === 'ENOENT') return null;
  throw e;
};

// Null: there is no such log, or no longer.
export async function readLog(file: string): Promise<string | null> {
  const plain = await readFile(file, 'utf8').catch(missing);
  if (plain !== null) return plain;
  const data = await readFile(packed(file)).catch(missing);
  return data && (await whole(data)).toString('utf8');
}

export function readLogNow(file: string): string | null {
  const read = (f: string) => {
    try {
      return readFileSync(f);
    } catch (e) {
      return missing(e);
    }
  };
  const plain = read(file);
  if (plain) return plain.toString('utf8');
  const data = read(packed(file));
  return data && gunzipSync(data).toString('utf8');
}

// How much it takes on the disk as it is.
export const logSize = async (file: string): Promise<number | null> => ((await stat(file).catch(missing)) ?? (await stat(packed(file)).catch(missing)))?.size ?? null;

// The original goes only when the compressed one has been read back and is the same, byte for byte.
export async function packLog(file: string): Promise<{ before: number; after: number }> {
  const { atime, mtime } = await stat(file);
  const data = await readFile(file);
  const part = `${packed(file)}.part`;
  try {
    await writeFile(part, await small(data), { flush: true });
    const back = await readFile(part);
    if (!(await whole(back)).equals(data)) throw new Error('the compressed log is not the same');
    if ((await stat(file)).size !== data.length) throw new Error('somebody is still writing the log');
    await utimes(part, atime, mtime);
    await move(part, packed(file));
    await rm(file);
    return { before: data.length, after: back.length };
  } finally {
    await rm(part, { force: true });
  }
}

export async function dropLog(file: string): Promise<void> {
  await rm(file, { force: true });
  await rm(packed(file), { force: true });
}

// Said in the place of what a turn did, once its log has been deleted.
export const logGone = (projectId: string): string =>
  wordsFor(currentOrg(projectId).language)(
    'The log of this turn is no longer there: logs are deleted half a year after the work was finished. Its commits and test results are kept.',
    '这一轮的日志已经不在了：任务做完半年后，日志会到期删除。提交和测试结果还留着。',
  );
