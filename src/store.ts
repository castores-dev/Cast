import { randomBytes } from 'node:crypto';
import type { Db } from './db/pool.ts';
import { emitChange } from './bus.ts';
import { config } from './config.ts';

export type Role = 'director' | 'lead' | 'archivist';

export type Agent = {
  id: number;
  project_id: string;
  role: Role;
  name: string;
  title: string;
  runtime: string;
  model: string | null;
  token: string;
  session_id: string | null;
  status: 'idle' | 'running' | 'disabled';
  wake_requested_at: Date | null;
  wake_reasons: string[];
  last_run_at: Date | null;
  role_hash: string | null;
  memory_rev: string | null; // what the session has seen: "<commit>.<hash of the CEO's new answers>"
  memory_base: string | null; // the commit in the system prompt of the last new session
  rotation: 'last' | 'now' | null;
  skills_rev: string | null; // the list of skills that the session has been told about
};

export type Task = {
  id: number;
  project_id: string;
  parent_task_id: number | null;
  owner_agent_id: number | null;
  created_by: number | null;
  title: string;
  short: string | null; // the title in a few words (short-names.ts)
  brief: string;
  acceptance: string;
  questions: string[]; // to be answered when the task is handed in
  status: string;
  progress_pct: number;
  last_note: string;
  updated_at: Date;
};

export type Message = {
  id: number;
  from_agent: number | null;
  to_agent: number;
  kind: string;
  task_id: number | null;
  body: string;
  priority: Priority;
  created_at: Date;
};

export type Decision = {
  id: number;
  project_id: string;
  raised_by: number;
  level: 'director' | 'ceo'; // who has to answer: an agent (`waiting_on`) or the CEO
  waiting_on: number | null; // null with level 'director': the director
  kind: 'choice' | 'open' | 'deploy';
  title: string;
  context: string;
  card: any;
  action: any;
  task_id: number | null;
  status: string;
  default_deadline: Date | null;
  answer: any;
  answered_by: string | null;
  answered_at: Date | null;
  created_at: Date;
};

export async function logEvent(
  db: Db,
  projectId: string | null,
  agentId: number | null,
  type: string,
  payload: object = {},
): Promise<void> {
  await db.query('INSERT INTO events (project_id, agent_id, type, payload) VALUES ($1, $2, $3, $4)', [
    projectId,
    agentId,
    type,
    payload,
  ]);
}

// ---- projects ----------------------------------------------------------------

export async function upsertProject(
  db: Db,
  p: { id: string; name: string; repoUrl: string; goal: string },
): Promise<void> {
  await db.query(
    `INSERT INTO projects (id, name, repo_url, goal) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET name = $2, repo_url = $3, goal = $4`,
    [p.id, p.name, p.repoUrl, p.goal],
  );
}

type ProjectRow = { id: string; name: string; paused: boolean; archived: boolean };
export async function listProjects(db: Db): Promise<ProjectRow[]> {
  return (await db.query('SELECT id, name, paused, archived_at IS NOT NULL AS archived FROM projects ORDER BY created_at')).rows;
}
export const activeProjects = async (db: Db): Promise<ProjectRow[]> => (await listProjects(db)).filter((p) => !p.archived);

export async function setPaused(db: Db, projectId: string, paused: boolean): Promise<void> {
  await db.query('UPDATE projects SET paused = $2 WHERE id = $1', [projectId, paused]);
  await logEvent(db, projectId, null, paused ? 'project.paused' : 'project.resumed');
  emitChange({ projectId, type: 'project' });
}

// Whether it is paused is kept: it comes back as it was put away.
export async function setArchived(db: Db, projectId: string, archived: boolean): Promise<void> {
  const { rowCount } = await db.query('UPDATE projects SET archived_at = CASE WHEN $2 THEN now() END WHERE id = $1 AND (archived_at IS NOT NULL) <> $2', [projectId, archived]);
  if (!rowCount) return;
  await logEvent(db, projectId, null, archived ? 'project.archived' : 'project.restored');
  emitChange({ projectId, type: 'project' });
}

export async function isPaused(db: Db, projectId: string): Promise<boolean> {
  return (await db.query('SELECT paused FROM projects WHERE id = $1', [projectId])).rows[0]?.paused ?? true;
}

// ---- agents ------------------------------------------------------------------

export async function upsertAgent(
  db: Db,
  a: { projectId: string; role: Role; name: string; title: string; runtime: string; model: string | null },
): Promise<Agent> {
  const token = randomBytes(24).toString('base64url');
  const { rows } = await db.query(
    `INSERT INTO agents (project_id, role, name, title, runtime, model, token)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (project_id, name) DO UPDATE
       SET role = $2, title = $4, runtime = $5, model = $6,
         -- somebody who comes back to the team starts over from the handoff note
         session_id = CASE WHEN agents.runtime = $5 AND agents.status <> 'disabled' THEN agents.session_id END,
         status = CASE WHEN agents.status = 'disabled' THEN 'idle' ELSE agents.status END,
         wake_requested_at = CASE WHEN agents.status <> 'disabled' THEN agents.wake_requested_at END,
         wake_reasons = CASE WHEN agents.status = 'disabled' THEN '{}' ELSE agents.wake_reasons END
     RETURNING *`,
    [a.projectId, a.role, a.name, a.title, a.runtime, a.model, token],
  );
  return rows[0];
}

