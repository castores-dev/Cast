import { attachmentsOf } from './attachments.ts';
import type { Db } from './db/pool.ts';
import type { Task } from './store.ts';
import type { Happened } from './talk.ts';

// What has happened in a project between the CEO and the team: the conversation (what was said on both sides, and the
// decisions), the index of all decisions beside it, and the reports and tasks of earlier days.

const FIRST_PAGE = 40;
const ONLY_FILES = /^（见附件：.*）$/s; // what is stored for a message that is nothing but files (server.ts)
const MAX_PAGE = 1000; // going back to an old decision brings everything since

// Everything in order of time. `part` keeps what falls on the same moment in a fixed order.
const MOMENTS = `
  SELECT 1 AS part, id, created_at AS at FROM ideas WHERE project_id = $1 AND status <> 'later'
  UNION ALL SELECT 2, id, triaged_at FROM ideas WHERE project_id = $1 AND triaged_at IS NOT NULL
  UNION ALL SELECT 3, id, answered_at FROM decisions WHERE project_id = $1 AND level = 'ceo' AND status <> 'open'
  UNION ALL SELECT 4, id, created_at FROM talk WHERE project_id = $1`;

type About = { id: number; title: string; short: string | null };
export type FeedItem = { key: string; at: Date } & (
  | { kind: 'idea'; id: number; text: string; status: string; files: { id: number; name: string; mime: string }[] }
  | { kind: 'reply'; id: number; status: string; note: string; task: About | null; decision: number | null }
  | { kind: 'decision'; decision: Past }
  // `waits`: the main agent has not read it yet
  | { kind: 'talk'; id: number; who: 'ceo' | 'agent' | 'system'; text: string; files: { id: number; name: string; mime: string }[]; task: About | null; happened: Happened | null; waits: boolean }
);
// A decision that has been taken, with all there was to choose from.
export type Past = {
  id: number; title: string; kind: string; status: string; context: string; card: any; answer: any;
  raised_by: number; default_deadline: Date | null; answered_at: Date;
};
const PAST = 'id, title, kind, status, context, card, answer, raised_by, default_deadline, answered_at';

// One page of the conversation, the oldest first. `before`: the `older` of the page after it. `decision`: go back as far as this one.
export async function feed(
  db: Db,
  projectId: string,
  opts: { before?: string; decision?: number } = {},
): Promise<{ items: FeedItem[]; older: string | null }> {
  const [at, part, id] = /^([^|]+)\|(\d)\|(\d+)$/.exec(opts.before ?? '')?.slice(1) ?? [null, null, null];
  const limit = opts.decision ? MAX_PAGE : FIRST_PAGE;
  const { rows } = await db.query(
    `SELECT part, id, at, at::text AS exact FROM (${MOMENTS}) m
     WHERE ($2::timestamptz IS NULL OR (at, part, id) < ($2::timestamptz, $3::int, $4::bigint))
       AND ($5::bigint IS NULL OR at >= (SELECT answered_at FROM decisions WHERE id = $5 AND project_id = $1))
     ORDER BY at DESC, part DESC, id DESC LIMIT $6`,
    [projectId, at, part, id, opts.decision ?? null, limit + 1],
  );
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  // going back to a decision ends at that decision, and there is most likely more before it
  const older = last && (more || opts.decision) ? `${last.exact}|${last.part}|${last.id}` : null;

  const ids = (...parts: number[]) => page.filter((r) => parts.includes(r.part)).map((r) => r.id);
  const [ideas, files, decisions, said, sent] = await Promise.all([
    db.query(
      `SELECT i.id, i.text, i.status, i.note, i.decision_id, i.task_id, t.title AS task_title, t.short
       FROM ideas i LEFT JOIN tasks t ON t.id = i.task_id WHERE i.id = ANY($1)`,
      [ids(1, 2)],
    ),
    attachmentsOf(db, 'idea', ids(1)),
    db.query(`SELECT ${PAST} FROM decisions WHERE id = ANY($1)`, [ids(3)]),
    db.query('SELECT s.*, t.title AS task_title, t.short FROM talk s LEFT JOIN tasks t ON t.id = s.task_id WHERE s.id = ANY($1)', [ids(4)]),
    attachmentsOf(db, 'talk', ids(4)),
  ]);
  const byId = (r: { rows: any[] }) => new Map(r.rows.map((x) => [x.id, x]));
  const [idea, decision, talk] = [ideas, decisions, said].map(byId);
  const shown = (list: any[] = []) => list.map((f) => ({ id: f.id, name: f.filename, mime: f.mime }));
  const items = page.reverse().flatMap((r): FeedItem[] => {
    const base = { key: `${r.part}-${r.id}`, at: r.at };
    const i = idea.get(r.id);
    if (r.part === 1) {
      const its = shown(files.get(i.id));
      return [{ ...base, kind: 'idea', id: i.id, text: its.length && ONLY_FILES.test(i.text) ? '' : i.text, status: i.status, files: its }];
    }
    if (r.part === 2) return [{ ...base, kind: 'reply', id: i.id, status: i.status, note: i.note, task: i.task_id && { id: i.task_id, title: i.task_title, short: i.short }, decision: i.decision_id }];
    if (r.part === 3) return [{ ...base, kind: 'decision', decision: withoutPaths(decision.get(r.id)) }];
    const s = talk.get(r.id);
    return [{ ...base, kind: 'talk', id: s.id, who: s.who, text: s.text, files: shown(sent.get(s.id)), task: s.task_id && { id: s.task_id, title: s.task_title, short: s.short }, happened: s.payload, waits: s.who === 'ceo' && !s.seen_at }];
  });
  return { items, older };
}

