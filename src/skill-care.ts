import type { Db } from './db/pool.ts';
import { SKILL, type Answer } from './decisions.ts';
import { wordsFor } from './language.ts';
import { currentOrg } from './project.ts';
import { against, trialOf, type Trial } from './skill-tally.ts';
import { keepSkill, liveSkills, removeSkill, type Skill } from './skills.ts';
import { activeProjects, closeDecision, getDirector, insertDecision, type Decision } from './store.ts';

// Which skills are not worth their place any more: finished tasks came out just as well without them (skill-trials.ts),
// or, where that could not be found out, nobody has read them for a month. None of it counts in the first week after the
// user has added one: what a project will need is not known by then. Cast only says so, on the page and on a card.
// The user removes them, and can bring them back.

const IDLE_DAYS = 30;
const SETTLED_DAYS = 7;
const ENOUGH_TURNS = 20; // in that time: where hardly anything was done, nobody can have missed it
const DAY = 86_400_000;

export type Why = { what: 'idle'; days: number } | { what: 'same' | 'worse' };
export type Cared = Skill & { uses: { project: string; n: number }[]; last: Date | null; trial: Trial | null; why: Why | null };

// All skills in use with what is known of their use; `why`: the reason to remove it, if there is one.
export async function caredFor(db: Db, now = new Date()): Promise<Cared[]> {
  const skills = await liveSkills(db);
  const [uses, trials, turns] = await Promise.all([
    db.query('SELECT skill_id, project_id AS project, count(*)::int AS n, max(at) AS last FROM skill_uses GROUP BY 1, 2 ORDER BY n DESC'),
    db.query(`SELECT DISTINCT ON (t.skill_id) t.* FROM skill_trials t JOIN skills s ON s.version_id = t.version_id WHERE t.status <> 'dropped' ORDER BY t.skill_id, t.id DESC`),
    db.query(
      `SELECT project_id AS project, at FROM (
         SELECT a.project_id, r.started_at AS at FROM runs r JOIN agents a ON a.id = r.agent_id WHERE a.role <> 'archivist'
         UNION ALL SELECT project_id, started_at FROM workers WHERE started_at IS NOT NULL) t WHERE at > $1`,
      [new Date(now.getTime() - IDLE_DAYS * DAY)],
    ),
  ]);
  return skills.map((s) => {
    const its = uses.rows.filter((u) => Number(u.skill_id) === s.id);
    const last = its.reduce<Date | null>((d, u) => (!d || u.last > d ? u.last : d), null);
    const found = trials.rows.find((t) => Number(t.skill_id) === s.id);
    const trial = found ? trialOf(found) : null;
    const since = Math.max(...[s.added_at, s.kept_at, last].map((d) => d?.getTime() ?? 0));
    const days = Math.floor((now.getTime() - since) / DAY);
    const busy = turns.rows.filter((t) => s.project_id === null || t.project === s.project_id).length >= ENOUGH_TURNS;
    const settled = now.getTime() - s.added_at.getTime() >= SETTLED_DAYS * DAY;
    const judged = settled && trial && (!s.kept_at || trial.at > s.kept_at) ? against(trial) : null;
    const why: Why | null = !s.enabled ? null
      : judged ? { what: judged }
      : days >= IDLE_DAYS && busy ? { what: 'idle', days }
      : null;
    return { ...s, uses: its.map(({ project, n }) => ({ project, n })), last, trial, why };
  });
}

const openCards = async (db: Db): Promise<Decision[]> => (await db.query(`SELECT * FROM decisions WHERE status = 'open' AND action->>'type' = $1`, [SKILL])).rows;

// Asks once about every skill that has a reason to go, and takes back the cards whose reason is gone.
export async function askAboutSkills(db: Db, now = new Date()): Promise<void> {
  const all = await caredFor(db, now);
  for (const d of await openCards(db)) if (!all.find((s) => s.id === Number((d.action as any).skill))?.why) await closeDecision(db, d.id, 'withdrawn', null, 'cast');
  const active = (await activeProjects(db)).map((p) => p.id);
  for (const s of all) {
    if (!s.why) continue;
    const project = s.project_id ?? s.uses.find((u) => active.includes(u.project))?.project ?? active[0];
    if (!project || !active.includes(project)) continue;
    const since = s.why.what === 'idle' ? new Date(now.getTime() - s.why.days * DAY) : s.trial!.at;
    const { rowCount } = await db.query(`SELECT 1 FROM decisions WHERE action->>'type' = $1 AND (action->>'skill')::bigint = $2 AND (status = 'open' OR created_at >= $3)`, [SKILL, s.id, since]);
    if (!rowCount) await ask(db, s, s.why, project);
  }
}

async function ask(db: Db, s: Cared, why: Why, project: string): Promise<void> {
  const words = wordsFor(currentOrg(project).language);
  const t = s.trial?.tally;
  const found = why.what === 'idle'
    ? words(`No agent has read it for ${why.days} days.`, `${why.days} 天没有 agent 读过它。`)
    : words(
      `${t!.better + t!.same + t!.worse} finished tasks were done again, with it and without it. With it, ${t!.better} came out better, ${t!.same} the same, ${t!.worse} worse.`,
      `用已完成的 ${t!.better + t!.same + t!.worse} 个任务各做了两遍，一遍带它，一遍不带。带它的结果：更好 ${t!.better}，一样 ${t!.same}，更差 ${t!.worse}。`,
    ) + (s.trial!.unread ? words(` In ${s.trial!.unread} of them the agent had it and did not open it.`, `其中 ${s.trial!.unread} 个任务，agent 带着它也没有打开。`) : '');
  await insertDecision(db, {
    projectId: project,
    raisedBy: (await getDirector(db, project)).id,
    level: 'ceo',
    kind: 'choice',
    title: words(`Remove the skill ${s.name}?`, `移除 skill「${s.name}」吗`),
    context: `${found}\n\n${words('What it is for', '用途')}${words(': ', '：')}${s.description}`,
    card: {
      questions: [{
        id: 'Q1',
        question: words('Remove it?', '移除吗？'),
        options: [
          { id: 'A', label: words('Remove', '移除'), pros: [words('Agents have less to weigh, and a place becomes free', 'agent 少一样要权衡的，空出一个位置')], cons: [words('Agents no longer get it. It can be restored in the settings', '以后 agent 看不到它；可以在设置里恢复')] },
          { id: 'B', label: words('Keep', '保留'), pros: [words('Nothing changes', '一切照旧')], cons: [words('It goes on taking up a place', '继续占一个位置')] },
        ],
        recommendation: 'A',
        confidence: why.what === 'worse' ? 'high' : 'medium',
      }],
    },
    action: { type: SKILL, skill: s.id },
  });
}

// What the user has said on such a card.
export async function answeredAboutSkill(db: Db, d: Decision, a: Answer): Promise<void> {
  const { type, skill } = (d.action ?? {}) as { type?: string; skill?: number };
  const said = a.answers?.Q1?.option;
  if (type !== SKILL || !said) return;
  await (said === 'A' ? removeSkill : keepSkill)(db, Number(skill));
}
