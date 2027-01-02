import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { git, leadBranch, liveRef } from './git.ts';
import { DIRECTOR, managerOf } from './org-tree.ts';
import { currentOrg, paths, type Org } from './project.ts';
import { removeWorktree } from './workers.ts';

// The way of code through the levels. A lead under the director works on top of
// what is live (liveRef) and goes live from its own branch. Everybody further down works on top of the superior's
// branch, and the superior takes the commits over after the review.
//
// Superiors rebase their branch, so the common ancestor says nothing about which commits are whose.
// Each lead further down therefore has a mark, a ref in the project's clone: up to there the branch is
// the superior's (or was taken over), what comes after it is the lead's own. The ref also keeps git
// from throwing the commit away.
export const mark = (lead: string) => `refs/coord/base/${lead}`;
// Where a sync stopped at a conflict was heading, until the lead has solved it by hand.
export const heading = (lead: string) => `refs/coord/onto/${lead}`;

// The branch a lead's work is based on.
export function trunkOf(org: Org, lead: string): string {
  const superior = managerOf(org, lead) ?? DIRECTOR;
  return superior === DIRECTOR ? liveRef(org) : leadBranch(superior);
}
// Whether it stands right on what is live, and goes live itself.
export const isDirect = (org: Org, lead: string): boolean => trunkOf(org, lead) === liveRef(org);

const lines = (s: string) => s.split('\n').filter(Boolean);
export const shaOf = (dir: string, rev: string) => git(dir, 'rev-parse', '--verify', '--quiet', `${rev}^{commit}`).catch(() => null);
const contains = (dir: string, branch: string, sha: string) => git(dir, 'merge-base', '--is-ancestor', sha, branch).then(() => true, () => false);
const conflicts = async (dir: string) => lines(await git(dir, '-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=U'));

// Two of these at once on the same clone could each move what the other has just read.
const queues = new Map<string, Promise<unknown>>();
export function oneAtATime<T>(repo: string, job: () => Promise<T>): Promise<T> {
  const next = (queues.get(repo) ?? Promise.resolve()).then(job, job);
  queues.set(repo, next.catch(() => undefined));
  return next;
}

// Without a mark (the lead worked directly under the director before): its own work starts at what is live.
async function markOf(repo: string, org: Org, lead: string): Promise<string> {
  return (await shaOf(repo, mark(lead))) ?? (await git(repo, 'merge-base', liveRef(org), leadBranch(lead)));
}

export async function openBranch(projectId: string, org: Org, lead: string): Promise<void> {
  const p = paths(projectId);
  const [branch, trunk] = [leadBranch(lead), trunkOf(org, lead)];
  if (existsSync(p.worktree(lead))) return;
  if (await shaOf(p.repo, `refs/heads/${branch}`)) {
    await git(p.repo, 'worktree', 'add', p.worktree(lead), branch);
    return;
  }
  await git(p.repo, 'worktree', 'add', '-b', branch, p.worktree(lead), trunk);
  if (!isDirect(org, lead)) await git(p.repo, 'update-ref', mark(lead), branch);
}

// What a branch has that the one it is based on does not: from which commit to which. Null without a branch.
export async function ownRange(projectId: string, org: Org, lead: string): Promise<{ base: string; sha: string } | null> {
  const { repo } = paths(projectId);
  const sha = await shaOf(repo, `refs/heads/${leadBranch(lead)}`);
  if (!sha) return null;
  const base = isDirect(org, lead) ? await git(repo, 'merge-base', liveRef(org), sha).catch(() => null) : await markOf(repo, org, lead);
  return base ? { base, sha } : null;
}

export type OwnWork = {
  sha: string;
  base: string;
  commits: string[]; // the lead's own, not yet taken over
  files: string[];
  dirty: string[]; // uncommitted in its worktree
  adrift: boolean; // the lead moved its branch off the mark by hand: it has to sync first
};

