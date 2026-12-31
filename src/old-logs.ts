import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from './db/pool.ts';
import { CLEAR_LOGS } from './decisions.ts';
import { wordsFor } from './language.ts';
import { dropLog, logName, logSize, packed, packLog } from './log-store.ts';
import { paths, type Org } from './project.ts';
import { getDirector, insertDecision, listAgents, logEvent } from './store.ts';
import { keepFacts, pastTurns } from './task-file.ts';

// The logs of the turns are never sent to anybody, but they take up the disk. A month after the work was finished they
// are compressed, and can be read as before; half a year after it they are deleted. What came of the work is in the
// database by then and stays: the files of the tasks, commits, test results, decisions, notebooks.
//
// There is no copy of a log, so nothing is deleted before the CEO has said yes to it on a card that lists what goes.

export const PACK_AFTER_DAYS = 30;
export const DROP_AFTER_DAYS = 180;
const ASK_AGAIN_DAYS = 90; // after a "not now"
const SETTLED_MS = 3600_000; // a turn that has only just ended still has its facts worked out by the scheduler
const DAY = 86_400_000;
const MAX_LISTED = 30;

type Old = { file: string; key: string; kind: 'run' | 'worker'; id: number; agent: string | null; tasks: number[]; ended: Date; age: number; kept: boolean; plain: boolean };

// The logs that are there of turns that are over, with the days since everything they were for was finished. A log for
// something that is still open has no age. Files that belong to no turn are not looked at.
async function logsOf(db: Db, projectId: string, now: Date): Promise<Old[]> {
  const dir = paths(projectId).runs;
  const there = new Set(await readdir(dir).catch(() => [] as string[]));
  const { rows } = await db.query('SELECT id, status, updated_at FROM tasks WHERE project_id = $1', [projectId]);
  const tasks = new Map<number, { status: string; updated_at: Date }>(rows.map((t) => [Number(t.id), t]));
  const out: Old[] = [];
  for (const t of await pastTurns(db, projectId)) {
    const name = logName(t.kind, t.id, t.agent);
    if (!there.has(name) && !there.has(packed(name))) continue;
    const its = [...new Set([...(t.facts?.tasks ?? []), ...(t.taskId ? [Number(t.taskId)] : [])])];
    const ends = its.map((id) => tasks.get(id)).filter((x) => x !== undefined);
    const open = ends.some((x) => !['done', 'cancelled'].includes(x.status));
    const since = Math.max(t.ended.getTime(), ...ends.map((x) => x.updated_at.getTime()));
    out.push({ file: join(dir, name), key: t.key, kind: t.kind, id: t.id, agent: t.agent, tasks: its, ended: t.ended, age: open ? 0 : (now.getTime() - since) / DAY, kept: t.facts !== null, plain: there.has(name) });
  }
  return out;
}

const mb = (bytes: number) => (bytes < 1e6 ? '< 1 MB' : bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);
const day = (d: Date) => d.toLocaleDateString('sv');

// Whether what is due may go: the CEO's yes holds from then on. Without an answer, the first logs that are due raise the card.
async function mayDrop(db: Db, org: Org, due: Old[]): Promise<{ yes: boolean; card?: number }> {
  const { rows: [last] } = await db.query(
    `SELECT status, answer, answered_by, answered_at FROM decisions WHERE project_id = $1 AND action->>'type' = $2 ORDER BY id DESC LIMIT 1`,
    [org.id, CLEAR_LOGS],
  );
  if (last?.status === 'open') return { yes: false };
  if (last?.status === 'answered' && last.answered_by === 'ceo' && last.answer?.answers?.Q1?.option === 'A') return { yes: true };
  if (last && Date.now() - new Date(last.answered_at).getTime() < ASK_AGAIN_DAYS * DAY) return { yes: false };
  return { yes: false, card: await ask(db, org, due) };
}

