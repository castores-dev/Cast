import { existsSync } from 'node:fs';
import { readFiles } from './changes.ts';
import type { Db } from './db/pool.ts';
import { git, leadBranch, liveRef } from './git.ts';
import { chosen } from './history.ts';
import { logFile, readLog } from './log-store.ts';
import { DIRECTOR, isNear, superiorsOf } from './org-tree.ts';
import { currentOrg, paths, type Org } from './project.ts';
import type { Agent, Task } from './store.ts';
import { nameOf } from './subscriptions.ts';
import { testsIn, type Counts } from './test-runs.ts';
import type { WorkerResult } from './workers.ts';

// The file of a task: everything that somebody who takes it up has to know, whoever has worked on it before and with
// which vendor. It has three parts. The goal is what was handed out. Where things stand comes from Git, the logs and
// the tables, never from what an agent says about itself. The judgement is the agent's: what did not work, why it is
// done this way, what comes next.
//
// Only the judgement is written down. The rest is put together whenever somebody asks, so that it is never out of
// date, not even when a subscription ran out in the middle of a turn.

export const MAX_JUDGEMENT = 1000; // characters, all three fields together
const MAX_NOW = 2000; // of what Cast fills in, when it is shown
const MAX_GOAL = 6000;

// ---- what one turn has done ----

export type MadeCommit = { sha: string; at: string | null; subject: string; names: number[] }; // names: the tasks its message names
export type MadeTest = { program: string; what: string[]; at: string | null; ok: boolean; counts: Counts | null };
export type Facts = {
  tasks: number[]; // that this turn has worked on
  commits: MadeCommit[];
  tests: MadeTest[];
};
export type Turn = {
  key: string; // 'run-12' or 'w-34'
  kind: 'run' | 'worker';
  id: number;
  who: string;
  runtime: string | null;
  title: string | null; // of a one-off agent
  status: string;
  at: Date;
  ended: Date | null;
};

