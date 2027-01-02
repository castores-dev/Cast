import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { emitChange } from './bus.ts';
import type { Db } from './db/pool.ts';
import { OWN_SKILLS, type Answer } from './decisions.ts';
import { wordsFor } from './language.ts';
import { currentOrg } from './project.ts';
import { specOf } from './runtimes/catalog.ts';
import { hadIn, type OwnSkill } from './runtimes/own-skills.ts';
import { logFile, readLog } from './log-store.ts';
import { against, trialOf, type Trial } from './skill-tally.ts';
import { activeProjects, closeDecision, getDirector, insertDecision, logEvent, type Decision } from './store.ts';
import { listSubscriptions, vendorOf } from './subscriptions.ts';
import { stepsIn, type LogStep } from './task-log.ts';

// The skills that the command line tools bring along. A vendor has a reason to put one in, so all of them are on. One
// goes only for a single project, and Cast suggests that only once three things are known: agents of the project had it
// in many turns and none has opened it, or finished tasks came out just as well without it (skill-trials.ts); and a
// session does get smaller without it (skill-weight.ts). And not before the project has been worked on for a week with
// it: what is done on the first day says little about where the product goes. The user decides, and can have it back at
// any time.

export const WINDOW_DAYS = 30; // what is looked at, and how long an answer of the user counts
export const ENOUGH_TURNS = 100; // in which it was there
export const SETTLED_DAYS = 7; // from the first of them to the latest: a project that is left alone gets no older
const DAY = 86_400_000;

// 'anthropic-skills:docs' and 'docs' are the same one: tools leave out what stands before the colon where it is clear
const short = (name: string) => name.slice(name.lastIndexOf(':') + 1);
export const isSame = (a: string, b: string) => a === b || ((!a.includes(':') || !b.includes(':')) && short(a) === short(b));

// What a subscription has, as its tool has just said.
export async function noteOwn(db: Db, subscription: string, list: OwnSkill[]): Promise<void> {
  const vendor = vendorOf(subscription);
  for (const s of list)
    await db.query(
      `INSERT INTO own_skills AS o (vendor, name, description, origin, path, tokens) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (vendor, name) DO UPDATE SET description = excluded.description, origin = excluded.origin, path = excluded.path, tokens = excluded.tokens,
         frees = CASE WHEN o.description = excluded.description THEN o.frees END`,
      [vendor, s.name, s.description, s.origin, s.path, s.tokens ?? null],
    );
  await db.query('INSERT INTO own_skill_looks (subscription, names) VALUES ($1, $2) ON CONFLICT (subscription) DO UPDATE SET names = excluded.names, at = now()', [subscription, list.map((s) => s.name)]);
  emitChange({ projectId: '*', type: 'skill' });
}

export const lastLook = async (db: Db, subscription: string): Promise<string[]> => (await db.query('SELECT names FROM own_skill_looks WHERE subscription = $1', [subscription])).rows[0]?.names ?? [];

export type Unneeded = { project: string; why: 'idle' | 'same' | 'worse' };
export type OwnOne = {
  name: string; description: string; origin: OwnSkill['origin']; path: string | null;
  tokens: number | null; // that naming it takes in every session
  frees: number | null; // that a session was seen to save without it; negative: it gets larger
  uses: { project: string; n: number; recent: number }[]; // recent: in the last WINDOW_DAYS
  turns: { project: string; n: number }[]; // in which it was there, in that time
  last: Date | null;
  off: string[]; // projects that do without it
  trials: (Trial & { project: string })[];
  idle: Unneeded[]; // projects in which it has made no difference
  unneeded: Unneeded[]; // the same, once it is known that switching it off saves something
};
export type OwnSet = { vendor: string; label: string; at: Date; projects: { id: string; turns: number }[]; skills: OwnOne[] };

const TURNS = `SELECT t.* FROM skill_turns t LEFT JOIN runs r ON r.id = t.run_id LEFT JOIN agents a ON a.id = r.agent_id WHERE a.role IS DISTINCT FROM 'archivist'`;