export async function ownWork(projectId: string, lead: string): Promise<OwnWork> {
  const p = paths(projectId);
  const [sha, base] = [(await shaOf(p.repo, leadBranch(lead)))!, await markOf(p.repo, currentOrg(projectId), lead)];
  return {
    sha,
    base,
    commits: lines(await git(p.repo, 'log', '--format=%h %s', `${base}..${sha}`)),
    files: lines(await git(p.repo, '-c', 'core.quotepath=false', 'diff', '--name-only', base, sha)),
    dirty: lines(await git(p.worktree(lead), '-c', 'core.quotepath=false', 'status', '--porcelain')).map((l) => l.slice(3)),
    adrift: !(await contains(p.repo, sha, base)),
  };
}

export type Synced = { own: number; moved: boolean } | { conflict: string[]; onto: string; base: string };

// Puts the lead's own commits on top of the superior's branch as it is now. The worktree must be clean.
export function syncBranch(projectId: string, org: Org, lead: string): Promise<Synced> {
  const p = paths(projectId);
  const dir = p.worktree(lead);
  return oneAtATime(p.repo, async () => {
    const stopped = await shaOf(p.repo, heading(lead));
    if (stopped) {
      if (await contains(dir, 'HEAD', stopped)) await git(p.repo, 'update-ref', mark(lead), stopped);
      await git(p.repo, 'update-ref', '-d', heading(lead));
    }
    const onto = (await shaOf(p.repo, trunkOf(org, lead)))!;
    const base = await markOf(p.repo, org, lead);
    // the second: a new superior further up, whose branch does not have the former superior's commits below this lead's
    const moved = !(await contains(dir, 'HEAD', onto)) || !(await contains(dir, onto, base));
    if (moved) {
      try {
        await git(dir, 'rebase', '--onto', onto, base);
      } catch (e) {
        const conflict = await conflicts(dir);
        await git(dir, 'rebase', '--abort').catch(() => undefined);
        if (!conflict.length) throw e;
        await git(p.repo, 'update-ref', heading(lead), onto);
        return { conflict, onto, base };
      }
    }
    await git(p.repo, 'update-ref', mark(lead), onto);
    return { own: Number(await git(dir, 'rev-list', '--count', `${onto}..HEAD`)), moved };
  });
}

// A lead that reported to another lead and now answers to the director still stands on the former
// superior's code, which must not go live with it: its own commits move onto what is live. Done before a turn
// starts, when nobody works on the branch. Returns what the lead has to know about it, null = nothing.
export async function settleBranch(projectId: string, org: Org, lead: string): Promise<string | null> {
  const p = paths(projectId);
  if (!isDirect(org, lead) || !(await shaOf(p.repo, mark(lead)))) return null;
  const why = '你现在直接归总监管，分支却还接在原来上级的代码后面，那些代码不能跟着你上线。';
  if (await git(p.worktree(lead), 'status', '--porcelain'))
    return `${why}先提交你的改动，然后结束本轮：下一轮开始前，协调器会把你自己的提交接到 ${org.branch} 上。`;
  const r = await syncBranch(projectId, org, lead);
  if ('conflict' in r)
    return (
      `${why}接到 ${org.branch} 上时有冲突，分支没有动：${r.conflict.join('、')}。先做这件事：\n` +
      `1. git rebase --onto ${r.onto.slice(0, 12)} ${r.base.slice(0, 12)}\n2. 改好冲突的文件，git add，再 git rebase --continue\n3. 跑测试`
    );
  await git(p.repo, 'update-ref', '-d', mark(lead));
  return r.moved ? `你现在直接归总监管：分支已经接到 ${org.branch} 上，只带着你自己的 ${r.own} 个提交，原来上级还没上线的代码不在里面了。先跑一遍测试再继续。` : null;
}

// The former superior's commits that this lead's branch still stands on and that are not live.
export async function borrowed(projectId: string, org: Org, lead: string): Promise<string[]> {
  const p = paths(projectId);
  const base = isDirect(org, lead) ? await shaOf(p.repo, mark(lead)) : null;
  if (!base || !(await contains(p.repo, leadBranch(lead), base))) return [];
  return lines(await git(p.repo, 'log', '--format=%h %s', `${liveRef(org)}..${base}`));
}

