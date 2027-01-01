import { z } from 'zod';
import { saveOptionPictures, type Saved } from './attachments.ts';
import type { Db } from './db/pool.ts';
import { recordCeoDecision } from './memory.ts';
import { superiorsOf } from './org-tree.ts';
import { currentOrg, superiorOf } from './project.ts';
import {
  closeDecision,
  escalateDecision,
  getAgent,
  ideasWaitingOn,
  insertDecision,
  listAgents,
  sendMessage,
  type Agent,
  type Decision,
} from './store.ts';

// ---- card schemas --------------------------------------------------------------
// A card that does not carry its own report (options, trade-offs, a recommendation) is
// rejected at the door: the CEO should only ever have to pick.

const option = z.object({
  id: z.string().min(1).max(8).describe('Short id, e.g. "A"'),
  label: z.string().min(1).max(80),
  pros: z.array(z.string().min(1)).min(1),
  cons: z.array(z.string().min(1)).min(1),
  cost: z.string().min(1).describe('Effort / money / time, e.g. "0.5 天"'),
  reversible: z.boolean(),
  picture: z
    .string()
    .max(300)
    .optional()
    .describe('What this option looks like: the path of a picture (png/jpg/webp/gif) in your worktree, or "#12" for the picture that your worker 12 has made. Give one whenever the options can be told apart by looking (layouts, icons, drawings, charts), and then to every option that has a look'),
});

export const question = z
  .object({
    id: z.string().min(1).max(8).describe('e.g. "Q1"'),
    question: z.string().min(1).max(300),
    options: z.array(option).min(2).max(4),
    recommendation: z.string().describe('id of the recommended option'),
    confidence: z.enum(['high', 'medium', 'low']),
    default_option: z
      .string()
      .optional()
      .describe('Option applied automatically if nobody answers in time; must be reversible'),
  })
  .superRefine((q, ctx) => {
    const ids = q.options.map((o) => o.id);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: `${q.id}: option ids must be unique` });
    if (!ids.includes(q.recommendation))
      ctx.addIssue({ code: 'custom', message: `${q.id}: recommendation "${q.recommendation}" is not an option id` });
    if (q.default_option !== undefined) {
      const d = q.options.find((o) => o.id === q.default_option);
      if (!d) ctx.addIssue({ code: 'custom', message: `${q.id}: default_option is not an option id` });
      else if (!d.reversible)
        ctx.addIssue({ code: 'custom', message: `${q.id}: only a reversible option can be the default` });
    }
  });

export const choiceCardShape = {
  title: z.string().min(1).max(120),
  context: z.string().min(1).max(1200).describe('Why this has to be decided now; keep it short'),
  questions: z.array(question).min(1).max(8),
  adr_path: z.string().optional().describe('Repo path of the ADR this card approves, if any'),
  evidence: z.array(z.string()).optional().describe('Paths/links to research, prototypes, screenshots'),
  default_after_hours: z
    .number()
    .positive()
    .max(24 * 14)
    .optional()
    .describe('If set, every question needs a default_option; defaults apply after this many hours'),
  task_id: z.number().int().optional(),
};
export const choiceCard = z.object(choiceCardShape).superRefine((c, ctx) => {
  const qids = c.questions.map((q) => q.id);
  if (new Set(qids).size !== qids.length) ctx.addIssue({ code: 'custom', message: 'question ids must be unique' });
  if (c.default_after_hours !== undefined && c.questions.some((q) => q.default_option === undefined))
    ctx.addIssue({ code: 'custom', message: 'default_after_hours requires a default_option on every question' });
});
export type ChoiceCard = z.infer<typeof choiceCard>;

export const openCardShape = {
  title: z.string().min(1).max(120),
  context: z.string().min(1).max(1200),
  question: z.string().min(1).max(500),
  why_no_options: z.string().min(1).max(500).describe('Why this cannot be turned into options yet'),
  task_id: z.number().int().optional(),
};
export const openCard = z.object(openCardShape);
export type OpenCard = z.infer<typeof openCard>;

// The action of a card that asks for a full compression of the memory (full-compression.ts).
export const COMPRESS = 'compress-memory';
// The one that asks whether old logs may be deleted (old-logs.ts).
export const CLEAR_LOGS = 'clear-logs';
// … and on the one that asks whether a skill may go (skill-care.ts).
export const SKILL = 'remove-skill';
// … and on the one that asks whether a project can do without skills of a command line tool (own-skills.ts).
export const OWN_SKILLS = 'own-skills-off';
// … and on the one that asks whether the agents of a project may run a command (ask-permission.ts).
export const ALLOW = 'allow-command';

