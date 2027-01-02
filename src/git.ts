import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, matchesGlob } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  return stdout.trim();
}

// Somebody else may be fetching at the same moment, an agent in its worktree for one. Then one of the two goes again.
export async function fetchOrigin(repoDir: string): Promise<void> {
  const go = () => git(repoDir, 'fetch', 'origin', '--prune');
  await go().catch((e) => (/cannot lock ref/.test(e.stderr) ? go() : Promise.reject(e)));
}

// A file as it is in one commit, untrimmed so line numbers hold; null if the commit has no such file.
export async function fileAt(repoDir: string, sha: string, path: string): Promise<string | null> {
  const isFile = (await git(repoDir, 'ls-tree', sha, '--', path)).includes(' blob ');
  if (!isFile) return null;
  return (await exec('git', ['cat-file', 'blob', `${sha}:${path}`], { cwd: repoDir, maxBuffer: 32 * 1024 * 1024, windowsHide: true })).stdout;
}

// The same for what is no text, a picture for one.
export async function bytesAt(repoDir: string, sha: string, path: string): Promise<Buffer | null> {
  return exec('git', ['cat-file', 'blob', `${sha}:${path}`], { cwd: repoDir, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: 'buffer' }).then((r) => r.stdout, () => null);
}

// Windows takes no path of more than 260 characters from a program that does not ask for it; a worktree is deep enough
// down for some. The clone keeps the setting, and its worktrees go by it.
export const CLONE_FLAGS = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];

// The coordinator works in its own clone so it never touches the user's checkout
// (and the clone has no .env, since that file is not in the repo).
export async function ensureClone(repoUrl: string, repoDir: string): Promise<void> {
  if (!existsSync(repoDir)) {
    mkdirSync(dirname(repoDir), { recursive: true });
    await exec('git', ['clone', ...CLONE_FLAGS, repoUrl, repoDir], { windowsHide: true });
  } else {
    await fetchOrigin(repoDir);
  }
  await ensureName(repoDir);
}

// Where Git does not know its user, every commit, merge and rebase fails. The clone, and with it the agents'
// worktrees, then gets a name of its own; the user's Git settings stay as they are.
export async function ensureName(repoDir: string): Promise<void> {
  const known = await git(repoDir, 'var', 'GIT_COMMITTER_IDENT').catch(() => '');
  if (known) return;
  await git(repoDir, 'config', 'user.name', 'Castores');
  await git(repoDir, 'config', 'user.email', 'coordinator@localhost');
}

// A project that lives in a folder on this computer: Git takes a push to the branch that is open there only
// if told to, and then moves the files along. With anything uncommitted in the folder it still refuses, so
// nothing of the user's is written over. Said for this one push; the folder's own Git settings stay as they are.
const INTO_FOLDER = '--receive-pack=git -c receive.denyCurrentBranch=updateInstead receive-pack';
async function pushOptions(repoDir: string): Promise<string[]> {
  const to = await git(repoDir, 'remote', 'get-url', '--push', 'origin');
  return existsSync(to) ? [INTO_FOLDER] : [];
}

// A name that Git takes for a branch, and that is not one of the agents' own.
export const isBranch = (name: string): boolean =>
  /^(?![-/.@])[^\s~^:?*[\\\x00-\x1f\x7f]{1,200}$/.test(name) && !/\.\.|\/\/|@\{|\/\.|[/.]$|\.lock(\/|$)/.test(name) && !/^(coord|left)\//.test(name);

// The branch that the team starts from and releases to, as the clone last saw it; which one that is, the user says
// (switch-branch.ts).
export const liveRef = (org: { branch: string }): string => `origin/${org.branch}`;

export function leadBranch(leadName: string): string {
  return `coord/${leadName}`;
}

export type BranchSummary = {
  branch: string;
  sha: string;
  commits: string[];
  files: string[];
  fastForward: boolean; // what is live is an ancestor of the branch, so the live branch can move to it as-is
  dirty: string[]; // uncommitted changes in the worktree
};

export async function summarizeBranch(repoDir: string, worktreeDir: string, branch: string, live: string): Promise<BranchSummary> {
  await fetchOrigin(repoDir);
  const sha = await git(repoDir, 'rev-parse', branch);
  const commits = (await git(repoDir, 'log', '--format=%h %s', `${live}..${branch}`)).split('\n').filter(Boolean);
  const files = (await git(repoDir, '-c', 'core.quotepath=false', 'diff', '--name-only', `${live}...${branch}`)).split('\n').filter(Boolean);
  let fastForward = true;
  try {
    await git(repoDir, 'merge-base', '--is-ancestor', live, branch);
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

// For the environment of a process: git there cannot push to the repository that `repoDir` was cloned from, and names the
// reason. It can do all else, pushing to other places included.
export async function noPushTo(repoDir: string): Promise<Record<string, string>> {
  const url = await git(repoDir, 'config', '--get', 'remote.origin.url').catch(() => '');
  const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  return url ? { GIT_CONFIG_PARAMETERS: quoted(`url.needs-the-approval-of-the-user://.pushinsteadof=${url}`) } : {};
}

// Moves the branch `to` to exactly the commit the CEO approved. A plain (non-force) push
// only succeeds as a fast-forward, so nothing on it can be overwritten.
export async function deployCommit(repoDir: string, sha: string, to: string): Promise<string> {
  await fetchOrigin(repoDir);
  await git(repoDir, 'merge-base', '--is-ancestor', `origin/${to}`, sha).catch(() => {
    throw new Error(`${to} 在审批之后有了新提交，不能快进；需要主任先 rebase 再重新申请部署`);
  });
  const { stdout, stderr } = await exec('git', ['push', ...(await pushOptions(repoDir)), 'origin', `${sha}:refs/heads/${to}`], {
    cwd: repoDir,
    windowsHide: true,
  }).catch((e) => {
    if (/working directory has (un)?staged changes|could not update working tree/i.test(e.stderr ?? '')) throw new Error('项目的文件夹里有还没提交的改动，git 没有覆盖它们。先提交或移走，再重新申请上线');
    throw e;
  });
  return (stdout + stderr).trim();
}
