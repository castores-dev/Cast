import type { Db } from './db/pool.ts';
import { DOMAIN_SECTION, RULES_SECTION, loadMemory, sections, under, viewFor, type Gate, type Memory, type Reader } from './memory.ts';
import { wordsFor } from './language.ts';
import type { Org } from './project.ts';
import { archivistBusySince, archivistRanSince, lastEvent, logEvent, openTaskCount, topicReads } from './store.ts';

// How big the shared memory may be, and when it has to be compressed. The
// coordinator measures and enforces; what to compress is the archivist's judgement.

// Measured on the system prompts of 2026-12-26: 17,900 tokens for 20,100 characters.
const TOKENS_PER_CHAR = 0.88;
const [MIN_BUDGET, MAX_BUDGET] = [6_000, 20_000];
export const MAX_ADJUST = 25; // percent, by the archivist, with a reason

export const LOCAL_AT = 0.7; // T1: compress what the submissions at hand touch
export const WHOLE_AT = 0.9; // T2: go through all of it
const WHOLE_EVERY_DAYS = 7;
const GREW = 0.05; // a memory that cannot get below WHOLE_AT is not gone through again before it grew this much

type Text = Pick<Memory, 'core' | 'ceo' | 'topics'>;

export const tokens = (text: string) => Math.round(text.length * TOKENS_PER_CHAR);

export function budgetFor(leads: number, openTasks: number, adjust: number): number {
  const size = 6_000 + 1_000 * leads + 100 * openTasks;
  return Math.round(Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, size * (1 + adjust / 100))));
}

// The memory counts as big as it is for the agent who gets the most of it.
function heaviest(org: Org, m: Text): { name: string; tokens: number } {
  const readers: Reader[] = [{ role: 'director', name: 'director' }, ...org.leads.map((l) => ({ role: 'lead' as const, name: l.name }))];
  return readers.map((r) => ({ name: r.name, tokens: tokens(viewFor(r, { decisions: '', archive: '', rev: '', ...m }).core) })).reduce((a, b) => (b.tokens > a.tokens ? b : a));
}

export type Occupancy = {
  tokens: number;
  budget: number;
  share: number;
  heaviest: string; // the agent these tokens are measured for
  openTasks: number;
  adjust: number; // percent
  adjustReason: string;
  parts: { name: string; tokens: number }[]; // where the weight is, biggest first
};

export async function occupancy(db: Db, org: Org, memory?: Memory | null): Promise<Occupancy | null> {
  const m = memory ?? (await loadMemory(org.id));
  if (!m) return null;
  const [openTasks, budgetEvent] = await Promise.all([openTaskCount(db, org.id), lastEvent(db, org.id, 'memory.budget')]);
  const adjust = Number(budgetEvent?.payload.adjust ?? 0);
  const budget = budgetFor(org.leads.length, openTasks, adjust);
  const top = heaviest(org, m);
  return { tokens: top.tokens, budget, share: top.tokens / budget, heaviest: top.name, openTasks, adjust, adjustReason: adjust ? String(budgetEvent?.payload.reason ?? '') : '', parts: partsOf(m) };
}

function partsOf(m: Text): { name: string; tokens: number }[] {
  const out: { name: string; tokens: number }[] = [];
  let domain = false;
  for (const p of sections(m.core).parts) {
    if (p.level === 2) domain = p.heading === DOMAIN_SECTION;
    const size = tokens(p.body.trim());
    if (p.level === 2 || domain) out.push({ name: domain && p.level === 3 ? `${DOMAIN_SECTION} › ${p.heading}` : p.heading, tokens: size });
    else if (out.length) out.at(-1)!.tokens += size;
  }
  out.push({ name: 'CEO.md 的规则', tokens: tokens(under(m.ceo, RULES_SECTION)) });
  out.push({ name: '主题索引', tokens: tokens(m.topics.map((t) => `- \`${t.name}\` ${t.title}。什么时候读：${t.when}`).join('\n')) });
  return out.filter((p) => p.tokens).sort((a, b) => b.tokens - a.tokens);
}

