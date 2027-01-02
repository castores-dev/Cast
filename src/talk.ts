import { attachmentsOf, dropAttachments, moveAttachments, saveAttachments, type Upload } from './attachments.ts';
import { emitChange } from './bus.ts';
import type { Db } from './db/pool.ts';
import { getDirector, logEvent, requestWake } from './store.ts';

// The conversation between the CEO and the main agent. What the CEO writes reaches the agent word for word: with
// the prompt of its next run, or, while a run is going on, with the result of its next tool call. It answers
// with the tool `reply`.

export const TALK = 'talk'; // the reason to wake for a message; what was said follows in the prompt

export type Said = { missed: boolean; id: number; who: 'ceo' | 'agent' | 'system'; text: string; task: { id: number; title: string } | null; payload: Happened | null; at: Date; files: { name: string; mime: string; path: string }[] };
// What the conversation tells by itself, as one line.
export type Happened =
  | { what: 'handover'; from: string; to: string; why: 'limit' | 'off' | 'signed-out' | 'broken' | 'choice' } // the main agent goes on with another subscription
  | { what: 'moved'; from: string; to: string; why: 'signed-out' | 'broken' } // a tool does not do the work it was given, and another one does it
  | { what: 'nobody'; kind: string } // no subscription can do this kind of work
  | { what: 'branch'; from: string; to: string; error?: { en: string; zh: string } } // the project went on to another branch; error: it did not, and why
  | { what: 'stopped' }; // the CEO stopped the main agent's turn

export async function say(db: Db, projectId: string, s: { who: 'agent' | 'system'; text?: string; taskId?: number | null; runId?: number | null; payload?: Happened; files?: Upload[] }): Promise<number> {
  const { rows } = await db.query(
    'INSERT INTO talk (project_id, who, text, task_id, run_id, payload) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
    [projectId, s.who, s.text ?? '', s.taskId ?? null, s.runId ?? null, s.payload ?? null],
  );
  try {
    if (s.files?.length) await saveAttachments(db, projectId, { talk: rows[0].id }, s.files);
  } catch (e) {
    await db.query('DELETE FROM talk WHERE id = $1', [rows[0].id]);
    throw e;
  }
  emitChange({ projectId, type: 'talk' });
  return rows[0].id;
}

// The CEO says something. It counts as read until its files are there, so that no run gets it without them.
export async function ceoSays(db: Db, projectId: string, m: { text: string; taskId?: number | null; files?: Upload[]; idea?: number }): Promise<number> {
  const director = await getDirector(db, projectId);
  const { rows } = await db.query(`INSERT INTO talk (project_id, who, text, task_id, seen_at) VALUES ($1, 'ceo', $2, $3, now()) RETURNING id`, [projectId, m.text, m.taskId ?? null]);
  const id: number = rows[0].id;
  try {
    if (m.files?.length) await saveAttachments(db, projectId, { talk: id }, m.files);
    if (m.idea) await moveAttachments(db, projectId, { idea: m.idea }, { talk: id });
  } catch (e) {
    await db.query('DELETE FROM talk WHERE id = $1', [id]);
    throw e;
  }
  await db.query('UPDATE talk SET seen_at = NULL WHERE id = $1', [id]);
  await logEvent(db, projectId, null, 'talk.said', { id });
  await requestWake(db, director.id, TALK);
  emitChange({ projectId, type: 'talk' });
  return id;
}

const SELECT = `SELECT s.id, s.missed, s.who, s.text, s.payload, s.created_at AS at, t.id AS task_id, t.title FROM talk s LEFT JOIN tasks t ON t.id = s.task_id`;
async function withFiles(db: Db, rows: any[]): Promise<Said[]> {
  const files = await attachmentsOf(db, 'talk', rows.map((r) => r.id));
  return rows.map(({ task_id, title, ...r }) => ({
    ...r,
    task: task_id && { id: task_id, title },
    files: (files.get(r.id) ?? []).map((f) => ({ name: f.filename, mime: f.mime, path: f.path })),
  }));
}

// What the CEO has said since the main agent last looked; from now on this run has it.
export async function takeTalk(db: Db, projectId: string, runId: number): Promise<Said[]> {
  const { rows } = await db.query(`UPDATE talk SET seen_at = now(), run_id = $2 WHERE project_id = $1 AND who = 'ceo' AND seen_at IS NULL RETURNING id`, [projectId, runId]);
  if (!rows.length) return [];
  // whoever was woken for it need not be woken again
  await db.query(
    `UPDATE agents SET wake_reasons = array_remove(wake_reasons, $2), wake_requested_at = CASE WHEN array_remove(wake_reasons, $2) <> '{}' THEN wake_requested_at END
     WHERE project_id = $1 AND role = 'director' AND status = 'running' AND $2 = ANY(wake_reasons)`,
    [projectId, TALK],
  );
  return withFiles(db, (await db.query(`${SELECT} WHERE s.id = ANY($1) ORDER BY s.id`, [rows.map((r) => r.id)])).rows);
}

// A run failed: what it had been given and not answered waits for the next one.
export async function giveBack(db: Db, runId: number): Promise<void> {
  await db.query(`UPDATE talk SET seen_at = NULL, run_id = NULL WHERE run_id = $1 AND who = 'ceo' AND answered_at IS NULL`, [runId]);
}

