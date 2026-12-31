import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db/pool.ts';
import { paths } from './project.ts';

// What a run is doing right now, read from its log while it grows: its last step, and how far it is with the
// plan it made for itself, if it made one. The kinds of steps are those of the Agent Client Protocol, so that
// the page never has to know whose command line tool is at work.

export type StepKind = 'read' | 'edit' | 'search' | 'execute' | 'fetch' | 'team' | 'write' | 'other';
export type Step = { kind: StepKind; what: string };
export type Now = { step: Step | null; plan: { done: number; total: number } | null };

const MAX_WHAT = 80;
const short = (v: unknown): string => {
  const line = String(v ?? '').trim().split('\n')[0];
  return line.length > MAX_WHAT ? `${line.slice(0, MAX_WHAT - 1)}…` : line;
};
const fileName = (path: unknown): string => short(String(path ?? '').split(/[\\/]/).pop());
const planOf = (items: unknown, isDone: (x: any) => boolean): Now['plan'] =>
  Array.isArray(items) && items.length ? { done: items.filter(isDone).length, total: items.length } : null;

// A tool call by the name its vendor gives the tool; `input` is what it was called with.
function callOf(name: string, input: any): Step {
  const own = /^mcp__coord__(\w+)$/.exec(name);
  if (own) return { kind: 'team', what: own[1] };
  const file = input?.file_path ?? input?.notebook_path ?? input?.path;
  if (/^(read|view)/i.test(name)) return { kind: 'read', what: fileName(file) };
  if (/edit|write|patch/i.test(name)) return { kind: 'edit', what: fileName(file) };
  if (/^web|fetch/i.test(name)) return { kind: 'fetch', what: short(input?.query ?? input?.url) };
  if (/^(grep|glob|search|ls)/i.test(name)) return { kind: 'search', what: short(input?.pattern ?? input?.query ?? file) };
  if (/^(bash|shell|exec|powershell)/i.test(name)) return { kind: 'execute', what: short(input?.command) };
  return { kind: 'other', what: short(name) };
}

// One line of a log: updates of the Agent Client Protocol (acp.ts), Claude Code's stream-json or Codex's --json
// events. Nothing for a line that says none of them.
const ACP_KINDS: Record<string, StepKind> = { read: 'read', edit: 'edit', delete: 'edit', move: 'edit', search: 'search', execute: 'execute', fetch: 'fetch', team: 'team' };
function readAcp(u: any): Partial<Now> {
  if (u.sessionUpdate === 'agent_message') return { step: { kind: 'write', what: '' } };
  if (u.sessionUpdate === 'plan') return { plan: planOf(u.entries, (x) => x.status === 'completed') };
  if (!['tool_call', 'tool_call_update'].includes(u.sessionUpdate) || !(u.title || u.locations?.length || u.rawInput)) return {};
  const kind = ACP_KINDS[u.kind] ?? 'other';
  const path = u.locations?.at?.(-1)?.path;
  const what = kind === 'execute' ? short(u.rawInput?.command ?? u.title) : ['read', 'edit'].includes(kind) && path ? fileName(path) : short(u.title ?? path);
  return { step: { kind, what } };
}
function readEvent(ev: any): Partial<Now> {
  if (ev?.type === 'acp') return readAcp(ev);
  if (ev?.type === 'assistant') {
    const out: Partial<Now> = {};
    for (const c of ev.message?.content ?? []) {
      if (c.type === 'text' && c.text?.trim()) out.step = { kind: 'write', what: '' };
      if (c.type !== 'tool_use') continue;
      if (c.name === 'TodoWrite') out.plan = planOf(c.input?.todos, (x) => x.status === 'completed');
      else out.step = callOf(String(c.name), c.input);
    }
    return out;
  }
  if (ev?.type !== 'item.started' && ev?.type !== 'item.updated' && ev?.type !== 'item.completed') return {};
  const it = ev.item ?? {};
  if (it.type === 'todo_list') return { plan: planOf(it.items, (x) => x.completed) };
  if (it.type === 'command_execution') return { step: { kind: 'execute', what: short(it.command) } };
  if (it.type === 'file_change') return { step: { kind: 'edit', what: fileName(it.changes?.at?.(-1)?.path) } };
  if (it.type === 'web_search') return { step: { kind: 'fetch', what: short(it.query) } };
  if (it.type === 'mcp_tool_call') return { step: it.server === 'coord' ? { kind: 'team', what: short(it.tool) } : { kind: 'other', what: short(it.tool) } };
  if (it.type === 'agent_message') return { step: { kind: 'write', what: '' } };
  return {};
}

// The page asks every few seconds and a log can grow to megabytes: only what is new since the last time is read.
type Reader = { at: number; now: Now; asked: number };
const readers = new Map<string, Reader>();
const FORGET_MS = 10 * 60_000;

export function nowIn(file: string): Now {
  const r = readers.get(file) ?? { at: 0, now: { step: null, plan: null }, asked: 0 };
  let fd: number;
  try {
    if (statSync(file).size < r.at) Object.assign(r, { at: 0, now: { step: null, plan: null } }); // started over
    fd = openSync(file, 'r');
  } catch {
    return r.now; // not written yet
  }
  try {
    const size = statSync(file).size;
    const buf = Buffer.alloc(size - r.at);
    const got = buf.subarray(0, readSync(fd, buf, 0, buf.length, r.at));
    const end = got.lastIndexOf(10) + 1; // a line that is still being written waits for the next time
    for (const line of got.subarray(0, end).toString('utf8').split('\n')) {
      if (!line) continue;
      try {
        r.now = { ...r.now, ...readEvent(JSON.parse(line)) };
      } catch {
        // not an event
      }
    }
    r.at += end;
  } finally {
    closeSync(fd);
  }
  r.asked = Date.now();
  readers.set(file, r);
  for (const [k, v] of readers) if (r.asked - v.asked > FORGET_MS) readers.delete(k);
  return r.now;
}

export type Running = { agents: Record<number, Now & { since: Date }>; workers: Record<number, Now & { since: Date }> };

export async function runningNow(db: Db, projectId: string): Promise<Running> {
  const [runs, workers] = await Promise.all([
    db.query(
      `SELECT r.id, r.agent_id, a.name, r.started_at FROM runs r JOIN agents a ON a.id = r.agent_id
       WHERE a.project_id = $1 AND r.status = 'running' ORDER BY r.id`,
      [projectId],
    ),
    db.query(`SELECT id, log_path, started_at FROM workers WHERE project_id = $1 AND status = 'running'`, [projectId]),
  ]);
  const dir = paths(projectId).runs;
  return {
    agents: Object.fromEntries(runs.rows.map((r) => [r.agent_id, { ...nowIn(join(dir, `${r.id}-${r.name}.jsonl`)), since: r.started_at }])),
    workers: Object.fromEntries(workers.rows.map((w) => [w.id, { ...(w.log_path ? nowIn(w.log_path) : { step: null, plan: null }), since: w.started_at }])),
  };
}