// "(task 12)", "tasks 12, 13", "任务 12 和 13". A bare "#12" may as well be a card or an issue somewhere else.
export function namedTasks(message: string): number[] {
  const found = [...message.matchAll(/(?:\btasks?|任务)\s*#?\s*(\d{1,9}(?:\s*(?:,|，|、|and|和|&|\/)\s*(?:tasks?|任务)?\s*#?\d{1,9})*)/gi)];
  return [...new Set(found.flatMap((m) => m[1].match(/\d+/g)!.map(Number)))];
}

const SEP = '\x1f';
const END = '\x1e';
const records = (out: string): string[][] => out.split(END).map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => r.split(SEP));

// The commits made on a branch between two moments, by what Git has written down about the branch itself. What a rebase
// or a merge brought in does not count; an amended commit counts once, as it was in the end.
async function madeOn(repo: string, branch: string, from: Date, to: Date): Promise<MadeCommit[]> {
  const out = await git(repo, 'log', '-g', '-n', '3000', '--date=unix', `--format=%gd${SEP}%gs${SEP}%H${SEP}%aI${SEP}%s${SEP}%b${END}`, `refs/heads/${branch}`, '--').catch(() => '');
  const made: MadeCommit[] = [];
  for (const [entry, what, sha, at, subject, body] of records(out).reverse()) {
    const when = Number(/@\{(\d+)/.exec(entry)?.[1]) * 1000;
    if (!/^(commit|cherry-pick)(?! \(merge\))/.test(what) || when < Math.floor(from.getTime() / 1000) * 1000 || when > to.getTime()) continue; // Git counts in whole seconds
    // amending leaves the time at which a commit was first written
    const before = what.startsWith('commit (amend)') ? made.findLastIndex((c) => c.at === at) : -1;
    if (before >= 0) made.splice(before, 1);
    made.push({ sha, at, subject, names: namedTasks(`${subject}\n${body}`) });
  }
  return made;
}

// The commits as a one-off agent's result lists them ("abc1234 subject"), for a branch that is already gone.
async function listedIn(repo: string, commits: string[]): Promise<MadeCommit[]> {
  const all = await Promise.all(
    commits.slice(0, 100).map(async (line): Promise<MadeCommit | null> => {
      const [, sha, subject] = /^([0-9a-f]{7,40}) (.*)$/s.exec(line) ?? [];
      if (!sha) return null;
      const [found] = records(await git(repo, 'show', '-s', `--format=%H${SEP}%aI${SEP}%s${SEP}%b${END}`, `${sha}^{commit}`).catch(() => ''));
      return found ? { sha: found[0], at: found[1], subject: found[2], names: namedTasks(`${found[2]}\n${found[3]}`) } : { sha, at: null, subject, names: namedTasks(subject) };
    }),
  );
  return all.filter((c) => c !== null).reverse();
}

// The tasks an agent has worked on in one of its turns, by what it did with them there. A task that it only closed (its
// release went through, or it was called off) is none of them, unless there is no other.
async function tasksOf(db: Db, agentId: number, from: Date, to: Date): Promise<number[]> {
  const { rows } = await db.query(
    `SELECT task, bool_and(closing) AS closing FROM (
       SELECT (payload->>'id')::bigint AS task, COALESCE(payload->>'status', '') IN ('done', 'cancelled') AS closing
         FROM events WHERE agent_id = $1 AND type = 'task.updated' AND ts BETWEEN $2 AND $3
       UNION ALL SELECT task_id, false FROM workers WHERE lead_id = $1 AND created_at BETWEEN $2 AND $3
       UNION ALL SELECT task_id, false FROM notebook_entries WHERE agent_id = $1 AND created_at BETWEEN $2 AND $3
       UNION ALL SELECT task_id, false FROM task_judgements WHERE agent_id = $1 AND created_at BETWEEN $2 AND $3
       UNION ALL SELECT task_id, false FROM decisions WHERE raised_by = $1 AND kind <> 'deploy' AND created_at BETWEEN $2 AND $3
     ) t JOIN tasks ON tasks.id = t.task
     WHERE tasks.owner_agent_id = $1 OR tasks.owner_agent_id IS NULL GROUP BY task ORDER BY task`,
    [agentId, from, to],
  );
  const open = rows.filter((r) => !r.closing);
  return (open.length ? open : rows).map((r) => Number(r.task));
}

const testsOf = async (file: string): Promise<MadeTest[]> =>
  testsIn((await readLog(file).catch(() => null)) ?? '').map(({ program, what, at, ok, counts }) => ({ program, what, at, ok, counts }));

type Row = Turn & { projectId: string; agentId: number | null; agent: string | null; taskId: number | null; branch: string | null; review: boolean; result: WorkerResult | null };
const TURNS = `
  SELECT 'run' AS kind, r.id, a.project_id AS "projectId", r.agent_id AS "agentId", a.name AS agent, NULL::bigint AS "taskId", NULL AS branch, NULL::jsonb AS result, false AS review,
         r.runtime, NULL AS title, r.status, r.started_at AS at, r.finished_at AS ended
    FROM runs r JOIN agents a ON a.id = r.agent_id
  UNION ALL
  SELECT 'worker', w.id, w.project_id, w.lead_id, a.name, w.task_id, w.branch, w.result, w.purpose = 'review', w.runtime, w.title, w.status, COALESCE(w.started_at, w.created_at), w.finished_at
    FROM workers w LEFT JOIN agents a ON a.id = w.lead_id`;
const turnOf = (r: any): Row => ({ ...r, key: `${r.kind === 'run' ? 'run' : 'w'}-${r.id}`, who: r.kind === 'run' ? r.agent : `子 agent #${r.id}` });
export const logOf = (t: Pick<Row, 'kind' | 'id' | 'projectId' | 'agent'>): string =>
  logFile(t.projectId, t.kind, t.id, t.agent);

async function readFacts(db: Db, t: Row): Promise<Facts> {
  const { repo } = paths(t.projectId);
  const until = t.ended ?? new Date();
  const [tasks, tests, commits] = await Promise.all([
    t.kind === 'worker' ? (t.taskId ? [t.taskId] : []) : tasksOf(db, t.agentId!, t.at, until),
    testsOf(logOf(t)),
    !existsSync(repo) || (t.kind === 'worker' && !t.branch) ? [] : madeOn(repo, t.branch ?? leadBranch(t.agent!), t.at, until),
  ]);
  return { tasks, tests, commits: commits.length || !t.result?.commits?.length ? commits : await listedIn(repo, t.result.commits) };
}

// What this turn has done; once it is over it is worked out once and kept.
async function factsOf(db: Db, t: Row, kept?: Facts): Promise<Facts> {
  if (kept) return kept;
  const facts = await readFacts(db, t);
  if (t.ended)
    await db.query(
      `INSERT INTO turn_facts (project_id, ${t.kind === 'run' ? 'run_id' : 'worker_id'}, facts) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [t.projectId, t.id, JSON.stringify(facts)],
    );
  return facts;
}

// Called when a turn has ended.
export async function keepFacts(db: Db, kind: Turn['kind'], id: number): Promise<void> {
  const { rows } = await db.query(`SELECT * FROM (${TURNS}) t WHERE kind = $1 AND id = $2 AND ended IS NOT NULL`, [kind, id]);
  if (rows[0]) await factsOf(db, turnOf(rows[0]));
}

// Every turn of a project that is over, with what is kept of it.
export async function pastTurns(db: Db, projectId: string): Promise<(Row & { ended: Date; facts: Facts | null })[]> {
  const { rows } = await db.query(
    `SELECT t.*, f.facts FROM (${TURNS}) t LEFT JOIN turn_facts f ON (t.kind = 'run' AND f.run_id = t.id) OR (t.kind = 'worker' AND f.worker_id = t.id)
      WHERE t."projectId" = $1 AND t.ended IS NOT NULL ORDER BY t.at, t.id`,
    [projectId],
  );
  return rows.map(turnOf) as (Row & { ended: Date; facts: Facts | null })[];
}

// Every turn that has worked on a task, the first one first.
export async function turnsOf(db: Db, task: Task): Promise<(Row & { facts: Facts })[]> {
  const { rows } = await db.query(
    `WITH did AS (
       SELECT agent_id, ts AS at FROM events WHERE project_id = $1 AND type = 'task.updated' AND (payload->>'id')::bigint = $2 AND agent_id = $3
       UNION ALL SELECT lead_id, created_at FROM workers WHERE task_id = $2
       UNION ALL SELECT agent_id, created_at FROM notebook_entries WHERE task_id = $2
       UNION ALL SELECT agent_id, created_at FROM task_judgements WHERE task_id = $2
       UNION ALL SELECT raised_by, created_at FROM decisions WHERE task_id = $2 AND kind <> 'deploy' AND raised_by = $3)
     SELECT t.*, f.facts FROM (${TURNS}) t LEFT JOIN turn_facts f ON (t.kind = 'run' AND f.run_id = t.id) OR (t.kind = 'worker' AND f.worker_id = t.id)
      WHERE t."projectId" = $1 AND NOT t.review AND (t."taskId" = $2 OR (t.kind = 'run' AND EXISTS (
        SELECT 1 FROM did WHERE did.agent_id = t."agentId" AND did.at >= t.at AND did.at <= COALESCE(t.ended, now()))))
      ORDER BY t.at, t.id`,
    [task.project_id, task.id, task.owner_agent_id],
  );
  const all: (Row & { facts: Facts })[] = [];
  for (const { facts, ...row } of rows) {
    const t = turnOf(row);
    all.push({ ...t, facts: await factsOf(db, t, facts ?? undefined) });
  }
  return all.filter((t) => t.kind === 'worker' || t.facts.tasks.includes(task.id));
}

// ---- where the task stands ----

export type Where = 'live' | 'gone' | { branch: string };
export type FoundCommit = { sha: string; at: string | null; subject: string; where: Where; sure: boolean }; // sure: it is this task's and no other's
export type FileSum = { path: string; plus: number; minus: number; binary: boolean };
export type Judgement = { tried: string; decided: string; next: string; at: Date; by: string; runtime: string };
export type TaskFile = {
  task: Pick<Task, 'id' | 'title' | 'status' | 'progress_pct' | 'brief' | 'acceptance' | 'questions' | 'last_note'> & { owner: string | null };
  answers: { id: number; title: string; answer: string }[]; // of the CEO and the superiors, to cards that have to do with it
  commits: FoundCommit[]; // the latest last
  files: FileSum[];
  tests: (MadeTest & { newer: number; sure: boolean })[]; // the latest run of each; newer: commits made since then
  subs: { id: number; title: string; runtime: string | null; status: string; summary: string; issues: string[]; merged: boolean }[];
  uncommitted: { path: string; sure: boolean }[];
  judgement: (Judgement & { newer: number }) | null;
  turns: Turn[];
};

const identity = (c: { at: string | null; subject: string }) => `${c.at ? Date.parse(c.at) : ''} ${c.subject}`;
const MAX_COMMITS = 60; // that are looked into for the files

// Where every commit since a moment is to be found now. A rebase gives commits other numbers, but leaves the time at
// which they were written and what they say. `first`: the branches to name if a commit is in more than one; agents also
// put work aside on branches that they make themselves. The branch of a one-off agent holds what it began with as well,
// so it is named last.
async function whereabouts(repo: string, live: string, since: Date, first: string[]): Promise<Map<string, { sha: string; at: string; subject: string; names: number[]; where: Where }>> {
  const from = new Date(since.getTime() - 86_400_000).toISOString();
  const look = async (range: string[], where?: Where) =>
    records(await git(repo, 'log', '--no-merges', `--since=${from}`, `--format=%S${SEP}%H${SEP}%aI${SEP}%s${SEP}%b${END}`, ...range, '--').catch(() => ''))
      .map(([ref, sha, at, subject, body]) => ({ sha, at, subject, names: namedTasks(`${subject}\n${body}`), where: where ?? { branch: ref.replace(/^refs\/heads\//, '') } }));
  const found = await Promise.all([look([live], 'live'), ...first.map((b) => look([`refs/heads/${b}`, `^${live}`], { branch: b })), look(['--exclude=coord/*-w[0-9]*', '--branches', `^${live}`]), look(['--branches', `^${live}`])]);
  const all = new Map<string, any>();
  for (const c of found.flat()) if (!all.has(identity(c))) all.set(identity(c), c);
  return all;
}

async function filesIn(repo: string, shas: string[]): Promise<FileSum[]> {
  const sums = new Map<string, FileSum>();
  for (let i = 0; i < shas.length; i += 8) {
    const each = await Promise.all(shas.slice(i, i + 8).map((sha) =>
      git(repo, 'diff-tree', '-r', '-M', '--root', '--no-commit-id', '--raw', '--numstat', '-z', '--no-ext-diff', '--no-textconv', sha).then(readFiles, () => [])));
    for (const f of each.flat()) {
      const sum = sums.get(f.path) ?? { path: f.path, plus: 0, minus: 0, binary: false };
      sums.set(f.path, { ...sum, plus: sum.plus + f.plus, minus: sum.minus + f.minus, binary: sum.binary || (f as { binary?: boolean }).binary === true });
    }
  }
  return [...sums.values()].sort((a, b) => b.plus + b.minus - a.plus - a.minus);
}

const uncommittedIn = async (dir: string): Promise<string[]> =>
  !existsSync(dir) ? [] : (await git(dir, '--no-optional-locks', '-c', 'core.quotepath=false', 'status', '--porcelain').catch(() => '')).split('\n').filter(Boolean).map((l) => l.replace(/^.{1,2} +/, ''));

export async function taskFile(db: Db, task: Task): Promise<TaskFile> {
  const { repo, worktree } = paths(task.project_id);
  const [turns, about, said] = await Promise.all([
    turnsOf(db, task),
    db.query(`SELECT a.name AS owner, t.created_at FROM tasks t LEFT JOIN agents a ON a.id = t.owner_agent_id WHERE t.id = $1`, [task.id]),
    db.query(
      `SELECT j.tried, j.decided, j.next, j.created_at AS at, j.runtime, a.name AS by FROM task_judgements j JOIN agents a ON a.id = j.agent_id WHERE j.task_id = $1 ORDER BY j.id DESC LIMIT 1`,
      [task.id],
    ),
  ]);
  const { owner, created_at: created } = about.rows[0];
  const cited = [...`${task.brief}\n${task.acceptance}`.matchAll(/(?:卡|cards?|decisions?)\s*#?\s*(\d{1,9}(?:\s*(?:,|，|、|and|和)\s*#?\d{1,9})*)/gi)].flatMap((m) => m[1].match(/\d+/g)!.map(Number));
  const { rows: cards } = await db.query(
    `SELECT id, title, card, answer FROM decisions WHERE project_id = $1 AND kind <> 'deploy' AND status IN ('answered', 'defaulted') AND (task_id = $2 OR id = ANY($3)) ORDER BY id`,
    [task.project_id, task.id, cited],
  );

  const branches = [...new Set([...(owner ? [leadBranch(owner)] : []), ...turns.filter((t) => t.kind === 'run').map((t) => leadBranch(t.agent!)), ...(owner ? superiorsOf(currentOrg(task.project_id), owner).map(leadBranch) : [])])];
  const there = existsSync(repo) ? await whereabouts(repo, liveRef(currentOrg(task.project_id)), created, branches) : new Map();
  const commits = new Map<string, FoundCommit>();
  const add = (c: MadeCommit, sure: boolean) => {
    const now = there.get(identity(c)) ?? [...there.values()].find((x) => x.sha === c.sha || (!c.at && x.subject === c.subject));
    const key = now ? identity(now) : identity(c);
    commits.set(key, { sha: (now ?? c).sha.slice(0, 8), at: (now ?? c).at, subject: c.subject, where: now?.where ?? 'gone', sure: sure || Boolean(commits.get(key)?.sure) });
  };
  for (const t of turns)
    for (const c of t.facts.commits) {
      if (c.names.length ? c.names.includes(task.id) : t.facts.tasks.length === 1) add(c, true);
      else if (!c.names.length) add(c, false); // the turn has worked on several tasks, and nothing says for which this was
    }
  // committed by somebody else, or in a turn that did nothing else with the task
  for (const c of there.values()) if (c.names.includes(task.id) && Date.parse(c.at) >= new Date(created).getTime()) add(c, true);
  const list = [...commits.values()].sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? '') || 0);
  const newer = (at: string | Date | null) => (at === null ? 0 : list.filter((c) => c.sure && c.where !== 'gone' && c.at && Date.parse(c.at) > new Date(at).getTime()).length);

  const tests = new Map<string, TaskFile['tests'][number]>();
  for (const t of turns)
    for (const r of t.facts.tests) {
      const at = r.at ?? t.ended?.toISOString() ?? null;
      const key = `${r.program}\n${r.what.join('\n')}`;
      const before = tests.get(key);
      if (!before?.at || !at || Date.parse(at) >= Date.parse(before.at)) tests.set(key, { ...r, at, newer: newer(at), sure: t.facts.tasks.length === 1 });
    }

  const open = !['done', 'cancelled'].includes(task.status);
  const alone = turns.filter((t) => t.kind === 'run').at(-1)?.facts.tasks.length === 1;
  const known = there.size ? list.filter((c) => c.sure && c.where !== 'gone').slice(-MAX_COMMITS) : [];
  const [files, left] = await Promise.all([filesIn(repo, known.map((c) => c.sha)), open && owner ? uncommittedIn(worktree(owner)) : []]);
  const judged = said.rows[0];
  return {
    task: { ...task, owner },
    answers: cards.map((d: any) => ({ id: d.id, title: d.title, answer: chosen(d) })),
    commits: list,
    files,
    tests: [...tests.values()].sort((a, b) => Date.parse(b.at ?? '') - Date.parse(a.at ?? '') || 0),
    subs: turns.filter((t) => t.kind === 'worker').map((t) => ({
      id: t.id, title: t.title!, runtime: t.runtime, status: t.result?.status && t.status === 'done' ? t.result.status : t.status,
      summary: t.result?.summary ?? '', issues: [...(t.result?.must_fix ?? []).map((f) => f.problem), ...(t.result?.issues ?? [])], merged: Boolean((t.result as { merged?: boolean } | null)?.merged),
    })),
    uncommitted: left.map((path) => ({ path, sure: alone })),
    judgement: judged ? { ...judged, newer: newer(judged.at) } : null,
    turns: turns.map(({ key, kind, id, who, runtime, title, status, at, ended }) => ({ key, kind, id, who, runtime, title, status, at, ended })),
  };
}

// ---- in words ----

const day = (at: string | Date | null): string =>
  at === null ? '时间不详' : new Date(at).toLocaleString('zh-CN', { timeZone: 'America/Los_Angeles', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);
const oneLine = (s: string, n: number): string => clip(s.replace(/\s+/g, ' ').trim(), n);
const RESULT: Record<string, string> = { done: '完成', partial: '部分完成', blocked: '卡住了', queued: '排队中', running: '在做', failed: '失败', killed: '被停下' };

// How much of each list is shown. What Cast fills in has to stay short: the first of these that fits is taken.
const SIZES = [
  { commits: 12, files: 25, tests: 5, subs: 8, summary: 300 },
  { commits: 8, files: 15, tests: 4, subs: 6, summary: 160 },
  { commits: 5, files: 10, tests: 3, subs: 4, summary: 100 },
  { commits: 3, files: 5, tests: 2, subs: 3, summary: 60 },
];

// `items` are in the order of their weight; how many were left out is always said.
function list<T>(title: string, items: T[], max: number, line: (x: T) => string): string[] {
  if (!items.length) return [];
  const more = items.length - max;
  return [title, ...items.slice(0, max).map((x) => `  - ${line(x)}`), ...(more > 0 ? [`  - （还有 ${more} 个没列出来）`] : [])];
}

function standing(f: TaskFile, size: (typeof SIZES)[number]): string {
  const sure = f.commits.filter((c) => c.sure);
  const live = sure.filter((c) => c.where === 'live').length;
  const gone = sure.filter((c) => c.where === 'gone').length;
  const place = (c: FoundCommit) => (c.where === 'live' ? '已上线' : c.where === 'gone' ? '现在的分支里找不到了' : `在 ${c.where.branch}`);
  const unsure = f.commits.length - sure.length;
  const sums = f.files.reduce((s, x) => ({ plus: s.plus + x.plus, minus: s.minus + x.minus }), { plus: 0, minus: 0 });
  // what was tested before the code changed again says little about it as it is
  const now = f.tests.filter((r) => !r.newer);
  const old = f.tests.filter((r) => r.newer);
  // in the order of time: a failure may since have been put right, and run again under another name
  const tested = (title: string, runs: TaskFile['tests'], max: number) => {
    const rest = runs.slice(max);
    const red = rest.filter((r) => !r.ok).length;
    return [...list(title, runs.slice(0, max), max, test), ...(rest.length ? [`  - （更早的还有 ${rest.length} 种${red ? `，其中 ${red} 种当时没通过` : ''}）`] : [])];
  };
  const test = (r: TaskFile['tests'][number]) => {
    const counts = r.counts ? `，${r.counts.passed} 过 ${r.counts.failed} 败${r.counts.skipped ? ` ${r.counts.skipped} 跳过` : ''}` : '';
    return `${r.program}${r.what.length ? ` ${oneLine(r.what.join(' '), 80)}` : ''}：${r.ok ? '通过' : '**没通过**'}${counts}，${day(r.at)}${r.newer ? `，之后又有 ${r.newer} 个提交` : ''}${r.sure ? '' : '（那一轮还做了别的任务）'}`;
  };
  const out = [
    ...list(`- **提交** ${sure.length} 个${live ? `，${live} 个已上线` : ''}${gone ? `，${gone} 个在现在的分支里找不到（改写过或丢弃了）` : ''}，新的在前：`, (gone < sure.length ? sure.filter((c) => c.where !== 'gone') : sure).toReversed(), size.commits, (c) => `\`${c.sha}\` ${oneLine(c.subject, 90)}（${place(c)}）`),
    ...(unsure ? [`- 另有 ${unsure} 个提交出自同时做几个任务的一轮，分不清是不是这个任务的，没有列进来`] : []),
    ...list(`- **改动的文件** ${f.files.length} 个，+${sums.plus} −${sums.minus}（各次提交相加）：`, f.files, size.files, (x) => `${x.path}${x.binary ? '' : ` +${x.plus} −${x.minus}`}`),
    ...list('- **还没提交**：', f.uncommitted, size.tests, (x) => `${x.path}${x.sure ? '' : '（不一定是这个任务的）'}`),
    ...(now.length
      ? tested('- **测试**，最后一次提交之后跑的，新的在前：', now, size.tests)
      : tested('- **测试**，最后一次提交之后还没有跑过；在那之前的，新的在前：', old, Math.min(size.tests, 3))),
    ...list('- **子 agent 的结论**，新的在前：', f.subs.toReversed(), size.subs, (s) =>
      `#${s.id} ${oneLine(s.title, 60)}（${s.runtime ? nameOf(s.runtime) : ''}，${RESULT[s.status] ?? s.status}${s.merged ? '，已合并' : ''}）${s.summary ? `：${oneLine(s.summary, size.summary)}` : ''}${s.issues.length ? ` 注意：${oneLine(s.issues.join('；'), size.summary)}` : ''}`),
    ...(f.task.last_note ? [`- **最近一次说明**：${oneLine(f.task.last_note, 200)}`] : []),
  ];
  return out.join('\n') || '（还没有提交、测试或子 agent）';
}

export function renderJudgement(j: Judgement & { newer: number }): string {
  return [
    `## 判断（${j.by} 在 ${nameOf(j.runtime)} 上写的，${day(j.at)}${j.newer ? `；**之后又有 ${j.newer} 个提交，可能已经过时**` : ''}）`,
    j.tried && `**试过没成**：${j.tried}`,
    j.decided && `**为什么这么定**：${j.decided}`,
    `**下一步**：${j.next}`,
  ].filter(Boolean).join('\n\n');
}

export function renderTaskFile(f: TaskFile): string {
  const t = f.task;
  let now = '';
  for (const size of SIZES) if ((now = standing(f, size)).length <= MAX_NOW) break;
  const goal = [
    clip(t.brief.trim() || '（没有写说明）', MAX_GOAL),
    t.acceptance.trim() && `**怎样算做完**：${t.acceptance.trim()}`,
    t.questions.length && `**交回时要回答**：\n${t.questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}`,
    f.answers.length && `**相关的决定**：\n${f.answers.slice(-8).map((a) => `- 卡 #${a.id} ${oneLine(a.title, 60)}：${oneLine(a.answer, 160)}`).join('\n')}`,
  ];
  return [
    `# 任务 #${t.id}「${t.title}」（${t.owner ?? 'CEO'}，${t.status} ${t.progress_pct}%）`,
    `## 目标\n\n${goal.filter(Boolean).join('\n\n')}`,
    `## 现状（协调器从 Git、日志和数据库里取的，${day(new Date())}）\n\n${clip(now, MAX_NOW)}`,
    f.judgement ? renderJudgement(f.judgement) : '## 判断\n\n（做的人还没有写）',
    f.turns.length && `做过它的有 ${f.turns.length} 轮。要看过程，用 read_task_log(${t.id})。`,
  ].filter(Boolean).join('\n\n');
}

// ---- who may do what ----

// The people around the owner may read it, and everybody above; the others ask their own superior.
export function mayRead(org: Org, me: string, owner: string | null): boolean {
  return me === DIRECTOR || (owner !== null && (isNear(org, me, owner) || superiorsOf(org, owner).includes(me)));
}

export async function lastJudgement(db: Db, taskId: number): Promise<{ tried: string; decided: string; next: string } | undefined> {
  return (await db.query('SELECT tried, decided, next FROM task_judgements WHERE task_id = $1 ORDER BY id DESC LIMIT 1', [taskId])).rows[0];
}

export async function writeJudgement(db: Db, agent: Agent, task: Task, runId: number | null, j: { tried: string; decided: string; next: string }): Promise<void> {
  await db.query(
    'INSERT INTO task_judgements (task_id, agent_id, run_id, runtime, tried, decided, next) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [task.id, agent.id, runId, agent.runtime, j.tried, j.decided, j.next],
  );
}

// What was made of the tasks that are over, for whoever works on the same thing later and does not know that there was
// such a task: the latest first, and only of tasks that `me` may read. What was to come next has come.
export async function pastJudgements(db: Db, projectId: string, org: Org, me: string): Promise<{ where: string; text: string }[]> {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (j.task_id) j.task_id AS id, t.title, a.name AS owner, j.tried, j.decided, j.created_at AS at
       FROM task_judgements j JOIN tasks t ON t.id = j.task_id LEFT JOIN agents a ON a.id = t.owner_agent_id
      WHERE t.project_id = $1 AND t.status IN ('queuing', 'done', 'cancelled') ORDER BY j.task_id, j.id DESC`,
    [projectId],
  );
  return rows
    .filter((r) => (r.tried || r.decided) && mayRead(org, me, r.owner))
    .sort((a, b) => b.at - a.at)
    .map((r) => ({
      where: `做完的任务 #${r.id} 的判断（${r.owner ?? 'CEO'}，写于 ${new Date(r.at).toLocaleDateString('sv')}，代码后来可能变过）`,
      text: [`#${r.id}「${r.title}」`, r.decided && `为什么这么定：${r.decided}`, r.tried && `试过没成：${r.tried}`].filter(Boolean).join('\n'),
    }));
}