// Commits whatever is not committed yet, but for the files that are kept from the agents. Says whether there was anything.
export async function commitRest(org: Org, dir: string, message: string): Promise<boolean> {
  const secret = org.denied_paths.map((g) => `:(exclude,glob)${g}`);
  await git(dir, 'add', '-A', '--', '.', ...secret);
  const any = await git(dir, 'diff', '--cached', '--quiet').then(() => false, () => true);
  if (any) await git(dir, '-c', 'user.name=Castores', '-c', 'user.email=coordinator@localhost', '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-q', '-m', message);
  return any;
}

// Somebody leaves the team: what is not committed becomes a last commit, and the branch is kept under
// another name, so that nothing is lost and whoever has this name next starts afresh. Returns where it is.
export async function shelveBranch(projectId: string, org: Org, lead: string): Promise<{ branch: string; commits: string[]; unfinished: boolean } | null> {
  const p = paths(projectId);
  const dir = p.worktree(lead);
  if (!existsSync(dir) || !(await shaOf(p.repo, leadBranch(lead)))) return null;
  return oneAtATime(p.repo, async () => {
    const base = await markOf(p.repo, org, lead);
    const unfinished = await commitRest(org, dir, `wip: left unfinished by ${lead}`);
    const at = new Date().toISOString().slice(0, 10);
    let branch = `left/${lead}-${at}`;
    for (let n = 2; await shaOf(p.repo, `refs/heads/${branch}`); n++) branch = `left/${lead}-${at}-${n}`;
    await git(p.repo, 'branch', branch, await git(dir, 'rev-parse', 'HEAD')); // in the middle of a rebase that is not the lead's branch
    await git(dir, 'rebase', '--quit').catch(() => undefined);
    await git(dir, 'checkout', '-q', '--detach');
    // without --force: a file that must not be committed keeps the directory, moved out of the way
    await git(p.repo, 'worktree', 'remove', dir).catch(() => git(p.repo, 'worktree', 'move', dir, `${dir}-${branch.replaceAll('/', '-')}`));
    await git(p.repo, 'branch', '-D', leadBranch(lead));
    for (const ref of [mark(lead), heading(lead)]) await git(p.repo, 'update-ref', '-d', ref).catch(() => undefined);
    // and what was put aside on other branches of the project (switch-branch.ts)
    for (const line of lines(await git(p.repo, 'for-each-ref', '--format=%(refname) %(objectname)', `refs/coord/aside/*/${lead}/*`))) {
      const [ref, sha] = line.split(' ');
      if (ref.endsWith('/head')) await git(p.repo, 'branch', '-f', `${branch}-on-${ref.split('/')[3]}`, sha);
      await git(p.repo, 'update-ref', '-d', ref);
    }
    return { branch, commits: lines(await git(p.repo, 'log', '--format=%h %s', `${base}..${branch}`)), unfinished };
  });
}

// Copies the lead's own commits, up to exactly the one its superior has reviewed, onto the superior's
// branch. That is done in a worktree of its own: the superior's branch moves once everything fits, or
// not at all. The superior's worktree must be clean.
export function takeOver(projectId: string, superior: string, lead: string, sha: string): Promise<{ taken: string[] } | { conflict: string[] }> {
  const p = paths(projectId);
  const tmp = join(p.base, 'worktrees', `_take-${lead}`); // no lead can have such a name
  return oneAtATime(p.repo, async () => {
    const onto = (await shaOf(p.repo, leadBranch(superior)))!;
    await removeWorktree(p.repo, tmp);
    await git(p.repo, 'worktree', 'add', '--detach', tmp, sha);
    try {
      try {
        await git(tmp, 'rebase', '--onto', onto, await markOf(p.repo, currentOrg(projectId), lead));
      } catch (e) {
        const conflict = await conflicts(tmp);
        if (!conflict.length) throw e;
        return { conflict };
      }
      const result = await git(tmp, 'rev-parse', 'HEAD');
      await git(p.worktree(superior), 'merge', '--ff-only', result);
      await git(p.repo, 'update-ref', mark(lead), sha);
      return { taken: lines(await git(p.repo, 'log', '--format=%h %s', `${onto}..${result}`)) };
    } finally {
      await removeWorktree(p.repo, tmp);
    }
  });
}