// What the CEO (or the director) sends back.
export const answerSchema = z.object({
  answers: z
    .record(z.string(), z.object({ option: z.string().optional(), other: z.string().optional() }))
    .optional(),
  text: z.string().optional().describe('Free-text answer for open questions'),
  rework: z.string().optional().describe('Send the card back asking for more research'),
});
// `files` is set by the server when the CEO attaches files; agents cannot send it.
export type Answer = z.infer<typeof answerSchema> & { files?: { id: number; name: string; path: string }[] };

export function formatIssues(e: z.ZodError): string {
  return e.issues.map((i) => `${i.path.join('.') || '(card)'}: ${i.message}`).join('\n');
}

// ---- raising -------------------------------------------------------------------

// A card goes to the raiser's superior, who answers it or passes it on; the director's go to the CEO.

// `pictures`: those of the options, in the order of the card. The card then has their attachments instead of the paths.
export async function raiseChoice(db: Db, agent: Agent, card: ChoiceCard, pictures: { data: Buffer; type: string }[] = []): Promise<Decision> {
  const { task_id, ...rest } = card;
  const to = await superiorOf(db, agent);
  let saved: Saved[] = [];
  const shown = async (id: number) => {
    saved = await saveOptionPictures(db, agent.project_id, id, pictures);
    const left = [...saved];
    return { ...rest, questions: rest.questions.map((q) => ({ ...q, options: q.options.map(({ picture, ...o }) => (picture === undefined ? o : { ...o, picture: left.shift()!.id })) })) };
  };
  const d = await insertDecision(db, {
    projectId: agent.project_id,
    raisedBy: agent.id,
    level: to ? 'director' : 'ceo',
    waitingOn: to?.id,
    kind: 'choice',
    title: card.title,
    context: card.context,
    card: rest,
    taskId: task_id,
    defaultDeadline: !to && card.default_after_hours ? new Date(Date.now() + card.default_after_hours * 3600_000) : null,
  }, pictures.length ? shown : undefined);
  const seen = saved.length ? `选项的图片（按选项顺序，用 Read 打开）：${saved.map((f) => f.path).join('、')}。` : '';
  if (to) await handTo(db, d, agent, to, `${agent.name} 提交了决策卡 #${d.id}「${d.title}」。${seen}`);
  return d;
}

export async function raiseOpen(db: Db, agent: Agent, card: OpenCard): Promise<Decision> {
  const { task_id, ...rest } = card;
  const to = await superiorOf(db, agent);
  const d = await insertDecision(db, {
    projectId: agent.project_id,
    raisedBy: agent.id,
    level: to ? 'director' : 'ceo',
    waitingOn: to?.id,
    kind: 'open',
    title: card.title,
    context: card.context,
    card: rest,
    taskId: task_id,
  });
  if (to) await handTo(db, d, agent, to, `${agent.name} 提出了开放问题 #${d.id}「${d.title}」。`);
  return d;
}

// Passes a card on to the superior of the agent it waits on. Returns that superior; null = the CEO.
export async function escalate(db: Db, d: Decision, by: Agent, note: string, defaultDeadline: Date | null): Promise<Agent | null> {
  const to = await superiorOf(db, by);
  await escalateDecision(db, d.id, by, to, note, to ? null : defaultDeadline);
  if (to) await handTo(db, d, by, to, `${by.name} 上报了决策卡 #${d.id}「${d.title}」。`);
  return to;
}

async function handTo(db: Db, d: Decision, from: Agent, to: Agent, what: string): Promise<void> {
  await sendMessage(db, {
    projectId: d.project_id,
    from: from.id,
    to: to.id,
    kind: 'question',
    taskId: d.task_id,
    body: `${what}请用 resolve_decision 回答，或用 escalate_decision 上报给${to.role === 'director' ? ' CEO' : '你的上级'}。`,
  });
}

// ---- answering -----------------------------------------------------------------