// Whether an agent has committed something in the turn it is in and has not written down since what it makes of it.
// It is told once, and again only after it has written. Returns what to tell it.
const told = new Map<number, string>();
export async function judgementDue(db: Db, agent: Agent, runId: number | null): Promise<string | null> {
  if (runId === null || agent.role !== 'lead') return null;
  const { rows } = await db.query(
    `SELECT r.started_at, (SELECT max(created_at) FROM task_judgements WHERE agent_id = $1) AS written FROM runs r WHERE r.id = $2`,
    [agent.id, runId],
  );
  const { started_at: started, written } = rows[0] ?? {};
  const key = `${runId} ${written?.getTime() ?? 0}`;
  if (!started || told.get(agent.id) === key) return null;
  const judged = written !== null && written > started;
  const since: Date = judged ? written : started;
  const made = await madeOn(paths(agent.project_id).repo, leadBranch(agent.name), since, new Date());
  const last = made.filter((c) => c.at !== null && Date.parse(c.at) > since.getTime() - (judged ? 0 : 1000)).at(-1);
  if (!last) return null;
  told.set(agent.id, key);
  return `（协调器：你有新的提交「${oneLine(last.subject, 60)}」，任务档案里的判断还没跟上。做完眼前这一步就用 update_task_file 更新，换人接手时靠它。）`;
}