// By tool: what it brings along, and what has been seen of that in each project.
export async function ownSkills(db: Db, now = new Date()): Promise<OwnSet[]> {
  const from = new Date(now.getTime() - WINDOW_DAYS * DAY);
  const [looks, all, uses, choices, turns, trials, projects] = await Promise.all([
    db.query('SELECT * FROM own_skill_looks'),
    db.query('SELECT * FROM own_skills ORDER BY name'),
    db.query('SELECT vendor, name, project_id AS project, count(*)::int AS n, count(*) FILTER (WHERE at > $1)::int AS recent, max(at) AS last FROM own_skill_uses GROUP BY 1, 2, 3 ORDER BY n DESC', [from]),
    db.query('SELECT * FROM own_skill_choices'),
    db.query(`SELECT project_id AS project, runtime, names, count(*)::int AS n, min(at) AS first, max(at) AS last FROM (${TURNS}) t WHERE at > $1 GROUP BY 1, 2, 3`, [from]),
    db.query(`SELECT DISTINCT ON (vendor, name, project_id) * FROM skill_trials WHERE name IS NOT NULL AND status <> 'dropped' ORDER BY vendor, name, project_id, id DESC`),
    activeProjects(db),
  ]);
  const connected = listSubscriptions();
  const vendors = [...new Set(connected.map((s) => s.vendor))];
  return vendors.flatMap((vendor) => {
    const seen = looks.rows.filter((l) => connected.some((s) => s.id === l.subscription && s.vendor === vendor));
    if (!seen.length) return [];
    const there = new Set(seen.flatMap((l) => l.names));
    const its = turns.rows.filter((t) => vendorOf(t.runtime) === vendor);
    const withIt = (project: string, name?: string) => its.filter((t) => t.project === project && (name === undefined || t.names.some((x: string) => isSame(x, name))));
    const count = (project: string, name?: string) => withIt(project, name).reduce((n, t) => n + t.n, 0);
    const settled = (project: string, name: string) => {
      const turns = withIt(project, name);
      return turns.length > 0 && Math.max(...turns.map((t) => +t.last)) - Math.min(...turns.map((t) => +t.first)) >= SETTLED_DAYS * DAY;
    };
    const skills = all.rows.filter((s) => s.vendor === vendor && there.has(s.name)).map((s): OwnOne => {
      const mine = (x: { vendor: string; name: string }) => x.vendor === vendor && x.name === s.name;
      const used = uses.rows.filter(mine);
      const said = choices.rows.filter(mine);
      const off = said.filter((c) => c.off).map((c) => c.project_id);
      const had = projects.map((p) => ({ project: p.id, n: count(p.id, s.name) }));
      const tried = trials.rows.filter(mine).map((r) => ({ ...trialOf(r), project: String(r.project_id) }));
      const idle = had.flatMap(({ project, n }): Unneeded[] => {
        if (off.includes(project) || said.some((c) => c.project_id === project && c.at > from) || !settled(project, s.name)) return [];
        const why = n >= ENOUGH_TURNS && !used.some((u) => u.project === project && u.recent) ? 'idle' : against(tried.find((t) => t.project === project));
        return why ? [{ project, why }] : [];
      });
      return {
        name: s.name, description: s.description, origin: s.origin, path: s.path, tokens: s.tokens, frees: s.frees, off, turns: had, trials: tried,
        idle, unneeded: s.frees > 0 ? idle : [],
        uses: used.map(({ project, n, recent }) => ({ project, n, recent })), last: used.reduce<Date | null>((d, u) => (!d || u.last > d ? u.last : d), null),
      };
    });
    return [{ vendor, label: specOf(vendor).label, at: seen.reduce((d: Date, l) => (l.at > d ? l.at : d), seen[0].at), projects: projects.map((p) => ({ id: p.id, turns: count(p.id) })), skills }];
  });
}

// Its instructions, where the tool keeps them in a file.
export async function readOwn(db: Db, vendor: string, name: string): Promise<{ text: string | null }> {
  const { rows: [s] } = await db.query('SELECT path FROM own_skills WHERE vendor = $1 AND name = $2', [vendor, name]);
  return { text: s?.path ? await readFile(s.path, 'utf8').catch(() => null) : null };
}

export async function chooseOwn(db: Db, project: string, vendor: string, names: string[], off: boolean): Promise<void> {
  const { rows } = await db.query(
    `INSERT INTO own_skill_choices (project_id, vendor, name, off) SELECT $1, vendor, name, $4 FROM own_skills WHERE vendor = $2 AND name = ANY($3)
     ON CONFLICT (project_id, vendor, name) DO UPDATE SET off = excluded.off, at = now() RETURNING name`,
    [project, vendor, names, off],
  );
  if (rows.length) await logEvent(db, project, null, 'skill.own', { vendor, names: rows.map((r) => r.name), off });
  emitChange({ projectId: '*', type: 'skill' });
}