// Says which logs go, by the task they were for.
async function ask(db: Db, org: Org, due: Old[]): Promise<number> {
  const words = wordsFor(org.language);
  const { rows } = await db.query('SELECT id, title FROM tasks WHERE id = ANY($1)', [due.flatMap((l) => l.tasks)]);
  const titles = new Map<number, string>(rows.map((t) => [Number(t.id), t.title]));
  const agents = new Map((await listAgents(db, org.id)).map((a) => [a.name, a.title]));
  const whose = (l: Old) => (l.kind === 'worker' ? words('sub agents', '子 Agent') : (agents.get(l.agent!) ?? l.agent));
  const groups = new Map<string, { n: number; bytes: number; from: Date; to: Date }>();
  let bytes = 0;
  for (const l of due) {
    const name = l.tasks.length ? l.tasks.map((id) => `#${id} ${titles.get(id) ?? ''}`.trim()).join(words(', ', '、')) : words(`${whose(l)}, without a task`, `${whose(l)}，没有对应的任务`);
    const size = (await logSize(l.file)) ?? 0;
    bytes += size;
    const g = groups.get(name) ?? { n: 0, bytes: 0, from: l.ended, to: l.ended };
    groups.set(name, { n: g.n + 1, bytes: g.bytes + size, from: l.ended < g.from ? l.ended : g.from, to: l.ended > g.to ? l.ended : g.to });
  }
  const all = [...groups];
  const list = all.slice(0, MAX_LISTED).map(([name, g]) => {
    const when = day(g.from) === day(g.to) ? day(g.from) : words(`${day(g.from)} to ${day(g.to)}`, `${day(g.from)} 到 ${day(g.to)}`);
    return `- ${name}${words(': ', '：')}${words(`${g.n} ${g.n === 1 ? 'log' : 'logs'}, ${mb(g.bytes)}, ${when}`, `${g.n} 份，${mb(g.bytes)}，${when}`)}`;
  });
  if (all.length > MAX_LISTED) {
    const rest = all.slice(MAX_LISTED).reduce((n, [, g]) => n + g.n, 0);
    list.push(words(`- and ${rest} logs of ${all.length - MAX_LISTED} more`, `- 还有另外 ${all.length - MAX_LISTED} 项，共 ${rest} 份`));
  }
  const d = await insertDecision(db, {
    projectId: org.id,
    raisedBy: (await getDirector(db, org.id)).id,
    level: 'ceo',
    kind: 'choice',
    title: words('May logs older than half a year be deleted?', '半年前的旧日志可以删了吗'),
    context: [
      words(
        `**What it is about:** ${due.length} logs of work that was finished more than ${DROP_AFTER_DAYS} days ago. They take up ${mb(bytes)}.`,
        `**是什么**：${due.length} 份日志，对应的任务都做完 ${DROP_AFTER_DAYS} 天以上了，现在占 ${mb(bytes)}。`,
      ),
      words(
        '**What stays:** the files of the tasks, commits, test results, your decisions, the shared memory and the notebooks.',
        '**留着的**：任务档案、提交、测试结果、你的决定、共同记忆和小本子。',
      ),
      words(
        '**What is lost:** what the agents said and did step by step back then. Cast has no copy of the logs: once deleted, they cannot be brought back.',
        '**会丢的**：agent 当时一步一步说了什么、做了什么。Cast 没有给日志留备份，删了就找不回来。',
      ),
      `${words('**What would be deleted:**', '**要删的清单**：')}\n${list.join('\n')}`,
    ].join('\n\n'),
    card: {
      questions: [
        {
          id: 'Q1',
          question: words('Delete them?', '删掉吗？'),
          options: [
            {
              id: 'A',
              label: words('Delete, from now on by itself', '删掉，以后到期自动删'),
              pros: [words('The logs stop growing without end', '日志不会一直变大')],
              cons: [words('How work from more than half a year ago came about can no longer be looked up. You are not asked again', '半年前的具体经过查不到了；以后到期的不再问你')],
            },
            {
              id: 'B',
              label: words('Keep them for now', '先留着'),
              pros: [words('Everything can still be looked up', '过程都还查得到')],
              cons: [words(`They go on growing, compressed. You will be asked again in ${ASK_AGAIN_DAYS} days`, `压缩着继续变大；${ASK_AGAIN_DAYS} 天后再问你一次`)],
            },
          ],
          recommendation: 'A',
          confidence: 'high',
        },
      ],
    },
    action: { type: CLEAR_LOGS },
  });
  return d.id;
}

export type Tidied = { packed: number; saved: number; dropped: number; freed: number; card?: number };

// One log after the other, so that nobody notices. `stopped`: whether to leave the rest for the next time.
export async function tidyLogs(db: Db, org: Org, stopped: () => boolean = () => false, now = new Date()): Promise<Tidied> {
  const did: Tidied = { packed: 0, saved: 0, dropped: 0, freed: 0 };
  // Git forgets what a branch looked like after a while: what a turn has done is worked out long before its log goes
  for (const l of await logsOf(db, org.id, now))
    if (!l.kept && now.getTime() - l.ended.getTime() > SETTLED_MS) {
      if (stopped()) return did;
      await keepFacts(db, l.kind, l.id).catch((e) => console.error(`[logs] ${l.key}:`, e?.message ?? e));
    }

  const logs = await logsOf(db, org.id, now); // now that it is known what each was for
  const due = logs.filter((l) => l.kept && l.age > DROP_AFTER_DAYS);
  const may = due.length ? await mayDrop(db, org, due) : { yes: false };
  if (may.card) did.card = may.card;
  for (const l of logs) {
    if (stopped()) break;
    if (!l.kept || l.age <= PACK_AFTER_DAYS) continue;
    try {
      if (may.yes && l.age > DROP_AFTER_DAYS) {
        const size = await logSize(l.file);
        await dropLog(l.file);
        did.dropped++;
        did.freed += size ?? 0;
      } else if (l.plain) {
        const { before, after } = await packLog(l.file);
        did.packed++;
        did.saved += before - after;
      }
    } catch (e: any) {
      console.error(`[logs] ${l.key}:`, e?.message ?? e); // it stays as it is, and is looked at again tomorrow
    }
  }
  if (did.packed || did.dropped) await logEvent(db, org.id, null, 'logs.tidied', did);
  return did;
}