// A session lives with the account it was started on: a change of account starts a new one.
export async function setAgentRuntime(db: Db, projectId: string, name: string, runtime: string, model: string | null): Promise<void> {
  await db.query('UPDATE agents SET runtime = $3, model = $4, session_id = CASE WHEN runtime = $3 THEN session_id END WHERE project_id = $1 AND name = $2', [projectId, name, runtime, model]);
  emitChange({ projectId, type: 'agent' });
}

export async function disableAgentsExcept(db: Db, projectId: string, keep: string[]): Promise<void> {
  await db.query(`UPDATE agents SET status = 'disabled' WHERE project_id = $1 AND NOT (name = ANY($2))`, [
    projectId,
    keep,
  ]);
}

// Nobody wakes them any more, and their token stops working.
export async function disableAgent(db: Db, id: number): Promise<void> {
  await db.query(`UPDATE agents SET status = 'disabled', wake_requested_at = NULL, wake_reasons = '{}' WHERE id = $1`, [id]);
}

export async function getAgent(db: Db, id: number): Promise<Agent | undefined> {
  return (await db.query('SELECT * FROM agents WHERE id = $1', [id])).rows[0];
}

export async function getAgentByToken(db: Db, token: string): Promise<Agent | undefined> {
  return (await db.query(`SELECT * FROM agents WHERE token = $1 AND status <> 'disabled'`, [token])).rows[0];
}

export async function getAgentByName(db: Db, projectId: string, name: string): Promise<Agent | undefined> {
  return (await db.query(`SELECT * FROM agents WHERE project_id = $1 AND name = $2 AND status <> 'disabled'`, [
    projectId,
    name,
  ])).rows[0];
}

export async function getDirector(db: Db, projectId: string): Promise<Agent> {
  const a = (await db.query(`SELECT * FROM agents WHERE project_id = $1 AND role = 'director' AND status <> 'disabled'`, [
    projectId,
  ])).rows[0];
  if (!a) throw new Error(`project ${projectId} has no director`);
  return a;
}

export async function listAgents(db: Db, projectId: string): Promise<Agent[]> {
  return (await db.query(`SELECT * FROM agents WHERE project_id = $1 AND status <> 'disabled' ORDER BY role, id`, [
    projectId,
  ])).rows;
}

// The names of all leads there ever were, in the order they joined: the dashboard gives figures by it,
// so that nobody looks different because somebody else has left.
export async function leadsEver(db: Db, projectId: string): Promise<string[]> {
  return (await db.query(`SELECT name FROM agents WHERE project_id = $1 AND role = 'lead' ORDER BY id`, [projectId])).rows.map((r) => r.name);
}

// Wakes an agent now, or within `delayMinutes` (an earlier pending wake always wins).
export async function requestWake(db: Db, agentId: number, reason: string, delayMinutes = 0): Promise<void> {
  const { rows } = await db.query(
    `UPDATE agents SET wake_requested_at = LEAST(COALESCE(wake_requested_at, 'infinity'), now() + make_interval(secs => 60 * $3::float8)),
       wake_reasons = array_append(wake_reasons, $2)
     WHERE id = $1 RETURNING project_id`,
    [agentId, reason, delayMinutes],
  );
  if (rows[0]) emitChange({ projectId: rows[0].project_id, type: 'wake', agentId });
}

// Something the agent has to know when it is woken next, which is no reason to wake it.
export async function noteReason(db: Db, agentId: number, reason: string): Promise<void> {
  await db.query('UPDATE agents SET wake_reasons = array_append(wake_reasons, $2) WHERE id = $1', [agentId, reason]);
}

// Atomically claims a woken idle agent for a run. Returns undefined if someone else got it.
export async function claimAgentForRun(db: Db, agentId: number): Promise<{ agent: Agent; reasons: string[] } | undefined> {
  const { rows } = await db.query(
    `UPDATE agents a SET status = 'running', wake_requested_at = NULL, wake_reasons = '{}', last_run_at = now()
     FROM (SELECT id, wake_reasons FROM agents WHERE id = $1 FOR UPDATE) old
     WHERE a.id = old.id AND a.status = 'idle' AND a.wake_requested_at <= now()
     RETURNING a.*, old.wake_reasons AS reasons_before`,
    [agentId],
  );
  if (!rows[0]) return undefined;
  const { reasons_before, ...agent } = rows[0];
  return { agent, reasons: reasons_before };
}

// Whoever left the team meanwhile stays 'disabled'.
export async function releaseAgent(db: Db, agentId: number, sessionId: string | null): Promise<void> {
  await db.query(`UPDATE agents SET status = CASE WHEN status = 'disabled' THEN status ELSE 'idle' END, session_id = COALESCE($2, session_id) WHERE id = $1`, [
    agentId,
    sessionId,
  ]);
}

export async function resetSession(db: Db, agentId: number): Promise<void> {
  await db.query('UPDATE agents SET session_id = NULL WHERE id = $1', [agentId]);
}

