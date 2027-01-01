import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

// Where a run's directory keeps its git history. A worktree keeps it in the clone it belongs to, together with the
// settings and hooks that our own git obeys: a run may commit to its own branch there, and change nothing else.
export type History = { common: string; dir: string; branch: string | null };

const git = (cwd: string, ...args: string[]) => promisify(execFile)('git', args, { cwd, windowsHide: true }).then((r) => r.stdout.trim());

export async function historyOf(cwd: string): Promise<History | null> {
  if (!existsSync(join(cwd, '.git'))) return null; // git would go on to look above it
  try {
    const [common, dir, head] = [await git(cwd, 'rev-parse', '--git-common-dir'), await git(cwd, 'rev-parse', '--absolute-git-dir'), await git(cwd, 'rev-parse', '--symbolic-full-name', 'HEAD')];
    return { common: realpathSync(resolve(cwd, common)), dir: realpathSync(dir), branch: head.startsWith('refs/heads/') ? head : null };
  } catch {
    return null;
  }
}

// The few places git writes to for a commit in a worktree, and those next to them that stay as they are.
export function commitPaths({ common, dir, branch }: History): { write: string[]; keep: string[] } {
  if (!branch || dir === common) return { write: [], keep: [] };
  const [ref, log] = [join(common, branch), join(common, 'logs', branch)];
  for (const p of [ref, log]) mkdirSync(dirname(p), { recursive: true }); // git tidies empty ones away, and a run may not make them
  return { write: [join(common, 'objects'), dir, ref, `${ref}.lock`, log], keep: ['commondir', 'gitdir', 'config.worktree'].map((n) => join(dir, n)) };
}