// What a run of this subscription does without: what the project does, and whatever goes by the name of one of the
// user's skills (`mine`), which counts instead.
export async function offFor(db: Db, project: string, subscription: string, mine: string[]): Promise<string[]> {
  const { rows } = await db.query(
    'SELECT s.name, COALESCE(c.off, false) AS off FROM own_skills s LEFT JOIN own_skill_choices c ON c.vendor = s.vendor AND c.name = s.name AND c.project_id = $2 WHERE s.vendor = $1 ORDER BY s.name',
    [vendorOf(subscription), project],
  );
  return rows.filter((s) => s.off || mine.includes(short(s.name))).map((s) => s.name);
}

// Those that a turn has opened: with the tool made for it, or by reading what is in its folder.
export function ownOpened(steps: LogStep[], all: { name: string; path: string | null }[]): string[] {
  const called = steps.filter((s) => s.name === 'Skill').map((s) => /^skill: (.+)$/m.exec(s.asked)?.[1].trim()).filter((x) => x !== undefined);
  const slashes = (s: string) => s.replaceAll('\\', '/');
  const read = steps.flatMap((s) => s.touches).map(slashes);
  return all.filter((s) => called.some((c) => isSame(c, s.name)) || (s.path !== null && read.some((t) => t.includes(`${dirname(slashes(s.path!))}/`)))).map((s) => s.name);
}
export type Turn = { kind: 'run' | 'worker'; id: number; projectId: string; runtime: string; model: string | null };
// What a turn had and what it opened. `had`: for a tool that does not write into its log what it has.
export async function noteOwnUses(db: Db, r: Turn, log: string, steps: LogStep[], had: string[] = []): Promise<void> {
  const vendor = vendorOf(r.runtime);
  const began = `(SELECT started_at FROM ${r.kind}s WHERE id = $1)`;
  await db.query(`INSERT INTO skill_turns (${r.kind}_id, project_id, runtime, model, names, at) VALUES ($1, $2, $3, $4, $5, coalesce(${began}, now())) ON CONFLICT DO NOTHING`, [r.id, r.projectId, r.runtime, r.model, hadIn(log) ?? had]);
  const { rows } = await db.query('SELECT name, path FROM own_skills WHERE vendor = $1', [vendor]);
  const opened = ownOpened(steps, rows);
  if (!opened.length) return;
  await db.query(
    `INSERT INTO own_skill_uses (${r.kind}_id, project_id, vendor, runtime, model, name, at) SELECT $1::bigint, $2, $3, $4, $5, unnest($6::text[]), coalesce(${began}, now()) ON CONFLICT DO NOTHING`,
    [r.id, r.projectId, vendor, r.runtime, r.model, opened],
  );
  emitChange({ projectId: '*', type: 'skill' });
}

// The turns before anybody counted: their logs say it as well.
export async function catchUpOnTurns(db: Db): Promise<void> {
  if (!(await db.query('SELECT 1 FROM own_skill_looks LIMIT 1')).rowCount) return; // nothing is known yet that could be found
  const { rows } = await db.query(
    `SELECT t.* FROM (
       SELECT 'run' AS kind, r.id, a.project_id, a.name AS agent, COALESCE(r.runtime, a.runtime) AS runtime, r.started_at FROM runs r JOIN agents a ON a.id = r.agent_id WHERE r.finished_at IS NOT NULL
       UNION ALL SELECT 'worker', id, project_id, NULL, runtime, started_at FROM workers WHERE finished_at IS NOT NULL AND started_at IS NOT NULL) t
      WHERE t.started_at > now() - $1 * interval '1 day' AND t.runtime IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM skill_turns s WHERE (t.kind = 'run' AND s.run_id = t.id) OR (t.kind = 'worker' AND s.worker_id = t.id)) ORDER BY t.started_at DESC`,
    [WINDOW_DAYS],
  );
  for (const r of rows) {
    const log = (await readLog(logFile(r.project_id, r.kind, Number(r.id), r.agent)).catch(() => null)) ?? '';
    const model = /"subtype":"init"[^\n]*?"model":"([^"]+)"/.exec(log)?.[1] ?? null;
    await noteOwnUses(db, { kind: r.kind, id: Number(r.id), projectId: r.project_id, runtime: r.runtime, model }, log, stepsIn(log));
  }
}

type Action = { type: string; vendor: string; names: string[] };
const openCards = async (db: Db): Promise<Decision[]> => (await db.query(`SELECT * FROM decisions WHERE status = 'open' AND action->>'type' = $1`, [OWN_SKILLS])).rows;