export const RESTARTED = 'resume after coordinator restart'; // the dashboard has its own words for it

// Agents left 'running' by a crash are put back to idle (and woken, so they pick up where they left off).
export async function recoverStaleRuns(db: Db): Promise<void> {
  await db.query(`UPDATE workers SET status = 'queued', started_at = NULL WHERE status = 'running'`);
  // what the CEO said to a run that was cut off goes to the next one
  await db.query(`UPDATE talk SET seen_at = NULL, run_id = NULL WHERE who = 'ceo' AND answered_at IS NULL AND run_id IN (SELECT id FROM runs WHERE status = 'running')`);
  await db.query(`UPDATE runs SET status = 'killed', finished_at = now(), error = 'coordinator restarted'
                  WHERE status = 'running'`);
  await db.query(`UPDATE agents SET status = 'idle', wake_requested_at = now(),
                    wake_reasons = array_append(wake_reasons, $1)
                  WHERE status = 'running'`, [RESTARTED]);
}

// Puts the reasons of a failed run back in the queue, to be retried after a delay.
export async function requeueAfterError(db: Db, agentId: number, reasons: string[], delayMinutes: number): Promise<void> {
  await db.query(
    `UPDATE agents SET wake_requested_at = now() + make_interval(mins => $3),
       wake_reasons = $2::text[] || wake_reasons
     WHERE id = $1`,
    [agentId, reasons, delayMinutes],
  );
}

export async function consecutiveErrors(db: Db, agentId: number): Promise<number> {
  const { rows } = await db.query('SELECT status FROM runs WHERE agent_id = $1 ORDER BY id DESC LIMIT 10', [agentId]);
  const i = rows.findIndex((r) => r.status === 'ok');
  return i === -1 ? rows.length : i;
}

export async function wokenAgents(db: Db): Promise<Agent[]> {
  return (await db.query(
    `SELECT a.* FROM agents a JOIN projects p ON p.id = a.project_id
     WHERE a.status = 'idle' AND a.wake_requested_at <= now() AND NOT p.paused AND p.archived_at IS NULL
     ORDER BY a.wake_requested_at`,
  )).rows;
}

// ---- messages ----------------------------------------------------------------

// Proposal 002 E2: how soon a message needs its reader. urgent wakes now; normal wakes within
// a few minutes so messages arriving together are handled in one run (the prompt cache stays
// warm for about five minutes); info does not wake anyone and is read at the next wake.
export type Priority = 'urgent' | 'normal' | 'info';

export function defaultPriority(kind: string): Priority {
  if (kind === 'report') return 'normal';
  if (kind === 'note' || kind === 'system') return 'info';
  return 'urgent'; // assign, question, answer
}