// Validates an answer against the card. Returns an error message, or null if it is fine.
export function checkAnswer(d: Decision, a: Answer): string | null {
  if (a.rework !== undefined) return a.rework.trim() ? null : 'rework needs a note';
  if (d.kind === 'open') return a.text?.trim() ? null : 'open question needs a text answer';
  const questions: { id: string; options: { id: string }[] }[] = d.card.questions;
  for (const q of questions) {
    const got = a.answers?.[q.id];
    if (!got || (!got.option && !got.other?.trim())) return `missing answer for ${q.id}`;
    if (got.option && !q.options.some((o) => o.id === got.option)) return `${q.id}: unknown option ${got.option}`;
  }
  return null;
}

export function describeAnswer(d: Decision, a: Answer): string {
  if (a.rework !== undefined) return `打回，要求补充：${a.rework}`;
  if (d.kind === 'open') return a.text ?? '';
  return (d.card.questions as any[])
    .map((q) => {
      const got = a.answers![q.id];
      const opt = got.option ? q.options.find((o: any) => o.id === got.option) : null;
      const pick = opt ? `${opt.id}（${opt.label}）` : `其他：${got.other}`;
      const extra = opt && got.other ? `；补充：${got.other}` : '';
      return `- ${q.id} ${q.question} → ${pick}${extra}`;
    })
    .join('\n');
}

export function defaultAnswer(d: Decision): Answer {
  const answers: Record<string, { option: string }> = {};
  for (const q of d.card.questions) answers[q.id] = { option: q.default_option };
  return { answers };
}

// Closes a decision and tells the agents who need to know: whoever raised it, and everybody it passed
// on its way up to `by`.
// Returns the closed decision, or undefined if it had already been closed.
export async function answerDecision(
  db: Db,
  d: Decision,
  a: Answer,
  by: 'ceo' | Agent,
  unasked?: 'late' | 'settings', // the CEO has not said it: no answer in time, or the project's settings answer for them
): Promise<Decision | undefined> {
  const defaulted = unasked === 'late';
  const status = a.rework !== undefined ? 'rework' : defaulted ? 'defaulted' : 'answered';
  const closed = await closeDecision(db, d.id, status, a, by === 'ceo' ? by : by.name);
  if (!closed) return undefined;

  const who = by === 'ceo' ? (defaulted ? '超时未答，按默认选项执行' : unasked ? '项目设置（自动上线）' : 'CEO') : by.title;
  const files = a.files?.length ? `\n附件（用 Read 打开）：\n${a.files.map((f) => `- ${f.path}`).join('\n')}` : '';
  const body = `决策卡 #${d.id}「${d.title}」已由${who}答复：\n${describeAnswer(d, a)}${files}`;
  const raiser = await getAgent(db, d.raised_by);
  const above = superiorsOf(currentOrg(d.project_id), raiser!.name);
  const passed = by === 'ceo' ? above : above.slice(0, Math.max(0, above.indexOf(by.name)));
  const agents = await listAgents(db, d.project_id);
  const recipients = new Set<number>([raiser!.id, ...agents.filter((x) => passed.includes(x.name)).map((x) => x.id)]);
  const ideas = await ideasWaitingOn(db, d.id);
  const follow = `\n想法 ${ideas.map((i) => `#${i}`).join('、')} 在等这张卡：定下怎么做后，用 triage_idea 更新它的状态。`;
  for (const to of recipients) {
    // such a card starts its own work: whoever raised it has nothing to do with a plain answer
    const settled = [COMPRESS, CLEAR_LOGS, SKILL, OWN_SKILLS].includes(d.action?.type) && a.answers?.Q1?.option !== undefined;
    const priority = to === raiser!.id && !settled ? 'urgent' : 'info';
    await sendMessage(db, { projectId: d.project_id, from: null, to, kind: 'answer', taskId: d.task_id, body: body + (ideas.length && agents.some((x) => x.id === to && x.role === 'director') ? follow : ''), priority });
  }
  // CEO answers become part of the shared memory, but not send-backs, nor cards that only start an action.
  if (by === 'ceo' && !d.action && a.rework === undefined) {
    const day = new Date().toISOString().slice(0, 10);
    const answer = describeAnswer(d, a).replace(/^- /gm, '').split('\n').join('；');
    await recordCeoDecision(d.project_id, `- ${day} #${d.id}「${d.title}」${defaulted ? '（超时按默认）' : ''}：${answer}`).catch((e) =>
      console.error(`[memory] could not record decision #${d.id}:`, e),
    );
  }
  return closed;
}
