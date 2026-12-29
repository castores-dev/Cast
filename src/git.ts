import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, matchesGlob } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  return stdout.trim();
}

// A file as it is in one commit, untrimmed so line numbers hold; null if the commit has no such file.
export async function fileAt(repoDir: string, sha: string, path: string): Promise<string | null> {
  const isFile = (await git(repoDir, 'ls-tree', sha, '--', path)).includes(' blob ');
  if (!isFile) return null;
  return (await exec('git', ['cat-file', 'blob', `${sha}:${path}`], { cwd: repoDir, maxBuffer: 32 * 1024 * 1024, windowsHide: true })).stdout;
}

// The coordinator works in its own clone so it never touches the user's checkout
// (and the clone has no .env, since that file is not in the repo).
export async function ensureClone(repoUrl: string, repoDir: string): Promise<void> {
  if (!existsSync(repoDir)) {
    mkdirSync(dirname(repoDir), { recursive: true });
    await exec('git', ['clone', repoUrl, repoDir], { windowsHide: true });
  } else {
    await git(repoDir, 'fetch', 'origin', '--prune');
  }
  // Where Git does not know its user, every commit, merge and rebase fails. The clone, and with it the agents'
  // worktrees, then gets a name of its own; the user's Git settings stay as they are.
  const known = await git(repoDir, 'var', 'GIT_COMMITTER_IDENT').catch(() => '');
  if (!known) {
    await git(repoDir, 'config', 'user.name', 'Castores');
    await git(repoDir, 'config', 'user.email', 'coordinator@localhost');
  }
}

export function leadBranch(leadName: string): string {
  return `coord/${leadName}`;
}

export type BranchSummary = {
  branch: string;
  sha: string;
  commits: string[];
  files: string[];
  fastForward: boolean; // origin/main is an ancestor of the branch, so main can move to it as-is
  dirty: string[]; // uncommitted changes in the worktree
};

export async function summarizeBranch(repoDir: string, worktreeDir: string, branch: string): Promise<BranchSummary> {
  await git(repoDir, 'fetch', 'origin', '--prune');
  const sha = await git(repoDir, 'rev-parse', branch);
  const commits = (await git(repoDir, 'log', '--format=%h %s', `origin/main..${branch}`)).split('\n').filter(Boolean);
  const files = (await git(repoDir, '-c', 'core.quotepath=false', 'diff', '--name-only', `origin/main...${branch}`)).split('\n').filter(Boolean);
  let fastForward = true;
  try {
    await git(repoDir, 'merge-base', '--is-ancestor', 'origin/main', branch);
  } catch {
    fastForward = false;
  }
  const dirty = (await git(worktreeDir, 'status', '--porcelain')).split('\n').filter(Boolean);
  return { branch, sha, commits, files, fastForward, dirty };
}

// The files that at least one of the globs names.
export function matching(files: string[], patterns: string[]): string[] {
  return files.filter((f) => patterns.some((p) => matchesGlob(f, p)));
}

export async function pushBranch(worktreeDir: string, branch: string): Promise<string> {
  // coord/* branches belong to the agents, so a rebase followed by a push is allowed.
  const { stdout, stderr } = await exec('git', ['push', '--force-with-lease', 'origin', `${branch}:${branch}`], {
    cwd: worktreeDir,
    windowsHide: true,
  });
  return (stdout + stderr).trim();
}

// Moves origin/main to exactly the commit the CEO approved. A plain (non-force) push
// only succeeds as a fast-forward, so nothing on main can be overwritten.
export async function deployCommit(repoDir: string, sha: string): Promise<string> {
  await git(repoDir, 'fetch', 'origin', '--prune');
  await git(repoDir, 'merge-base', '--is-ancestor', 'origin/main', sha).catch(() => {
    throw new Error('main 在审批之后有了新提交，不能快进；需要主任先 rebase 再重新申请部署');
  });
  const { stdout, stderr } = await exec('git', ['push', 'origin', `${sha}:refs/heads/main`], {
    cwd: repoDir,
    windowsHide: true,
  });
  return (stdout + stderr).trim();
}