export async function sendMessage(
  db: Db,
  m: {
    projectId: string;
    from: number | null;
    to: number;
    kind: string;
    body: string;
    taskId?: number | null;
    priority?: Priority;
  },
): Promise<number> {
  const priority = m.priority ?? defaultPriority(m.kind);
  const { rows } = await db.query(
    `INSERT INTO messages (project_id, from_agent, to_agent, kind, body, task_id, priority)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [m.projectId, m.from, m.to, m.kind, m.body, m.taskId ?? null, priority],
  );
  await logEvent(db, m.projectId, m.from, 'message', { id: rows[0].id, to: m.to, kind: m.kind, priority });
  if (priority === 'urgent') await requestWake(db, m.to, wokenBy(rows[0].id));
  else if (priority === 'normal') await requestWake(db, m.to, wokenBy(rows[0].id), config.normalWakeDelayMinutes);
  else emitChange({ projectId: m.projectId, type: 'message' });
  return rows[0].id;
}

const wokenBy = (message: number): string => `message #${message}`;

// The full text of one message, for its recipient (inboxes may show long messages shortened).
export async function getMessage(db: Db, id: number, agentId: number): Promise<(Message & { from_name: string | null }) | undefined> {
  return (await db.query(
    `SELECT m.*, f.name AS from_name FROM messages m LEFT JOIN agents f ON f.id = m.from_agent
     WHERE m.id = $1 AND m.to_agent = $2`,
    [id, agentId],
  )).rows[0];
}

// Same text to the same recipient within the window: refused as a repeat.
export async function isRepeat(db: Db, from: number, to: number, body: string, minutes = 30): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM messages WHERE from_agent = $1 AND to_agent = $2 AND body = $3
       AND created_at > now() - make_interval(mins => $4) LIMIT 1`,
    [from, to, body, minutes],
  );
  return rows.length > 0;
}

// What others have sent and the agent has not read yet, but for what is only a note.
export async function unreadNews(db: Db, agentId: number): Promise<{ id: number; from_name: string | null; body: string }[]> {
  return (await db.query(
    `SELECT m.id, f.name AS from_name, m.body FROM messages m LEFT JOIN agents f ON f.id = m.from_agent WHERE m.to_agent = $1 AND m.from_agent IS DISTINCT FROM $1 AND m.read_at IS NULL AND m.priority <> 'info' ORDER BY m.id`,
    [agentId],
  )).rows;
}

export async function takeInbox(db: Db, agentId: number): Promise<(Message & { from_name: string | null })[]> {
  const { rows } = await db.query(
    `UPDATE messages m SET read_at = now()
     FROM messages src LEFT JOIN agents f ON f.id = src.from_agent
     WHERE m.id = src.id AND m.to_agent = $1 AND m.read_at IS NULL
     RETURNING m.*, f.name AS from_name`,
    [agentId],
  );
  // whoever was to be woken for one of these need not be woken again
  if (rows.length) await db.query(
    `UPDATE agents SET wake_reasons = left_over, wake_requested_at = CASE WHEN left_over <> '{}' THEN wake_requested_at END
     FROM (SELECT ARRAY(SELECT r FROM unnest(wake_reasons) WITH ORDINALITY u(r, n) WHERE r <> ALL($2) ORDER BY n) AS left_over FROM agents WHERE id = $1 FOR UPDATE) l
     WHERE id = $1 AND wake_reasons && $2`,
    [agentId, rows.map((m) => wokenBy(m.id))],
  );
  return rows.sort((a, b) => a.id - b.id);
}

export async function recentMessages(db: Db, agentId: number, limit = 50): Promise<any[]> {
  return (await db.query(
    `SELECT m.*, f.name AS from_name, t.name AS to_name FROM messages m
     LEFT JOIN agents f ON f.id = m.from_agent JOIN agents t ON t.id = m.to_agent
     WHERE m.from_agent = $1 OR m.to_agent = $1 ORDER BY m.id DESC LIMIT $2`,
    [agentId, limit],
  )).rows;
}

// ---- tasks -------------------------------------------------------------------

export async function createTask(
  db: Db,
  t: {
    projectId: string;
    ownerAgentId: number | null;
    createdBy: number | null;
    title: string;
    short?: string | null; // short-names.ts
    brief: string;
    acceptance: string;
    questions?: string[];
    parentTaskId?: number | null;
  },
): Promise<Task> {
  const { rows } = await db.query(
    `INSERT INTO tasks (project_id, owner_agent_id, created_by, title, brief, acceptance, questions, parent_task_id, short)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [t.projectId, t.ownerAgentId, t.createdBy, t.title, t.brief, t.acceptance, JSON.stringify(t.questions ?? []), t.parentTaskId ?? null, t.short ?? null],
  );
  await logEvent(db, t.projectId, t.createdBy, 'task.created', { id: rows[0].id, owner: t.ownerAgentId });
  emitChange({ projectId: t.projectId, type: 'task' });
  return rows[0];
}

export async function getTask(db: Db, id: number): Promise<Task | undefined> {
  return (await db.query('SELECT * FROM tasks WHERE id = $1', [id])).rows[0];
}

export async function updateTask(
  db: Db,
  id: number,
  u: { status?: string; progressPct?: number; note?: string },
  agentId: number | null,
): Promise<Task> {
  const { rows } = await db.query(
    `UPDATE tasks SET status = COALESCE($2, status), progress_pct = COALESCE($3, progress_pct),
       last_note = COALESCE($4, last_note), updated_at = now()
     WHERE id = $1 RETURNING *`,
    [id, u.status ?? null, u.progressPct ?? null, u.note ?? null],
  );
  if (!rows[0]) throw new Error(`task ${id} not found`);
  await logEvent(db, rows[0].project_id, agentId, 'task.updated', { id, ...u });
  emitChange({ projectId: rows[0].project_id, type: 'task' });
  return rows[0];
}

export async function listTasks(db: Db, projectId: string, includeClosed = false): Promise<(Task & { owner_name: string | null })[]> {
  return (await db.query(
    `SELECT t.*, a.name AS owner_name FROM tasks t LEFT JOIN agents a ON a.id = t.owner_agent_id
     WHERE t.project_id = $1 AND ($2 OR t.status NOT IN ('done', 'cancelled') OR t.updated_at > now() - interval '2 days')
     ORDER BY t.id`,
    [projectId, includeClosed],
  )).rows;
}

// The unfinished tasks its owner handed out from this one.
export async function openSubtasks(db: Db, t: Task): Promise<{ id: number; owner_name: string | null }[]> {
  return (await db.query(
    `SELECT s.id, a.name AS owner_name FROM tasks s LEFT JOIN agents a ON a.id = s.owner_agent_id
     WHERE s.parent_task_id = $1 AND s.created_by = $2 AND s.status NOT IN ('done', 'cancelled') ORDER BY s.id`,
    [t.id, t.owner_agent_id],
  )).rows;
}

// ---- decisions ---------------------------------------------------------------

