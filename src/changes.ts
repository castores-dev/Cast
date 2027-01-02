import { existsSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import type { Db } from './db/pool.ts';
import { bytesAt, git, leadBranch } from './git.ts';
import { ownRange } from './org-code.ts';
import { currentOrg, paths } from './project.ts';
import { listAgents, type Decision } from './store.ts';

// What has been changed in a project, for the CEO to look at: what the agents have committed and is not live yet, and
// what has gone live. All of it is read from the project's clone as it is on this computer; nothing is fetched.

export type Range = { base: string; sha: string };
export type FileKind = 'text' | 'picture' | 'binary' | 'secret'; // secret: a file that the project keeps from the agents
export type ChangedFile = { path: string; was: string | null; status: 'added' | 'changed' | 'deleted' | 'renamed'; plus: number; minus: number; kind: FileKind };
export type Change = {
  key: string; // 'a4': the branch of agent 4; 'w12': that of one-off agent 12; 'd57': what release card 57 is about
  at: string;
  agent: number | null;
  worker: { id: number; title: string; short: string | null; runtime: string } | null;
  decision: number | null; // the release card, for what is not live yet: the one that waits for the CEO
  title: string; // the latest commit, or what the release card says first
  files: number; plus: number; minus: number;
  uncommitted: number; // files in the worktree that are in none of this yet
  undone?: boolean; // a release that the CEO has taken back
};
export type Commit = { sha: string; at: string; subject: string };
export const PICTURES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export const pictureMime = (path: string): string | undefined => PICTURES[/\.(\w+)$/.exec(path)?.[1].toLowerCase() ?? ''];

const PAGE = 20;
const MAX_COMMITS = 100;
const MAX_LINES = 2000; // of one diff
const MAX_LINE = 1000;
const WAITS_DAYS = 1; // a one-off agent's branch that nobody has merged by then is left over

const ok = (sha: unknown): sha is string => typeof sha === 'string' && /^[0-9a-f]{7,40}$/.test(sha);
const commitOf = (repo: string, rev: string): Promise<string | null> => git(repo, 'rev-parse', '--verify', '--quiet', `${rev}^{commit}`).catch(() => null);

// The programs a repository may name for showing its files are never started.
const DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '-M'];

// Between two commits nothing ever changes: what was worked out once is kept.
const kept = new Map<string, Promise<any>>();
const MAX_KEPT = 400;
function once<T>(key: string, work: () => Promise<T>): Promise<T> {
  const known = kept.get(key);
  if (known) return known;
  const now = work();
  kept.set(key, now);
  now.catch(() => kept.delete(key));
  for (const k of kept.keys()) if (kept.size > MAX_KEPT) kept.delete(k);
  return now;
}

const STATUS: Record<string, ChangedFile['status']> = { A: 'added', D: 'deleted', R: 'renamed', C: 'added' };
export function readFiles(out: string): Omit<ChangedFile, 'kind'>[] {
  const parts = out.split('\0');
  const status = new Map<string, string>();
  const files: (Omit<ChangedFile, 'kind'> & { binary: boolean })[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith(':')) {
      const letter = parts[i].split(' ').at(-1)![0];
      const first = parts[++i];
      status.set('RC'.includes(letter) ? parts[++i] : first, letter);
      continue;
    }
    const [, plus, minus, one] = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(parts[i]) ?? [];
    if (plus === undefined) continue;
    const was = one ? null : parts[++i]; // moved: the old name and the new one follow by themselves
    const path = one || parts[++i];
    files.push({ path, was, status: STATUS[status.get(path) ?? ''] ?? 'changed', plus: Number(plus) || 0, minus: Number(minus) || 0, binary: plus === '-' });
  }
  return files;
}
const filesOf = (repo: string, { base, sha }: Range) =>
  once(`files ${repo} ${base} ${sha}`, async () => readFiles(await git(repo, 'diff', '--raw', '--numstat', '-z', ...DIFF, base, sha)));