// The reports of the main agent and the tasks that are over, the latest first, for whoever looks further back. `before`: the id
// of the last one that is known.
const PAST_PAGE = 30;
export async function reports(db: Db, projectId: string, before?: number): Promise<{ list: { id: number; at: Date; text: string; question: string | null }[]; more: boolean }> {
  const { rows } = await db.query(
    `SELECT id, created_at AS at, progress_md AS text, NULLIF(open_question, '') AS question FROM briefings
     WHERE project_id = $1 AND ($2::bigint IS NULL OR id < $2) ORDER BY id DESC LIMIT $3`,
    [projectId, before ?? null, PAST_PAGE + 1],
  );
  return { list: rows.slice(0, PAST_PAGE), more: rows.length > PAST_PAGE };
}
// `until`: everything since this one was closed, however much that is.
export async function pastTasks(db: Db, projectId: string, opts: { before?: number; until?: number } = {}): Promise<{ list: Task[]; more: boolean }> {
  const limit = opts.until ? MAX_PAGE : PAST_PAGE;
  const { rows } = await db.query(
    `SELECT t.*, a.name AS owner_name FROM tasks t LEFT JOIN agents a ON a.id = t.owner_agent_id
     WHERE t.project_id = $1 AND t.status IN ('done', 'cancelled')
       AND ($2::bigint IS NULL OR (t.updated_at, t.id) < (SELECT updated_at, id FROM tasks WHERE id = $2))
       AND ($3::bigint IS NULL OR t.updated_at >= (SELECT updated_at FROM tasks WHERE id = $3 AND project_id = $1))
     ORDER BY t.updated_at DESC, t.id DESC LIMIT $4`,
    [projectId, opts.before ?? null, opts.until ?? null, limit + 1],
  );
  return { list: rows.slice(0, limit), more: rows.length > limit || Boolean(opts.until) };
}

// where a file lies on this machine is nothing the page needs
function withoutPaths(d: Past): Past {
  return d.answer?.files ? { ...d, answer: { ...d.answer, files: d.answer.files.map(({ id, name }: any) => ({ id, name })) } } : d;
}

export type IndexEntry = { id: number; title: string; kind: string; status: string; at: Date; question: string; answer: string };
const INDEX_PAGE = 60;

// The index of all decisions, the latest first. `q` looks through everything that can be read on the card and in the answer.
export async function decisionIndex(db: Db, projectId: string, opts: { q?: string; before?: number } = {}): Promise<{ entries: IndexEntry[]; more: boolean }> {
  const q = opts.q?.trim() ? `%${opts.q.trim().replace(/[\\%_]/g, '\\$&')}%` : null;
  const { rows } = await db.query(
    `SELECT ${PAST} FROM decisions d
     WHERE project_id = $1 AND level = 'ceo' AND status <> 'open'
       AND ($2::text IS NULL OR title ILIKE $2 OR context ILIKE $2 OR EXISTS (
         SELECT 1 FROM jsonb_path_query(jsonb_build_array(card, answer), '$.**') v WHERE jsonb_typeof(v) = 'string' AND v #>> '{}' ILIKE $2))
       AND ($3::bigint IS NULL OR (answered_at, id) < (SELECT answered_at, id FROM decisions WHERE id = $3))
     ORDER BY answered_at DESC, id DESC LIMIT $4`,
    [projectId, q, opts.before ?? null, INDEX_PAGE + 1],
  );
  const entries = rows.slice(0, INDEX_PAGE).map((d: Past) => ({
    id: d.id, title: d.title, kind: d.kind, status: d.status, at: d.answered_at, question: d.card.question ?? d.card.questions?.[0]?.question ?? d.title, answer: chosen(d),
  }));
  return { entries, more: rows.length > INDEX_PAGE };
}

// What was decided, in as few words as the card has for it.
export function chosen({ card, answer }: Pick<Past, 'card' | 'answer'>): string {
  if (!answer) return '';
  if (answer.rework !== undefined) return answer.rework;
  if (answer.text !== undefined) return answer.text;
  return (card.questions ?? [])
    .map((q: any) => {
      const got = answer.answers?.[q.id];
      return q.options.find((o: any) => o.id === got?.option)?.label ?? got?.other ?? '';
    })
    .filter(Boolean)
    .join(' · ');
}

// Every project at a glance, for the list of them: what waits for the CEO and how many are at work.
export async function overview(db: Db): Promise<{ id: string; name: string; paused: boolean; archived: boolean; waiting: number; running: number }[]> {
  return (await db.query(
    `SELECT p.id, p.name, p.paused, p.archived_at IS NOT NULL AS archived,
       (SELECT count(*)::int FROM decisions d WHERE d.project_id = p.id AND d.level = 'ceo' AND d.status = 'open') AS waiting,
       ((SELECT count(*) FROM agents a WHERE a.project_id = p.id AND a.status = 'running')
         + (SELECT count(*) FROM workers w WHERE w.project_id = p.id AND w.status = 'running'))::int AS running
     FROM projects p ORDER BY p.created_at`,
  )).rows;
}