export async function insertDecision(
  db: Db,
  d: {
    projectId: string;
    raisedBy: number;
    level: 'director' | 'ceo';
    waitingOn?: number | null;
    kind: 'choice' | 'open' | 'deploy';
    title: string;
    context: string;
    card: object;
    action?: object | null;
    taskId?: number | null;
    defaultDeadline?: Date | null;
  },
  finish?: (id: number) => Promise<object>, // what of the card can only be filled in once it has a number; nobody sees it before
): Promise<Decision> {
  let { rows } = await db.query(
    `INSERT INTO decisions (project_id, raised_by, level, kind, title, context, card, action, task_id, default_deadline, waiting_on)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [d.projectId, d.raisedBy, d.level, d.kind, d.title, d.context, d.card, d.action ?? null, d.taskId ?? null,
      d.defaultDeadline ?? null, d.waitingOn ?? null],
  );
  if (finish) {
    const { id } = rows[0];
    try {
      ({ rows } = await db.query('UPDATE decisions SET card = $2 WHERE id = $1 RETURNING *', [id, await finish(id)]));
    } catch (e) {
      await db.query('DELETE FROM decisions WHERE id = $1', [id]);
      throw e;
    }
  }
  await logEvent(db, d.projectId, d.raisedBy, 'decision.raised', { id: rows[0].id, level: d.level, kind: d.kind });
  emitChange({ projectId: d.projectId, type: 'decision' });
  return rows[0];
}

export async function getDecision(db: Db, id: number): Promise<Decision | undefined> {
  return (await db.query('SELECT * FROM decisions WHERE id = $1', [id])).rows[0];
}

export async function listDecisions(
  db: Db,
  projectId: string,
  filter: { level?: 'director' | 'ceo'; status?: string } = {},
): Promise<(Decision & { raised_by_name: string; waiting_on_name: string | null })[]> {
  return (await db.query(
    `SELECT d.*, a.name AS raised_by_name, w.name AS waiting_on_name
     FROM decisions d JOIN agents a ON a.id = d.raised_by LEFT JOIN agents w ON w.id = d.waiting_on
     WHERE d.project_id = $1 AND ($2::text IS NULL OR d.level = $2) AND ($3::text IS NULL OR d.status = $3)
     ORDER BY d.id DESC LIMIT 100`,
    [projectId, filter.level ?? null, filter.status ?? null],
  )).rows;
}

// Passes a card that waits on an agent on to the next superior (`to`; null = the CEO).
export async function escalateDecision(db: Db, id: number, by: Agent, to: Agent | null, note: string, defaultDeadline: Date | null): Promise<Decision> {
  const { rows } = await db.query(
    `UPDATE decisions SET level = $2, waiting_on = $3, context = context || $4, default_deadline = $5
     WHERE id = $1 AND status = 'open' AND level = 'director' RETURNING *`,
    [id, to ? 'director' : 'ceo', to?.id ?? null, note ? `\n\n**${by.title}意见**：${note}` : '', defaultDeadline],
  );
  if (!rows[0]) throw new Error(`decision ${id} is not an open card that waits on an agent`);
  await logEvent(db, rows[0].project_id, by.id, 'decision.escalated', { id, to: to?.name ?? 'ceo' });
  emitChange({ projectId: rows[0].project_id, type: 'decision' });
  return rows[0];
}

// Records an answer if the decision is still open. Returns undefined when it was already closed.
export async function closeDecision(
  db: Db,
  id: number,
  status: 'answered' | 'defaulted' | 'rework' | 'withdrawn',
  answer: object | null,
  answeredBy: string,
): Promise<Decision | undefined> {
  const { rows } = await db.query(
    `UPDATE decisions SET status = $2, answer = $3, answered_by = $4, answered_at = now()
     WHERE id = $1 AND status = 'open' RETURNING *`,
    [id, status, answer, answeredBy],
  );
  if (rows[0]) {
    await logEvent(db, rows[0].project_id, null, 'decision.closed', { id, status, answeredBy });
    emitChange({ projectId: rows[0].project_id, type: 'decision' });
  }
  return rows[0];
}

export async function overdueDefaultDecisions(db: Db): Promise<Decision[]> {
  return (await db.query(
    `SELECT * FROM decisions WHERE status = 'open' AND level = 'ceo' AND default_deadline < now()`,
  )).rows;
}

// ---- ideas -------------------------------------------------------------------

// `beforeWake` runs once the idea exists and before the director is woken (e.g. to store its attachments).
export async function addIdea(
  db: Db,
  projectId: string,
  text: string,
  beforeWake?: (ideaId: number) => Promise<void>,
): Promise<number> {
  const { rows } = await db.query('INSERT INTO ideas (project_id, text) VALUES ($1, $2) RETURNING id', [projectId, text]);
  await beforeWake?.(rows[0].id);
  await logEvent(db, projectId, null, 'idea.added', { id: rows[0].id });
  const director = await getDirector(db, projectId);
  await requestWake(db, director.id, `idea #${rows[0].id}`);
  emitChange({ projectId, type: 'idea' });
  return rows[0].id;
}

export async function listIdeas(db: Db, projectId: string, onlyNew = false): Promise<any[]> {
  return (await db.query(
    `SELECT i.*, d.status AS card_status FROM ideas i LEFT JOIN decisions d ON d.id = i.decision_id
      WHERE i.project_id = $1 AND i.status <> 'later' AND (NOT $2 OR i.status = 'new') ORDER BY i.id DESC LIMIT 50`,
    [projectId, onlyNew],
  )).rows;
}

// False if there is no such idea in the project, or the CEO has put it away.
export async function triageIdea(
  db: Db,
  projectId: string,
  id: number,
  t: { status: string; note: string; taskId?: number | null; decisionId?: number | null },
  agentId: number,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE ideas SET status = $3, note = $4, task_id = $5, decision_id = $6, triaged_at = now()
      WHERE id = $2 AND project_id = $1 AND status <> 'closed'`,
    [projectId, id, t.status, t.note, t.taskId ?? null, t.decisionId ?? null],
  );
  if (!rowCount) return false;
  await logEvent(db, projectId, agentId, 'idea.triaged', { id, status: t.status });
  emitChange({ projectId, type: 'idea' });
  return true;
}

// The CEO puts an idea away, whatever became of it. The reply stays.
export async function closeIdea(db: Db, projectId: string, id: number): Promise<boolean> {
  const { rowCount } = await db.query(`UPDATE ideas SET status = 'closed' WHERE id = $2 AND project_id = $1`, [projectId, id]);
  if (!rowCount) return false;
  await logEvent(db, projectId, null, 'idea.closed', { id });
  emitChange({ projectId, type: 'idea' });
  return true;
}

export async function ideasWaitingOn(db: Db, decisionId: number): Promise<number[]> {
  return (await db.query(`SELECT id FROM ideas WHERE decision_id = $1 AND status = 'clarify' ORDER BY id`, [decisionId])).rows.map((r) => Number(r.id));
}

// ---- briefings ---------------------------------------------------------------

export async function publishBriefing(
  db: Db,
  projectId: string,
  b: { progressMd: string; openQuestion?: string | null },
): Promise<void> {
  await db.query('INSERT INTO briefings (project_id, progress_md, open_question) VALUES ($1, $2, $3)', [
    projectId,
    b.progressMd,
    b.openQuestion ?? null,
  ]);
  emitChange({ projectId, type: 'briefing' });
}

export async function latestBriefing(db: Db, projectId: string): Promise<any | undefined> {
  return (await db.query('SELECT * FROM briefings WHERE project_id = $1 ORDER BY id DESC LIMIT 1', [projectId])).rows[0];
}

// ---- runs --------------------------------------------------------------------

export async function startRun(db: Db, agentId: number, reasons: string[]): Promise<number> {
  const { rows } = await db.query('INSERT INTO runs (agent_id, reasons, runtime) SELECT id, $2, runtime FROM agents WHERE id = $1 RETURNING id', [agentId, reasons]);
  return rows[0].id;
}

export async function currentRun(db: Db, agentId: number): Promise<number | null> {
  return (await db.query(`SELECT max(id) AS id FROM runs WHERE agent_id = $1 AND status = 'running'`, [agentId])).rows[0].id;
}

export async function finishRun(
  db: Db,
  runId: number,
  r: {
    status: 'ok' | 'error' | 'killed';
    sessionId?: string | null;
    resultText?: string | null;
    error?: string | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    costUsd?: number | null;
    logPath?: string | null;
    contextTokens?: number | null;
    freshSession?: boolean;
  },
): Promise<void> {
  await db.query(
    `UPDATE runs SET status = $2, session_id = $3, result_text = $4, error = $5, input_tokens = $6,
       output_tokens = $7, cost_usd = $8, log_path = $9, context_tokens = $10, fresh_session = $11, finished_at = now()
     WHERE id = $1`,
    [runId, r.status, r.sessionId ?? null, r.resultText ?? null, r.error ?? null, r.inputTokens ?? null,
      r.outputTokens ?? null, r.costUsd ?? null, r.logPath ?? null, r.contextTokens ?? null, r.freshSession ?? false],
  );
}

export async function recentRuns(db: Db, agentId: number, limit = 20): Promise<any[]> {
  return (await db.query('SELECT * FROM runs WHERE agent_id = $1 ORDER BY id DESC LIMIT $2', [agentId, limit])).rows;
}

export async function usageToday(db: Db, projectId: string): Promise<{ runs: number; cost_usd: number }> {
  const { rows } = await db.query(
    `SELECT count(*)::int AS runs, COALESCE(sum(r.cost_usd), 0)::float AS cost_usd
     FROM runs r JOIN agents a ON a.id = r.agent_id
     WHERE a.project_id = $1 AND r.started_at > date_trunc('day', now())`,
    [projectId],
  );
  return rows[0];
}

// ---- notebooks (append-only; see migration 004) ------------------------------------

export type NoteKind = 'fact' | 'convention' | 'pitfall' | 'decision' | 'handoff' | 'note' | 'receipt';

export async function appendNote(
  db: Db,
  n: { agentId: number; kind: NoteKind; text: string; evidence?: string; taskId?: number | null },
): Promise<number> {
  const { rows } = await db.query(
    'INSERT INTO notebook_entries (agent_id, kind, text, evidence, task_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [n.agentId, n.kind, n.text, n.evidence ?? '', n.taskId ?? null],
  );
  return rows[0].id;
}

export async function readNotes(db: Db, agentId: number, opts: { limit?: number; kind?: string } = {}): Promise<any[]> {
  return (await db.query(
    `SELECT id, kind, text, evidence, task_id, created_at, review_status, review_note FROM notebook_entries
     WHERE agent_id = $1 AND ($2::text IS NULL OR kind = $2) ORDER BY id DESC LIMIT $3`,
    [agentId, opts.kind ?? null, opts.limit ?? 30],
  )).rows;
}

export async function latestHandoff(db: Db, agentId: number): Promise<string | null> {
  const { rows } = await db.query(
    `SELECT text FROM notebook_entries WHERE agent_id = $1 AND kind = 'handoff' ORDER BY id DESC LIMIT 1`,
    [agentId],
  );
  return rows[0]?.text ?? null;
}

// Whether the agent's last run ended without a note of where things stand.
export async function leftNoHandoff(db: Db, agentId: number): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT NOT EXISTS (SELECT 1 FROM notebook_entries n WHERE n.agent_id = $1 AND n.kind = 'handoff' AND n.created_at >= r.started_at) AS none
     FROM runs r WHERE r.agent_id = $1 AND r.finished_at IS NOT NULL ORDER BY r.id DESC LIMIT 1`,
    [agentId],
  );
  return Boolean(rows[0]?.none);
}