async function sumOf(repo: string, r: Range) {
  const [files, last] = await Promise.all([filesOf(repo, r), once(`last ${repo} ${r.sha}`, () => git(repo, 'log', '-1', '--format=%cI%x1f%s', r.sha))]);
  const [at, subject = ''] = last.split('\x1f');
  return { at, subject, files: files.length, plus: files.reduce((n, f) => n + f.plus, 0), minus: files.reduce((n, f) => n + f.minus, 0) };
}

// ---- where each of them starts and ends ----

// Where main was when the release was asked for. Cards from before that was written down list their commits: main was
// the one that these stand on.
export async function releaseRange(repo: string, d: Pick<Decision, 'action' | 'context'>): Promise<Range | null> {
  const { sha, base } = (d.action ?? {}) as { sha?: unknown; base?: unknown };
  if (!ok(sha) || !(await commitOf(repo, sha))) return null;
  if (ok(base)) return (await commitOf(repo, base)) ? { base, sha } : null;
  return once(`release ${repo} ${sha}`, async () => {
    const listed = [...d.context.matchAll(/^- ([0-9a-f]{7,40}) /gm)].map((m) => m[1]);
    if (!listed.length) return null;
    const known = (await Promise.all(listed.map((c) => commitOf(repo, c)))).filter((c) => c !== null);
    if (known.length < listed.length) return null;
    const parents = (await git(repo, 'rev-list', '--no-walk', '--parents', ...known)).split('\n').flatMap((l) => l.split(' ').slice(1));
    const below = [...new Set(parents)].filter((c) => !known.includes(c));
    if (!below.length) return null;
    const [top, ...more] = (await git(repo, 'merge-base', '--independent', ...below)).split('\n');
    return more.length ? null : { base: top, sha };
  });
}

export async function workerRange(repo: string, w: { branch: string; from: string | null }): Promise<Range | null> {
  const sha = await commitOf(repo, `refs/heads/${w.branch}`);
  if (!sha) return null;
  // Git remembers where a branch began. The branch it came from may have been put onto a newer main since then: what the
  // two have in common would be far back, and the work of others would count as this one's.
  const first = (await git(repo, 'reflog', 'show', '--format=%H', `refs/heads/${w.branch}`).catch(() => '')).split('\n').at(-1)!;
  const began = ok(first) && (await git(repo, 'merge-base', '--is-ancestor', first, sha).then(() => true, () => false));
  const base = began ? first : w.from && (await git(repo, 'merge-base', w.from, sha).catch(() => null));
  return base ? { base, sha } : null;
}
const aboutWorker = (w: any): Change['worker'] => ({ id: w.id, title: w.title, short: w.short, runtime: w.runtime });
const WORKERS = `SELECT id, lead_id, title, short, runtime, branch, worktree, status, spec->>'base_branch' AS "from" FROM workers`;

// What a change is about: whose it is and, of a release, what its card says first; `open`: the card still waits.
// `undo`: of a release, whether it can be taken back or has been.
type About = Pick<Change, 'agent' | 'worker' | 'title'> & { open: number | null; undo?: 'can' | 'done' };
const nobody: About = { agent: null, worker: null, title: '', open: null };
const HAPPENED = (type: string) => `id IN (SELECT (payload->>'decision')::bigint FROM events WHERE project_id = $2 AND type = '${type}')`;
const firstOf = (context: string): string => context.split('\n\n')[0].slice(0, 400);

async function rangeOf(db: Db, projectId: string, key: string): Promise<(Range & { about: About }) | null> {
  const [, kind, id] = /^([awd])(\d{1,15})$/.exec(key) ?? [];
  const { repo } = paths(projectId);
  if (!kind || !existsSync(repo)) return null;
  if (kind === 'a') {
    const agent = (await listAgents(db, projectId)).find((a) => a.id === Number(id));
    const range = agent && (await ownRange(projectId, currentOrg(projectId), agent.name));
    return range ? { ...range, about: { ...nobody, agent: agent!.id } } : null;
  }
  if (kind === 'w') {
    const w = (await db.query(`${WORKERS} WHERE id = $1 AND project_id = $2 AND branch IS NOT NULL`, [id, projectId])).rows[0];
    const range = w && (await workerRange(repo, w));
    return range ? { ...range, about: { ...nobody, agent: w.lead_id, worker: aboutWorker(w) } } : null;
  }
  const d = (await db.query(`SELECT id, raised_by, status, action, context, ${HAPPENED('deploy')} AS live, ${HAPPENED('deploy.undone')} AS undone FROM decisions WHERE id = $1 AND project_id = $2 AND kind = 'deploy'`, [id, projectId])).rows[0];
  const range = d && (await releaseRange(repo, d));
  return range ? { ...range, about: { ...nobody, agent: d.raised_by, title: firstOf(d.context), open: d.status === 'open' ? d.id : null, ...(d.live && { undo: d.undone ? 'done' : 'can' }) } } : null;
}

