// What the comparisons of a skill have come to (skill-trials.ts), as the page and the cards show it.

export type Tally = { better: number; same: number; worse: number }; // with the skill, compared to without it
export type Trial = { id: number; status: 'open' | 'done' | 'failed' | 'dropped'; runtime: string; model: string | null; reason: string; done: number; of: number; tally: Tally; unread: number; error: string | null; at: Date };

export function tallyOf(tasks: { verdict?: keyof Tally }[]): Tally {
  const n = (v: keyof Tally) => tasks.filter((t) => t.verdict === v).length;
  return { better: n('better'), same: n('same'), worse: n('worse') };
}
const STEPS = 3; // of a task in a trial: with it, without it, the verdict
export const trialOf = (r: any): Trial => ({
  id: Number(r.id), status: r.status, runtime: r.runtime, model: r.model, reason: r.reason, error: r.error, at: r.finished_at ?? r.created_at, tally: tallyOf(r.tasks),
  unread: r.tasks.filter((t: any) => t.unread).length,
  done: r.tasks.reduce((n: number, t: any) => n + (t.verdict ? STEPS : [t.with, t.without].filter(Boolean).length), 0),
  of: r.tasks.length * STEPS,
});
// Not worth its place: it came out no better with it. Null: it did, or nobody knows yet.
export const against = (t: Trial | null | undefined): 'same' | 'worse' | null =>
  t?.status !== 'done' || t.tally.better > t.tally.worse ? null : t.tally.worse > t.tally.better ? 'worse' : 'same';