// Marks the agent's own, not yet submitted entries for review. Returns how many were submitted.
export async function submitNotes(db: Db, agentId: number, ids: number[], reason: string): Promise<number> {
  const { rowCount } = await db.query(
    `UPDATE notebook_entries SET submitted_at = now(), submit_reason = $3, review_status = 'pending'
     WHERE agent_id = $1 AND id = ANY($2) AND submitted_at IS NULL AND kind NOT IN ('handoff', 'receipt')`,
    [agentId, ids, reason],
  );
  return rowCount ?? 0;
}

export async function pendingSubmissions(db: Db, projectId: string): Promise<any[]> {
  return (await db.query(
    `SELECT e.id, a.name AS agent, e.kind, e.text, e.evidence, e.task_id, e.submit_reason, e.submitted_at
     FROM notebook_entries e JOIN agents a ON a.id = e.agent_id
     WHERE a.project_id = $1 AND e.review_status = 'pending' ORDER BY e.id`,
    [projectId],
  )).rows;
}

export async function submissionStats(
  db: Db,
  projectId: string,
): Promise<{ count: number; oldest: Date | null; newest: Date | null }> {
  const { rows } = await db.query(
    `SELECT count(*)::int AS count, min(e.submitted_at) AS oldest, max(e.submitted_at) AS newest
     FROM notebook_entries e JOIN agents a ON a.id = e.agent_id
     WHERE a.project_id = $1 AND e.review_status = 'pending'`,
    [projectId],
  );
  return rows[0];
}

