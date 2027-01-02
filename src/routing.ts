import type { Db } from './db/pool.ts';
import { KINDS, type Kind } from './kinds.ts';
import type { Language } from './language.ts';
import { pauseLimits, runtimeUse, type LeadConfig, type Org } from './project.ts';
import { canStart, listQuota } from './quota.ts';
import { specOf } from './runtimes/catalog.ts';
import { brokenWhy, canDo, canSee, hasModel, isSignedIn, isThere, listSubscriptions, nameOf, sameMaker, vendorOf } from './subscriptions.ts';

// Which subscription does a piece of work. Whoever hands it out says what kind of work it is; from there on the
// user's own order decides: the first subscription from the top that can do this kind, is switched on, signed in
// and below its limit. Why the ones above it were passed over is kept, to be shown.

export type Why = 'off' | 'reviews-only' | 'signed-out' | 'broken' | 'cannot' | 'limit' | 'same-vendor' | 'unsure';
export type Skipped = { id: string; why: Why };
export type Route = {
  kind: Kind;
  runtime: string | null; // null: none can
  skipped: Skipped[]; // that stand above it, or all of them
  trial?: boolean; // whether it can do this is only found out now
  waits?: boolean; // all that can are at their limit; this one, the first of them, does it when it is reset
  asked?: boolean; // the CEO wanted this one, whatever the order says
};

type Options = {
  author?: string; // for a review: the subscription whose work is looked at. Another vendor sees more
  onlyOthers?: boolean; // … and the author's own vendor will not do at all
  not?: Skipped[]; // have been tried
  sees?: boolean; // there are pictures to look at
};

export async function route(db: Db, org: Org, kind: Kind, opts: Options = {}): Promise<Route> {
  const quota = new Map((await listQuota(db)).map((q) => [q.runtime, q]));
  const { access } = org.permissions;
  const passed = (id: string): Why | null => {
    const tried = opts.not?.find((s) => s.id === id);
    if (tried) return tried.why;
    const use = runtimeUse(org, id);
    if (use === 'off') return 'off';
    if (use === 'review' && kind !== 'review') return 'reviews-only';
    if (isSignedIn(id, access) === false) return 'signed-out';
    if (brokenWhy(id)) return 'broken';
    if (canDo(id, kind, access) === false || (opts.sees && canSee(id) === false)) return 'cannot';
    return canStart(quota.get(id), pauseLimits(org, id)) ? null : 'limit';
  };
  const all = listSubscriptions().filter((s) => isThere(s.id)).map((s) => ({ id: s.id, why: passed(s.id), known: canDo(s.id, kind, access) === true }));
  const same = (id: string) => opts.author !== undefined && sameMaker(id, opts.author);
  const free = all.filter((s) => !s.why && !(opts.onlyOthers && same(s.id)));
  // of those that are free: another vendor before the author's own, one that surely can before one that may
  const chosen = [...free].sort((a, b) => Number(same(a.id)) - Number(same(b.id)) || Number(b.known) - Number(a.known))[0];
  const above = chosen ? all.slice(0, all.indexOf(chosen)) : all;
  const later = chosen ? undefined : all.find((s) => s.why === 'limit' && !(opts.onlyOthers && same(s.id)));
  return {
    kind,
    runtime: (chosen ?? later)?.id ?? null,
    ...(later && { waits: true }),
    skipped: above.flatMap(({ id, why, known }) => (why ? [{ id, why }] : same(id) ? [{ id, why: 'same-vendor' as const }] : known ? [] : [{ id, why: 'unsure' as const }])),
    ...(chosen && !chosen.known && { trial: true }),
  };
}

const WHY: Record<Why, Record<Language, string>> = {
  off: { en: 'is switched off', zh: '目前停用了' },
  'reviews-only': { en: 'only does reviews', zh: '只留给审查' },
  'signed-out': { en: 'is not signed in', zh: '没有登录' },
  broken: { en: 'does not start', zh: '无法启动' },
  cannot: { en: 'cannot do this', zh: '做不了这类任务' },
  limit: { en: 'has not enough quota left', zh: '的额度不够了' },
  'same-vendor': { en: 'is with the same vendor as the author', zh: '和作者是同一家' },
  unsure: { en: 'may not be able to', zh: '能不能做还没确认' },
};
export const KIND: Record<Kind, string> = { code: '写代码', review: '审查', research: '调研', search: '联网搜索', image: '生图' };

// Said to the agent that hands out the work, and on cards. The page has its own words (web/desk/settings.js).
export const whyNot = (skipped: Skipped[], language: Language = 'zh'): string =>
  skipped.map((s) => `${nameOf(s.id)} ${WHY[s.why][language]}`).join(language === 'en' ? ', ' : '，');

// The model and the effort for work on this subscription. What was asked for counts if the vendor has it, then
// the strong model for hard work, then what the lead's entry in the org file says for this vendor.
export function runSettings(runtime: string, want: { level?: 'normal' | 'hard'; model?: string; effort?: string; asked?: boolean }, lead?: LeadConfig): { model: string | null; effort: string | null } {
  const vendor = vendorOf(runtime);
  const rt = specOf(vendor);
  const worker = lead && vendorOf(lead.worker.runtime) === vendor ? lead.worker : undefined;
  const own = lead && vendorOf(lead.runtime) === vendor ? lead.model : undefined;
  const model = want.model && (want.asked || hasModel(vendor, want.model)) ? want.model : undefined;
  const effort = want.effort && (want.asked || rt.efforts.includes(want.effort)) ? want.effort : undefined;
  return { model: model ?? (want.level === 'hard' ? rt.hard : undefined) ?? worker?.model ?? own ?? null, effort: effort ?? worker?.effort ?? null };
}

// The same for the review before a release, whose model the org file may name.
export function reviewSettings({ review }: Org, runtime: string): { model: string | null; effort: string | null } {
  const its = review.runtime ? vendorOf(review.runtime) === vendorOf(runtime) : true;
  return runSettings(runtime, { model: its ? review.model : undefined, effort: its ? review.effort : undefined, asked: Boolean(review.runtime) });
}

// What one-shot agents run on as things stand, if nobody asks for anything else. For the page.
type Settings = { model: string | null; effort: string | null };
export type Usual = { kind: Kind; runtime: string; hard: Settings | null } & Settings; // hard: what hard work gets instead
export async function usualFor(db: Db, org: Org, lead?: LeadConfig): Promise<Usual[]> {
  const author = lead?.runtime ?? listSubscriptions()[0].id;
  const all = await Promise.all(KINDS.map(async (kind): Promise<Usual | null> => {
    const { runtime } = await route(db, org, kind, kind === 'review' ? { author } : {});
    if (!runtime) return null;
    const normal = runSettings(runtime, {}, lead);
    const hard = runSettings(runtime, { level: 'hard' }, lead);
    return { kind, runtime, ...normal, hard: hard.model === normal.model ? null : hard };
  }));
  return all.filter((u) => u !== null);
}

// The same for the review before a release; null: nobody could do it.
export async function usualReview(db: Db, org: Org): Promise<Usual | null> {
  const author = org.director.runtime ?? listSubscriptions()[0].id;
  const runtime = org.review.runtime ?? (await route(db, org, 'review', { author, onlyOthers: true })).runtime;
  return runtime ? { kind: 'review', runtime, ...reviewSettings(org, runtime), hard: null } : null;
}
