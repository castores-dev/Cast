import { matchesGlob } from 'node:path';
import type { LeadConfig, Org } from './project.ts';

// Who reports to whom. The org file is the only place where this is written down, and
// everything that follows the hierarchy asks here: the rest of the code must not count levels or know
// titles. Every agent has one superior; the director's is the CEO.

export const DIRECTOR = 'director';
export const ARCHIVIST = 'archivist'; // serves everybody, commands nobody
export const MAX_LEVELS = 4; // of standing agents, the director being the first
const RESERVED = [DIRECTOR, ARCHIVIST, 'ceo', 'coordinator'];

type Tree = Pick<Org, 'leads' | 'director' | 'archivist'>;
const find = (org: Tree, name: string) => org.leads.find((l) => l.name === name);

// null = the CEO. Somebody who has left the org file still counts as the director's, who has to clear up.
export function managerOf(org: Tree, name: string): string | null {
  return name === DIRECTOR ? null : (find(org, name)?.reports_to ?? DIRECTOR);
}

// All superiors, the nearest first, up to the director.
export function superiorsOf(org: Tree, name: string): string[] {
  const up: string[] = [];
  for (let m = managerOf(org, name); m !== null && !up.includes(m); m = managerOf(org, m)) up.push(m);
  return up;
}

export function reportsOf(org: Tree, name: string): LeadConfig[] {
  return org.leads.filter((l) => l.reports_to === name);
}

// What a lead looks after, in the words its superior and the lead itself get to read.
export const areaOf = (l: LeadConfig) => (l.owns.length ? l.owns : l.duties);

export function titleOf(org: Tree, name: string): string {
  return name === DIRECTOR ? org.director.title : name === ARCHIVIST ? org.archivist.title : (find(org, name)?.title ?? name);
}

// The people an agent deals with: its superior, its own reports and those who share its superior.
export function isNear(org: Tree, me: string, other: string): boolean {
  if (me === other || me === ARCHIVIST || other === ARCHIVIST) return true;
  const [mine, theirs] = [managerOf(org, me), managerOf(org, other)];
  return mine === other || theirs === me || mine === theirs;
}

export function contactsOf(org: Tree, me: string): string[] {
  return [DIRECTOR, ...org.leads.map((l) => l.name), ARCHIVIST].filter((n) => n !== me && isNear(org, me, n));
}

// Whether a card has reached `me` on its way up from `raiser`. `holder`: who has to answer it, null = the CEO.
export function cardReached(org: Tree, me: string, raiser: string, holder: string | null): boolean {
  if (me === holder) return true;
  const way = [raiser, ...superiorsOf(org, raiser)];
  return way.includes(me) && (holder === null || way.indexOf(me) <= way.indexOf(holder));
}

// `inner` names nothing outside `outer`. Both are globs, so this is a check for mistakes, not a proof.
const within = (inner: string, outer: string) => inner === outer || (matchesGlob(inner, outer) && (!inner.includes('**') || outer.includes('**')));

// What is wrong with the hierarchy, in words for the person who wrote it. Empty = fine.
export function orgProblems(org: Tree): string[] {
  const out: string[] = [];
  const names = org.leads.map((l) => l.name);
  for (const name of new Set(names.filter((n, i) => names.indexOf(n) !== i))) out.push(`有两个人都叫 ${name}：名字不能重复`);
  for (const name of names.filter((n) => RESERVED.includes(n))) out.push(`${name} 是系统保留的名字，请换一个`);
  for (const l of org.leads) {
    if (l.reports_to === l.name) out.push(`${l.name} 的上级写成了自己`);
    else if (l.reports_to !== DIRECTOR && !names.includes(l.reports_to)) out.push(`${l.name} 的上级 ${l.reports_to} 不存在`);
  }
  if (out.length) return out;
  for (const l of org.leads) {
    const up = superiorsOf(org, l.name);
    if (up.at(-1) !== DIRECTOR) out.push(`${l.name} 的上级绕成了一圈（${[l.name, ...up].join(' → ')}），到不了总监`);
    else if (up.length >= MAX_LEVELS) out.push(`${l.name} 在第 ${up.length + 1} 层：最多 ${MAX_LEVELS} 层，总监算第 1 层`);
    const outer = find(org, l.reports_to)?.owns ?? [];
    const stray = outer.length ? l.owns.filter((o) => !outer.some((p) => within(o, p))) : [];
    if (stray.length) out.push(`${l.name} 负责的 ${stray.join('、')} 不在上级 ${l.reports_to} 的范围里`);
  }
  return out;
}