// Records the archivist's verdict and drops a receipt into the submitter's notebook.
export async function reviewNote(
  db: Db,
  projectId: string,
  id: number,
  status: 'accepted' | 'merged' | 'rejected',
  note: string,
): Promise<void> {
  const { rows } = await db.query(
    `UPDATE notebook_entries e SET review_status = $3, review_note = $4, reviewed_at = now()
     FROM agents a WHERE e.id = $1 AND a.id = e.agent_id AND a.project_id = $2 AND e.review_status = 'pending'
     RETURNING e.agent_id`,
    [id, projectId, status, note],
  );
  if (!rows[0]) throw new Error(`条目 #${id} 不是本项目待审的提交`);
  const label = { accepted: '已采纳', merged: '已并入已有条目', rejected: '未采纳' }[status];
  await appendNote(db, { agentId: rows[0].agent_id, kind: 'receipt', text: `条目 #${id} ${label}：${note}` });
  emitChange({ projectId, type: 'memory' });
}

export async function recentReviews(db: Db, projectId: string, limit = 20): Promise<any[]> {
  return (await db.query(
    `SELECT e.id, a.name AS agent, e.kind, e.text, e.review_status, e.review_note, e.reviewed_at
     FROM notebook_entries e JOIN agents a ON a.id = e.agent_id
     WHERE a.project_id = $1 AND e.review_status IN ('accepted', 'merged', 'rejected')
     ORDER BY e.reviewed_at DESC LIMIT $2`,
    [projectId, limit],
  )).rows;
}

export async function setMemoryBase(db: Db, agentId: number, commit: string | null): Promise<void> {
  await db.query('UPDATE agents SET memory_base = $2 WHERE id = $1', [agentId, commit]);
}

export async function lastRunEnd(db: Db, agentId: number): Promise<Date | null> {
  return (await db.query('SELECT max(finished_at) AS at FROM runs WHERE agent_id = $1', [agentId])).rows[0].at;
}

// How big the context of the agent's session was when it last said so.
export async function lastContext(db: Db, agentId: number): Promise<number | null> {
  const { rows } = await db.query('SELECT context_tokens FROM runs WHERE agent_id = $1 AND context_tokens IS NOT NULL ORDER BY id DESC LIMIT 1', [agentId]);
  return rows[0] ? Number(rows[0].context_tokens) : null;
}

// Did the archivist complete a run that began after `since`?
export async function archivistRanSince(db: Db, projectId: string, since: Date): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM runs r JOIN agents a ON a.id = r.agent_id
     WHERE a.project_id = $1 AND a.role = 'archivist' AND r.status = 'ok' AND r.started_at >= $2 LIMIT 1`,
    [projectId, since],
  );
  return rows.length > 0;
}

// Is a run of the archivist going on that began before `since`?
export async function archivistBusySince(db: Db, projectId: string, since: Date): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM runs r JOIN agents a ON a.id = r.agent_id
     WHERE a.project_id = $1 AND a.role = 'archivist' AND r.status = 'running' AND r.started_at < $2 LIMIT 1`,
    [projectId, since],
  );
  return rows.length > 0;
}