// ---- the lists ----

// How many files somebody has changed and not committed. Without the lock that a status usually takes: an agent may be
// using git in there at this moment.
const uncommittedIn = async (dir: string | null): Promise<number> =>
  !dir || !existsSync(dir) ? 0 : (await git(dir, '--no-optional-locks', 'status', '--porcelain').catch(() => '')).split('\n').filter(Boolean).length;

export async function notLive(db: Db, projectId: string): Promise<Change[]> {
  const p = paths(projectId);
  if (!existsSync(p.repo)) return [];
  const org = currentOrg(projectId);
  const [agents, workers, cards] = await Promise.all([
    listAgents(db, projectId),
    db.query(
      `${WORKERS} WHERE project_id = $1 AND branch IS NOT NULL AND result->>'merged' IS NULL
         AND (status = 'running' OR (status = 'done' AND finished_at > now() - make_interval(days => $2))) ORDER BY id DESC`,
      [projectId, WAITS_DAYS],
    ),
    db.query(`SELECT id, action FROM decisions WHERE project_id = $1 AND kind = 'deploy' AND status = 'open'`, [projectId]),
  ]);
  const one = async (range: Range | null, dir: string | null, x: Pick<Change, 'key' | 'agent' | 'worker' | 'decision'>): Promise<Change | null> => {
    if (!range) return null;
    const uncommitted = await uncommittedIn(dir);
    if (range.base === range.sha && !uncommitted) return null;
    const { subject, ...sum } = await sumOf(p.repo, range);
    return { ...x, ...sum, title: range.base === range.sha ? '' : subject, uncommitted };
  };
  const list = await Promise.all([
    ...agents.filter((a) => a.role !== 'archivist').map(async (a) => one(await ownRange(projectId, org, a.name), p.worktree(a.name), {
      key: `a${a.id}`, agent: a.id, worker: null, decision: cards.rows.find((c) => c.action?.branch === leadBranch(a.name))?.id ?? null,
    })),
    ...workers.rows.map(async (w) => one(await workerRange(p.repo, w), w.worktree, {
      key: `w${w.id}`, agent: w.lead_id, worker: aboutWorker(w), decision: null,
    })),
  ]);
  return list.filter((x) => x !== null).sort((a, b) => Number(b.decision !== null) - Number(a.decision !== null) || Date.parse(b.at) - Date.parse(a.at));
}

// The releases that went through, the latest first. `before`: the card of the last one that is known.
export async function live(db: Db, projectId: string, before?: number): Promise<{ list: Change[]; more: boolean }> {
  const { repo } = paths(projectId);
  if (!existsSync(repo)) return { list: [], more: false };
  const { rows } = await db.query(
    `SELECT id, raised_by, action, context, answered_at AS at,
       id IN (SELECT (payload->>'decision')::bigint FROM events WHERE project_id = $1 AND type = 'deploy.undone') AS undone FROM decisions
     WHERE project_id = $1 AND kind = 'deploy' AND status = 'answered'
       AND id IN (SELECT (payload->>'decision')::bigint FROM events WHERE project_id = $1 AND type = 'deploy')
       AND ($2::bigint IS NULL OR (answered_at, id) < (SELECT answered_at, id FROM decisions WHERE id = $2))
     ORDER BY answered_at DESC, id DESC LIMIT $3`,
    [projectId, before ?? null, PAGE + 1],
  );
  const list = await Promise.all(rows.slice(0, PAGE).map(async (d): Promise<Change> => {
    const range = await releaseRange(repo, d);
    const { files, plus, minus } = range ? await sumOf(repo, range) : { files: 0, plus: 0, minus: 0 };
    return { key: `d${d.id}`, at: d.at, agent: d.raised_by, worker: null, decision: d.id, title: firstOf(d.context), files, plus, minus, uncommitted: 0, undone: d.undone };
  }));
  return { list, more: rows.length > PAGE };
}