// The main agent answers: `to` are the messages of the CEO it says this to. Returns those it has read and still owes an answer.
export async function answer(db: Db, projectId: string, runId: number | null, to: number[], s: { text: string; taskId?: number | null; files?: Upload[] }): Promise<Said[]> {
  await say(db, projectId, { who: 'agent', ...s, runId });
  await db.query(`UPDATE talk SET answered_at = now() WHERE project_id = $1 AND who = 'ceo' AND id = ANY($2) AND answered_at IS NULL`, [projectId, to]);
  return runId ? unanswered(db, runId) : [];
}
const unanswered = async (db: Db, runId: number): Promise<Said[]> =>
  (await db.query(`${SELECT} WHERE s.run_id = $1 AND s.who = 'ceo' AND s.answered_at IS NULL ORDER BY s.id`, [runId])).rows.map((r) => ({ ...r, files: [] }));

// A run has ended well. What the CEO said to it and it has not answered is not lost: if it never spoke, its last words are
// the answer to what it was woken for (`woken`); anything else goes to it once more. True: it has to be woken for that.
export async function settleTalk(db: Db, projectId: string, runId: number, woken: number[], lastWords: string): Promise<boolean> {
  const open = await unanswered(db, runId);
  if (!open.length) return false;
  const spoke = (await db.query(`SELECT 1 FROM talk WHERE run_id = $1 AND who = 'agent' LIMIT 1`, [runId])).rows.length > 0;
  const closing = !spoke && lastWords ? open.filter((s) => s.missed || woken.includes(s.id)).map((s) => s.id) : [];
  if (closing.length) await answer(db, projectId, runId, closing, { text: lastWords });
  const { rows } = await db.query(
    `UPDATE talk SET missed = true, seen_at = NULL, run_id = NULL WHERE run_id = $1 AND who = 'ceo' AND answered_at IS NULL AND NOT missed RETURNING id`,
    [runId],
  );
  return rows.length > 0;
}

// The end of the conversation as it was before what still waits, the oldest first: what a new session needs to go on with it.
export async function recentTalk(db: Db, projectId: string, limit: number): Promise<Said[]> {
  const { rows } = await db.query(`${SELECT} WHERE s.project_id = $1 AND s.who <> 'system' AND (s.who = 'agent' OR s.seen_at IS NOT NULL) ORDER BY s.id DESC LIMIT $2`, [projectId, limit]);
  return withFiles(db, rows.reverse());
}

const clock = (at: Date) => at.toLocaleString('zh-CN', { timeZone: 'America/Los_Angeles', hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
// As the main agent gets to read it.
export const inWords = (said: Said[]): string =>
  said
    .map((s) => {
      const about = s.task ? `（关于任务 #${s.task.id}「${s.task.title}」）` : '';
      const files = s.files.length ? `\n附件（用读文件的工具打开；子 agent 要看的图片写进 spawn_worker 的 pictures）：\n${s.files.map((f) => `- ${f.path}`).join('\n')}` : '';
      return `**${s.who === 'ceo' ? `CEO 第 ${s.id} 句` : '你'}** ${clock(s.at)}${about}${s.who === 'ceo' && s.missed ? '（上一轮送到过，你没有回应）' : ''}：${s.text || '（只有附件）'}${files}`;
    })
    .join('\n\n');

// ---- ideas for another time --------------------------------------------------------------

export async function keepForLater(db: Db, projectId: string, text: string, files: Upload[] = [], by: number | null = null): Promise<number> {
  const id: number = (await db.query(`INSERT INTO ideas (project_id, text, status) VALUES ($1, $2, 'later') RETURNING id`, [projectId, text])).rows[0].id;
  if (files.length) await saveAttachments(db, projectId, { idea: id }, files);
  await logEvent(db, projectId, by, 'idea.later', { id });
  emitChange({ projectId, type: 'idea' });
  return id;
}

export async function laterIdeas(db: Db, projectId: string): Promise<{ id: number; text: string; created_at: Date; files: { id: number; name: string; mime: string }[] }[]> {
  const { rows } = await db.query(`SELECT id, text, created_at FROM ideas WHERE project_id = $1 AND status = 'later' ORDER BY id DESC`, [projectId]);
  const files = await attachmentsOf(db, 'idea', rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, files: (files.get(r.id) ?? []).map((f) => ({ id: f.id, name: f.filename, mime: f.mime })) }));
}

const takeLater = async (db: Db, projectId: string, id: number) =>
  (await db.query(`UPDATE ideas SET status = 'closed' WHERE id = $2 AND project_id = $1 AND status = 'later' RETURNING text`, [projectId, id])).rows[0] as { text: string } | undefined;

// Now is the time: it becomes a message to the main agent. False: it is no longer there.
export async function startLater(db: Db, projectId: string, id: number): Promise<boolean> {
  const idea = await takeLater(db, projectId, id); // two clicks start it once
  if (!idea) return false;
  try {
    await ceoSays(db, projectId, { text: idea.text, idea: id });
  } catch (e) {
    await db.query(`UPDATE ideas SET status = 'later' WHERE id = $1`, [id]);
    throw e;
  }
  await db.query('DELETE FROM ideas WHERE id = $1', [id]);
  emitChange({ projectId, type: 'idea' });
  return true;
}

export async function dropLater(db: Db, projectId: string, id: number): Promise<boolean> {
  if (!(await takeLater(db, projectId, id))) return false;
  await dropAttachments(db, projectId, { idea: id });
  await db.query('DELETE FROM ideas WHERE id = $1', [id]);
  await logEvent(db, projectId, null, 'idea.dropped', { id });
  emitChange({ projectId, type: 'idea' });
  return true;
}