export type Event = { id: number; ts: Date; payload: Record<string, any> };

// The latest event of a type, optionally only those whose payload contains `match`.
export async function lastEvent(db: Db, projectId: string, type: string, match: object = {}): Promise<Event | null> {
  const { rows } = await db.query('SELECT id, ts, payload FROM events WHERE project_id = $1 AND type = $2 AND payload @> $3 ORDER BY id DESC LIMIT 1', [projectId, type, match]);
  return rows[0] ?? null;
}

export async function openTaskCount(db: Db, projectId: string): Promise<number> {
  return (await db.query(`SELECT count(*)::int AS n FROM tasks WHERE project_id = $1 AND status NOT IN ('done', 'cancelled')`, [projectId])).rows[0].n;
}

// How often each topic of the shared memory was read, by agents or for their workers.
export async function topicReads(db: Db, projectId: string, days: number): Promise<Map<string, number>> {
  const { rows } = await db.query(
    `SELECT name, count(*)::int AS n FROM events, jsonb_array_elements_text(payload->'names') AS name
     WHERE project_id = $1 AND type = 'memory.read' AND ts > now() - make_interval(days => $2) GROUP BY name`,
    [projectId, days],
  );
  return new Map(rows.map((r) => [r.name, r.n]));
}

export async function setAgentRevisions(db: Db, agentId: number, roleHash: string, memoryRev: string | null, skillsRev: string | null): Promise<void> {
  await db.query('UPDATE agents SET role_hash = $2, memory_rev = $3, skills_rev = $4 WHERE id = $1', [agentId, roleHash, memoryRev, skillsRev]);
}

// Adds to a decision card's context (e.g. a cross-vendor review that finished after the card was raised);
// `insteadOf` is what stood there until now and goes.
export async function appendDecisionContext(db: Db, id: number, text: string, insteadOf = ''): Promise<void> {
  const { rows } = await db.query(`UPDATE decisions SET context = replace(context, $3, '') || $2 WHERE id = $1 RETURNING project_id`, [id, text, insteadOf]);
  if (rows[0]) emitChange({ projectId: rows[0].project_id, type: 'decision' });
}

export async function setRotation(db: Db, agentId: number, rotation: 'last' | 'now' | null): Promise<void> {
  await db.query('UPDATE agents SET rotation = $2 WHERE id = $1', [agentId, rotation]);
}

// The open tasks an agent owns, one line each: what a fresh session needs to pick up its work.
export async function openTasksOf(db: Db, agentId: number): Promise<string[]> {
  const { rows } = await db.query(
    `SELECT id, title, status, progress_pct, last_note FROM tasks WHERE owner_agent_id = $1 AND status NOT IN ('done', 'cancelled') ORDER BY id`,
    [agentId],
  );
  return rows.map((t) => `#${t.id} ${t.title}（${t.status} ${t.progress_pct}%）${t.last_note ? `：${t.last_note.slice(0, 120)}` : ''}`);
}

// What is under way in the whole project: the tasks the main agent has handed out or does itself, its sub agents,
// and the cards that wait for the CEO.
export async function openWorkOf(db: Db, main: Agent): Promise<string[]> {
  const [tasks, workers, cards] = await Promise.all([
    db.query(
      `SELECT t.id, t.title, t.status, t.progress_pct, t.last_note, a.name AS owner FROM tasks t LEFT JOIN agents a ON a.id = t.owner_agent_id
       WHERE t.project_id = $1 AND t.status NOT IN ('done', 'cancelled') AND (t.created_by = $2 OR t.created_by IS NULL OR t.owner_agent_id = $2) ORDER BY t.id`,
      [main.project_id, main.id],
    ),
    db.query(`SELECT id, title, status, task_id FROM workers WHERE lead_id = $1 AND (status IN ('queued', 'running') OR (status = 'done' AND branch IS NOT NULL AND result->>'merged' IS NULL AND finished_at > now() - interval '3 days')) ORDER BY id`, [main.id]),
    db.query(`SELECT id, title FROM decisions WHERE project_id = $1 AND level = 'ceo' AND status = 'open' ORDER BY id`, [main.project_id]),
  ]);
  return [
    ...tasks.rows.map((t) => `#${t.id} ${t.title}（${t.owner === main.name ? '你自己' : (t.owner ?? 'CEO')}，${t.status} ${t.progress_pct}%）${t.last_note ? `：${t.last_note.slice(0, 120)}` : ''}`),
    ...workers.rows.map((w) => `子 agent #${w.id} ${w.title}（${w.status === 'done' ? '做完了，还没合并或丢弃' : w.status}${w.task_id ? `，属于 #${w.task_id}` : ''}）`),
    ...cards.rows.map((c) => `决策卡 #${c.id} ${c.title}（等 CEO 答复）`),
  ];
}