// ---- one of them ----

const isSecret = (f: { path: string; was: string | null }, denied: string[]): boolean => denied.some((glob) => matchesGlob(f.path, glob) || (f.was !== null && matchesGlob(f.was, glob)));
async function shown(projectId: string, range: Range): Promise<ChangedFile[]> {
  const denied = currentOrg(projectId).denied_paths;
  return ((await filesOf(paths(projectId).repo, range)) as (ChangedFile & { binary: boolean })[]).map(({ binary, ...f }) => ({
    ...f, kind: isSecret(f, denied) ? 'secret' : pictureMime(f.path) ? 'picture' : binary ? 'binary' : 'text',
  }));
}

export async function changeAt(db: Db, projectId: string, key: string): Promise<(About & { key: string; sha: string; commits: Commit[]; moreCommits: boolean; files: ChangedFile[] }) | null> {
  const range = await rangeOf(db, projectId, key);
  if (!range) return null;
  const { repo } = paths(projectId);
  const [files, log] = await Promise.all([
    shown(projectId, range),
    once(`log ${repo} ${range.base} ${range.sha}`, () => git(repo, 'log', `-${MAX_COMMITS + 1}`, '--format=%h%x1f%cI%x1f%s', `${range.base}..${range.sha}`)),
  ]);
  const commits = log.split('\n').filter(Boolean).map((l) => {
    const [sha, at, subject] = l.split('\x1f');
    return { sha, at, subject };
  });
  return { ...range.about, key, sha: range.sha, commits: commits.slice(0, MAX_COMMITS), moreCommits: commits.length > MAX_COMMITS, files };
}

// Only a file that is part of the change can be asked for. `sha`: as the page has it, so that both show the same even if
// the agent has committed again since.
async function fileOf(db: Db, projectId: string, key: string, sha: string, path: string): Promise<{ range: Range; file: ChangedFile } | null> {
  const now = await rangeOf(db, projectId, key);
  const repo = paths(projectId).repo;
  if (!now || !ok(sha)) return null;
  // on the same branch, from where it starts now
  const same = now.sha === sha || (await git(repo, 'merge-base', '--is-ancestor', sha, now.sha).then(() => true, () => false));
  const range = { base: now.base, sha: same ? sha : now.sha };
  const file = (await shown(projectId, range)).find((f) => f.path === path);
  return file ? { range, file } : null;
}

// What has changed in one file, from its first `@@` on; `cut`: how many lines were left out at the end.
export async function diffOf(db: Db, projectId: string, key: string, sha: string, path: string): Promise<{ text: string; cut: number } | null> {
  const at = await fileOf(db, projectId, key, sha, path);
  if (!at || at.file.kind !== 'text') return null;
  const { range, file } = at;
  const out = await git(paths(projectId).repo, '--literal-pathspecs', 'diff', ...DIFF, range.base, range.sha, '--', ...(file.was ? [file.was] : []), file.path);
  const lines = out.split('\n');
  const from = lines.findIndex((l) => l.startsWith('@@'));
  if (from < 0) return { text: '', cut: 0 }; // moved, or nothing but its rights changed
  const part = lines.slice(from, from + MAX_LINES).map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}…` : l));
  return { text: part.join('\n'), cut: Math.max(0, lines.length - from - MAX_LINES) };
}

export async function pictureOf(db: Db, projectId: string, key: string, sha: string, path: string, before: boolean): Promise<{ mime: string; data: Buffer } | null> {
  const at = await fileOf(db, projectId, key, sha, path);
  if (!at || at.file.kind !== 'picture') return null;
  const name = before ? (at.file.was ?? at.file.path) : at.file.path;
  const mime = pictureMime(name);
  const data = mime && (await bytesAt(paths(projectId).repo, before ? at.range.base : at.range.sha, name));
  return mime && data ? { mime, data } : null;
}
