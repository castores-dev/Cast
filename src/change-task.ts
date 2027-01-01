import type { Db } from './db/pool.ts';
import { wordsFor } from './language.ts';
import { currentOrg } from './project.ts';
import { getDirector, sendMessage, updateTask, type Agent, type Task } from './store.ts';

// Stopping and changing work that has already been handed out: by whoever handed it out, or by the CEO in the page
// (`by` null). It takes effect at once, so whoever is at work on it is interrupted.

// What the scheduler does for it; without one nobody is at work.
export type Hands = { endWorker(id: number): Promise<void>; interrupt(agentId: number): Promise<void> };
const NOBODY: Hands = { endWorker: async () => undefined, interrupt: async () => undefined };

const OPEN = `status NOT IN ('done', 'cancelled')`;
export const isOpen = (t: Pick<Task, 'status'>): boolean => !['done', 'cancelled'].includes(t.status);

// Ends the task and everything that was handed on from it. Returns what has been stopped.
export async function stopTask(db: Db, hands: Hands | null, task: Task, by: Agent | null, why: string): Promise<{ tasks: number[]; workers: number[] }> {
  const at = hands ?? NOBODY;
  const { rows: parts }: { rows: Task[] } = await db.query(
    `WITH RECURSIVE part AS (SELECT * FROM tasks WHERE id = $1 UNION ALL SELECT s.* FROM tasks s JOIN part p ON s.parent_task_id = p.id)
     SELECT * FROM part WHERE ${OPEN} ORDER BY id`,
    [task.id],
  );
  for (const t of parts) await updateTask(db, t.id, { status: 'cancelled', note: why }, by?.id ?? null);
  const { rows: workers } = await db.query(`SELECT id FROM workers WHERE task_id = ANY($1) AND status IN ('queued', 'running') ORDER BY id`, [parts.map((t) => t.id)]);
  await Promise.all(workers.map((w) => at.endWorker(w.id)));

  const director = await getDirector(db, task.project_id);
  const words = wordsFor(currentOrg(task.project_id).language);
  for (const owner of new Set(parts.map((t) => t.owner_agent_id))) {
    if (owner === null || owner === by?.id || owner === director.id) continue;
    const theirs = parts.filter((t) => t.owner_agent_id === owner);
    if (!(await busyWith(db, owner))) await at.interrupt(owner);
    const list = theirs.map((t) => words(`task #${t.id} “${t.title}”`, `#${t.id}「${t.title}」`)).join(words(', ', '、'));
    await sendMessage(db, {
      projectId: task.project_id, from: by?.id ?? null, to: owner, kind: 'system', priority: 'urgent', taskId: theirs[0].id,
      body: words(
        `Called off: ${list}. ${why}\nStop here and do not go on with it. Changes on your branch that are not committed: commit what is still of use, undo the rest, and note in a handoff how far you got.`,
        `不做了：${list}。${why}\n到此为止，不要再往下做。分支上还没提交的改动：还有用的先提交，没用的还原；做到哪了记进 handoff。`,
      ),
    });
  }
  if (!by && parts.length) {
    const what = words(
      `The CEO stopped task #${task.id} “${task.title}”${workers.length ? `; its sub agents (${workers.length}) have ended` : ''}. ${why}`,
      `CEO 停止了任务 #${task.id}「${task.title}」${workers.length ? `，它的 ${workers.length} 个子 agent 已经结束` : ''}。${why}`,
    );
    await sendMessage(db, { projectId: task.project_id, from: null, to: director.id, kind: 'system', priority: 'normal', taskId: task.id, body: what });
  }
  return { tasks: parts.map((t) => t.id), workers: workers.map((w) => w.id) };
}

// Whether the agent has another task in hand, which must not suffer.
const busyWith = async (db: Db, agentId: number): Promise<boolean> =>
  (await db.query(`SELECT 1 FROM tasks WHERE owner_agent_id = $1 AND status = 'doing' LIMIT 1`, [agentId])).rows.length > 0;

export type TaskChange = { title?: string; short?: string | null; brief?: string; acceptance?: string };

// Gives a task another content. Whoever works on it hears of it now and not at the end of the turn.
export async function changeTask(db: Db, hands: Hands | null, task: Task, by: Agent, change: TaskChange, what: string): Promise<Task> {
  const { rows } = await db.query(
    `UPDATE tasks SET title = COALESCE($2, title), brief = COALESCE($3, brief), acceptance = COALESCE($4, acceptance),
       short = COALESCE($5, CASE WHEN $2::text IS NULL THEN short END) WHERE id = $1 RETURNING *`,
    [task.id, change.title ?? null, change.brief ?? null, change.acceptance ?? null, change.short ?? null],
  );
  const t: Task = rows[0];
  const words = wordsFor(currentOrg(t.project_id).language);
  // what had been handed in no longer is
  await updateTask(db, t.id, { ...(['review', 'queuing'].includes(t.status) && { status: 'doing' }), note: words(`Changed: ${what}`, `任务改了：${what}`).slice(0, 1000) }, by.id);
  if (t.owner_agent_id !== null && t.owner_agent_id !== by.id) {
    if (t.status === 'doing') await (hands ?? NOBODY).interrupt(t.owner_agent_id);
    await sendMessage(db, {
      projectId: t.project_id, from: by.id, to: t.owner_agent_id, kind: 'assign', taskId: t.id,
      body: [
        words(`Task #${t.id} “${t.title}” has changed: ${what}`, `任务 #${t.id}「${t.title}」改了：${what}`),
        change.brief && `## ${words('The new brief', '新的说明')}\n${t.brief}`,
        change.acceptance && `## ${words('The new acceptance criteria', '新的验收标准')}\n${t.acceptance}`,
        words('This is what counts now. Keep what is done already and still fits, and go on from there.', '以这里为准。已经做的里面还用得上的留着，在它的基础上接着做。'),
      ].filter(Boolean).join('\n\n'),
    });
  }
  return t;
}