type Words = ReturnType<typeof wordsFor>;
const whyIn = (s: OwnOne, project: string) => s.unneeded.find((u) => u.project === project)!.why;
function unopened(words: Words, label: string, project: string, list: OwnOne[]): string {
  const these = list.filter((s) => whyIn(s, project) === 'idle');
  const turns = Math.min(...these.map((s) => s.turns.find((t) => t.project === project)!.n));
  return these.length ? `${words(
    `In the last ${WINDOW_DAYS} days ${label} had these in at least ${turns} turns here, and no agent has opened any:`,
    `最近 ${WINDOW_DAYS} 天，${label} 在这里至少有 ${turns} 轮运行带着这些，没有 agent 打开过：`,
  )}\n\n${these.map((s) => `- ${s.name}`).join('\n')}` : '';
}
function noBetter(words: Words, project: string, list: OwnOne[]): string {
  const these = list.filter((s) => whyIn(s, project) !== 'idle');
  const line = ({ name, trials }: OwnOne) => {
    const { better, same, worse } = trials.find((t) => t.project === project)!.tally;
    return `- ${name}${words(`: better ${better}, the same ${same}, worse ${worse}`, `：更好 ${better}，一样 ${same}，更差 ${worse}`)}`;
  };
  return these.length ? `${words('Finished tasks were done again, with these and without. With them it came out:', '用已完成的任务各做了两遍，带着这些的结果：')}\n\n${these.map(line).join('\n')}` : '';
}

// One card for a project and a tool, whatever the number of skills; it goes when none of them is left on it.
export async function askAboutOwn(db: Db, now = new Date()): Promise<void> {
  const sets = await ownSkills(db, now);
  const idle = (project: string, vendor: string) => sets.find((s) => s.vendor === vendor)?.skills.filter((s) => s.unneeded.some((u) => u.project === project)) ?? [];
  for (const d of await openCards(db)) {
    const { vendor, names } = d.action as Action;
    if (!idle(d.project_id, vendor).some((s) => names.includes(s.name))) await closeDecision(db, d.id, 'withdrawn', null, 'cast');
  }
  for (const { vendor, label, projects } of sets)
    for (const { id: project } of projects) {
      const list = idle(project, vendor);
      if (!list.length) continue;
      const { rowCount } = await db.query(`SELECT 1 FROM decisions WHERE project_id = $1 AND action->>'type' = $2 AND action->>'vendor' = $3 AND (status = 'open' OR created_at > $4)`, [project, OWN_SKILLS, vendor, new Date(now.getTime() - WINDOW_DAYS * DAY)]);
      if (rowCount) continue;
      const words = wordsFor(currentOrg(project).language);
      const names = list.map((s) => s.name);
      const freed = list.reduce((n, s) => n + s.frees!, 0).toLocaleString('en-US');
      await insertDecision(db, {
        projectId: project,
        raisedBy: (await getDirector(db, project)).id,
        level: 'ceo',
        kind: 'choice',
        title: words(`Switch off ${names.length} skills of ${label} here?`, `在这个项目停用 ${label} 自带的 ${names.length} 个 skill 吗`),
        context: [unopened(words, label, project, list), noBetter(words, project, list), words(`Without them every new session is about ${freed} tokens smaller, as measured.`, `停用后，每个新会话少占约 ${freed} token 上下文（实测）。`)].filter(Boolean).join('\n\n'),
        card: {
          questions: [{
            id: 'Q1',
            question: words('Switch them off for this project?', '在这个项目停用吗？'),
            options: [
              { id: 'A', label: words('Switch off', '停用'), pros: [words('Agents have less to weigh; other projects keep them', 'agent 少一些要权衡的；别的项目不受影响')], cons: [words('Agents here no longer get them. They can be switched on again in the settings', '这里的 agent 看不到它们；可以在设置里重新启用')] },
              { id: 'B', label: words('Keep', '保留'), pros: [words('Nothing changes', '一切照旧')], cons: [words('They go on taking up context', '继续占用上下文')] },
            ],
            recommendation: 'A',
            confidence: 'medium',
          }],
        },
        action: { type: OWN_SKILLS, vendor, names },
      });
    }
}

// What the user has said on such a card.
export async function answeredAboutOwn(db: Db, d: Decision, a: Answer): Promise<void> {
  const { type, vendor, names } = (d.action ?? {}) as Partial<Action>;
  const said = a.answers?.Q1?.option;
  if (type === OWN_SKILLS && said) await chooseOwn(db, d.project_id, vendor!, names!, said === 'A');
}