const DAY = 86_400_000;
const since = (e: { ts: Date } | null) => (e ? Date.now() - new Date(e.ts).getTime() : Infinity);

// T2 or T4 while the archivist is at it. `rev`: the memory it started from; `decision`: the CEO's card for T4.
export type Review = { level: 'T2' | 'T4'; rev: string | null; decision: number | null };

// The archivist was asked to go through everything and has not completed a run since. A run that was
// already going on when the CEO approved a T4 is not part of it.
export async function openReview(db: Db, projectId: string): Promise<Review | null> {
  const asked = await lastEvent(db, projectId, 'memory.consolidation');
  if (!asked || (await archivistRanSince(db, projectId, asked.ts)) || (await archivistBusySince(db, projectId, asked.ts))) return null;
  return { level: asked.payload.level ?? 'T2', rev: asked.payload.rev ?? null, decision: asked.payload.decision ?? null };
}

// Is it time to go through the whole memory (T2)? Returns why.
export async function wholeReviewDue(db: Db, projectId: string, o: Occupancy, words = wordsFor('zh')): Promise<string | null> {
  const last = await lastEvent(db, projectId, 'memory.consolidation');
  const start = last ?? (await lastEvent(db, projectId, 'project.created'));
  if (!start) await logEvent(db, projectId, null, 'project.created'); // starts the weekly clock
  else if (since(start) > WHOLE_EVERY_DAYS * DAY) return words('a week has passed since the last one', '距上次全局整理满一周');
  if (o.share < WHOLE_AT || since(last) < DAY) return null;
  const after = await lastEvent(db, projectId, 'memory.published', { whole: true });
  if (after && o.share < Number(after.payload.share) + GREW) return null;
  return words(`it takes ${percent(o.share)} of its budget`, `占用到了 ${percent(o.share)}`);
}

export async function publishGate(db: Db, org: Org, review: Review | null): Promise<Gate | undefined> {
  const o = await occupancy(db, org);
  return o ? { budget: o.budget, load: (m) => heaviest(org, m).tokens, review: review?.level ?? null, mayShrink: review !== null } : undefined;
}

export const REVIEW_NAMES = { T2: '全局整理（T2）', T4: '全局压缩（T4）' } as const;

export const percent = (share: number) => `${Math.round(share * 100)}%`;

export function occupancyLine(o: Occupancy, words = wordsFor('zh')): string {
  const adjust = `${o.adjust > 0 ? '+' : ''}${o.adjust}%`;
  return words(`The core takes ${percent(o.share)}: about ${o.tokens} tokens of ${o.budget} (open tasks: ${o.openTasks}${o.adjust ? `, adjusted by the archivist: ${adjust}` : ''})`, `核心记忆占用 ${percent(o.share)}：约 ${o.tokens} token，预算 ${o.budget}（未完成任务 ${o.openTasks} 个${o.adjust ? `，档案员调整 ${adjust}` : ''}）`);
}

// What the archivist needs to know about the size before it starts, with the level that applies.
export async function sizeReport(db: Db, org: Org): Promise<string> {
  const o = await occupancy(db, org);
  if (!o) return '';
  const whole = await openReview(db, org.id);
  const lines = [`${occupancyLine(o)}。按读得最多的 ${o.heaviest} 计算。`];
  if (whole) lines.push(`这次要做${REVIEW_NAMES[whole.level]}，见你的角色说明。`);
  else if (o.share >= LOCAL_AT) lines.push('这次审阅时做局部压缩（T1）：和提交相关的几条，去掉过程、合并重复、移走过时的。');
  if (whole || o.share >= LOCAL_AT) lines.push(`各部分的大小（token）：${o.parts.map((p) => `${p.name} ${p.tokens}`).join('、')}。`);
  if (whole) {
    const m = await loadMemory(org.id);
    const reads = await topicReads(db, org.id, 14);
    if (m?.topics.length) lines.push(`近 14 天每个主题被读的次数：${m.topics.map((t) => `${t.name} ${reads.get(t.name) ?? 0}`).join('、')}。`);
  }
  return lines.join('\n');
}
