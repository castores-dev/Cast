import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db/pool.ts';
import { git } from './git.ts';
import { paths, type Org } from './project.ts';
import { appendNote, type Agent } from './store.ts';

// The team's shared memory, in a git repo of its own inside the workspace:
//
//   AGENTS.md         core: what everybody needs, plus notes per lead       archivist
//   topics/<name>.md  one subject in detail, read on demand                 archivist
//   CEO.md            the CEO's decisions as rules that still hold          archivist drafts, director approves
//   DECISIONS.md      the CEO's answers, word for word                      coordinator appends, nobody edits
//   ARCHIVE.md        entries that went out of date                         archivist appends
//
// Agents only ever read the last commit, so the archivist can work on the files in peace.

export const CEO_SECTION = 'CEO 的决定';
export const DOMAIN_SECTION = '领域备忘';
export const RULES_SECTION = '仍然有效';
export const RETIRED_SECTION = '不再适用';
export const MAX_TOPIC_CHARS = 5300; // about 4,000 tokens of Chinese text
const TOPIC_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function memoryRepo(projectId: string): string {
  return join(paths(projectId).base, 'memory-repo');
}

// The version of CEO.md that waits for the director, as it was when the archivist published it.
function draftFile(projectId: string): string {
  return join(paths(projectId).base, 'ceo-rules-draft.md');
}
// The last version the director sent back, so that it is not put to them again unchanged.
function rejectedFile(projectId: string): string {
  return join(paths(projectId).base, 'ceo-rules-rejected.md');
}

const lf = (s: string) => s.replace(/\r\n/g, '\n');
const read = (file: string) => (existsSync(file) ? lf(readFileSync(file, 'utf8')) : '');

// Only one change to a repo at a time: a CEO answer may arrive while the archivist publishes.
const queues = new Map<string, Promise<unknown>>();
function exclusive<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(projectId) ?? Promise.resolve()).then(fn, fn);
  queues.set(projectId, next.catch(() => undefined));
  return next;
}

// ---- files ------------------------------------------------------------------------

function coreTemplate(org: Org): string {
  return [
    `# ${org.name} 团队共同记忆`,
    '',
    '> 由档案员维护，其他 Agent 只读。想补充内容：写进自己的小本子（note_append），再提交审阅（note_submit）。',
    '> 有长期影响的设计决定写成项目 ADR，这里只放一行摘要和 ADR 路径。',
    '',
    '## 项目约定',
    '',
    '## 踩过的坑',
    '',
    `## ${DOMAIN_SECTION}`,
    '',
    ...org.leads.flatMap((l) => [`### ${l.name}`, '']),
  ].join('\n');
}

const DECISIONS_HEADER = [
  '# CEO 的决定：原文',
  '',
  '> CEO 答复决策卡后由协调器自动追加，任何 Agent 都不能修改。整理成规则的版本在 CEO.md。',
  '',
  '',
].join('\n');

function ceoTemplate(rules: string[]): string {
  return [
    '# CEO 的决定：整理成规则',
    '',
    '> 档案员起草，总监对照 DECISIONS.md 里的原文核对后才生效。',
    `> 「${RULES_SECTION}」一条一行，末尾注明出处，例如（卡 #12、#45）。「${RETIRED_SECTION}」写成「- #10、#15：原因」，不发给 Agent。`,
    '',
    `## ${RULES_SECTION}`,
    '',
    ...rules,
    '',
    `## ${RETIRED_SECTION}`,
    '',
  ].join('\n');
}

// Commits these paths and nothing else that may be lying around in the working tree.
async function commit(repo: string, message: string, files: string[]): Promise<string> {
  await git(repo, 'add', '-A', '--', ...files);
  const staged = await git(repo, 'diff', '--cached', '--name-only', '--', ...files);
  if (staged)
    await git(repo, '-c', 'user.name=Coordinator', '-c', 'user.email=coordinator@localhost', 'commit', '-q', '-m', message, '--only', '--', ...files);
  return git(repo, 'rev-parse', '--short', 'HEAD');
}

const stash = (repo: string, why: string) =>
  git(repo, '-c', 'user.name=Coordinator', '-c', 'user.email=coordinator@localhost', 'stash', 'push', '-q', '-u', '-m', why);

const atHead = async (repo: string, file: string) => {
  const text = await git(repo, 'show', `HEAD:${file}`).catch(() => null);
  return text === null ? '' : `${lf(text)}\n`; // git() trims the final newline
};
const same = (a: string, b: string) => a.trimEnd() === b.trimEnd();

// Creates the repo on first use, splits an older one-file memory into its files, and gives
// every lead a domain subsection. Returns true when it did the split: the archivist has work to do then.
export async function ensureMemory(org: Org): Promise<boolean> {
  return exclusive(org.id, async () => {
    const repo = memoryRepo(org.id);
    const file = join(repo, 'AGENTS.md');
    if (!existsSync(join(repo, '.git'))) {
      mkdirSync(repo, { recursive: true });
      await git(repo, 'init', '-q');
    }
    // keep the files byte-for-byte as written (no CRLF conversion on Windows checkouts)
    await git(repo, 'config', 'core.autocrlf', 'false');
    if (!existsSync(file)) {
      writeFileSync(file, coreTemplate(org), 'utf8');
      writeFileSync(join(repo, 'DECISIONS.md'), DECISIONS_HEADER, 'utf8');
      writeFileSync(join(repo, 'CEO.md'), ceoTemplate([]), 'utf8');
      await commit(repo, 'memory: start', ['AGENTS.md', 'CEO.md', 'DECISIONS.md']);
      return false;
    }
    const split = !existsSync(join(repo, 'DECISIONS.md'));
    if (split) await splitDecisions(repo);
    const text = read(file);
    const missing = org.leads.filter((l) => !new RegExp(`^### ${l.name}\\s*$`, 'm').test(text));
    if (missing.length) {
      writeFileSync(file, `${text.trimEnd()}\n\n${missing.map((l) => `### ${l.name}\n`).join('\n')}`, 'utf8');
      await commit(repo, `memory: sections for ${missing.map((l) => l.name).join(', ')}`, ['AGENTS.md']);
    }
    return split;
  });
}

// Moves the "CEO 的决定" section out of AGENTS.md: the originals to DECISIONS.md, word for word, and a
// first version of the rules to CEO.md, which is still the same text, each line citing its card.
async function splitDecisions(repo: string): Promise<void> {
  // An edit cut short by a crash is not part of the memory; the stash keeps it findable.
  if (await git(repo, 'status', '--porcelain')) await stash(repo, 'unpublished edit before the split');
  const file = join(repo, 'AGENTS.md');
  const text = read(file);
  const from = text.search(new RegExp(`^## ${CEO_SECTION}\\s*$`, 'm'));
  const originals: string[] = [];
  if (from >= 0) {
    const rest = text.slice(from).split('\n').slice(1);
    const end = rest.findIndex((l) => /^## /.test(l));
    const body = end < 0 ? rest : rest.slice(0, end);
    originals.push(...body.filter((l) => l.trim() && !/^（.*协调器自动追加.*）$/.test(l.trim())));
    writeFileSync(file, `${text.slice(0, from)}${end < 0 ? '' : rest.slice(end).join('\n')}`, 'utf8');
  }
  writeFileSync(join(repo, 'DECISIONS.md'), `${DECISIONS_HEADER}${originals.map((l) => `${l}\n`).join('')}`, 'utf8');
  const rules = originals.map((l) => (DECISION_LINE.test(l) ? `${l}（卡 #${l.match(DECISION_LINE)![1]}）` : l));
  writeFileSync(join(repo, 'CEO.md'), ceoTemplate(rules), 'utf8');
  await commit(repo, 'memory: the CEO decisions get files of their own', ['AGENTS.md', 'CEO.md', 'DECISIONS.md']);
}

// ---- reading ----------------------------------------------------------------------

type Section = { heading: string; level: number; body: string };

// Splits markdown into its "## " and "### " sections (text before the first heading is the preamble).
export function sections(text: string): { preamble: string; parts: Section[] } {
  const lines = text.split('\n');
  const parts: Section[] = [];
  const preamble: string[] = [];
  let current: Section | null = null;
  for (const line of lines) {
    const m = line.match(/^(#{2,3}) (.+?)\s*$/);
    if (m) {
      current = { heading: m[2], level: m[1].length, body: '' };
      parts.push(current);
    } else if (current) current.body += `${line}\n`;
    else preamble.push(line);
  }
  return { preamble: preamble.join('\n'), parts };
}

// Everything under a "## " heading, subsections included.
export function under(text: string, heading: string): string {
  const lines = text.split('\n');
  const from = lines.findIndex((l) => l.trimEnd() === `## ${heading}`);
  if (from < 0) return '';
  const end = lines.findIndex((l, i) => i > from && /^## /.test(l));
  return lines.slice(from + 1, end < 0 ? undefined : end).join('\n').trim();
}

export type Topic = { name: string; title: string; when: string; text: string };

// A topic opens with "# title" and "> 什么时候读：…"; the index the agents see is made from those lines.
function parseTopic(name: string, text: string): Topic | { error: string } {
  const lines = text.split('\n').filter((l) => l.trim());
  const title = lines[0]?.match(/^# (.+)$/)?.[1].trim();
  const when = lines[1]?.match(/^> 什么时候读[：:]\s*(.+)$/)?.[1].trim();
  if (!TOPIC_NAME.test(name)) return { error: `topics/${name}.md：文件名只能用小写字母、数字和横线` };
  if (!title || !when) return { error: `topics/${name}.md：第一行要写「# 标题」，第二行要写「> 什么时候读：…」` };
  if (text.length > MAX_TOPIC_CHARS) return { error: `topics/${name}.md 有 ${text.length} 字，超过 ${MAX_TOPIC_CHARS}：精简，或拆成两个主题` };
  return { name, title, when, text };
}

export type Memory = { rev: string; core: string; ceo: string; decisions: string; archive: string; topics: Topic[] };

// The published memory, all files from the same commit: the newest one, or an earlier `commit`.
export async function loadMemory(projectId: string, commit = 'HEAD'): Promise<Memory | null> {
  const repo = memoryRepo(projectId);
  if (!existsSync(join(repo, '.git'))) return null;
  const rev = await git(repo, 'rev-parse', '--short', '--verify', '--quiet', `${commit}^{commit}`).catch(() => null);
  if (!rev) return null;
  const show = (file: string) => git(repo, 'show', `${rev}:${file}`).then(lf, () => '');
  const names = (await git(repo, 'ls-tree', '--name-only', rev, 'topics/')).split('\n').filter((f) => f.endsWith('.md'));
  const [core, ceo, decisions, archive, ...texts] = await Promise.all(['AGENTS.md', 'CEO.md', 'DECISIONS.md', 'ARCHIVE.md', ...names].map(show));
  const topics = names.map((f, i) => parseTopic(f.slice('topics/'.length, -'.md'.length), texts[i])).filter((t) => !('error' in t)) as Topic[];
  return { rev, core, ceo, decisions, archive, topics };
}

// What one agent gets of AGENTS.md: everyone reads the shared sections; the domain notes only go to
// the lead they belong to; the archivist sees everything.
export function memoryFor(agent: Reader, text: string): string {
  if (!text) return '';
  if (agent.role === 'archivist') return text;
  const { preamble, parts } = sections(text);
  const out = [preamble.trim()];
  let inDomain = false;
  for (const p of parts) {
    if (p.level === 2) inDomain = p.heading === DOMAIN_SECTION;
    if (inDomain) {
      if (p.level === 3 && p.heading === agent.name && p.body.trim()) out.push(`## 你的领域备忘（${p.heading}）\n${p.body.trim()}`);
      continue;
    }
    out.push(`${'#'.repeat(p.level)} ${p.heading}\n${p.body.trim()}`);
  }
  return out.filter(Boolean).join('\n\n');
}

// Whose view it is: a name and a role are enough.
export type Reader = Pick<Agent, 'role' | 'name'>;

export type MemoryView = {
  core: string; // the CEO's rules, the agent's share of AGENTS.md and the topic index
  recent: string; // CEO answers that no rule covers yet, word for word
  recentRev: string;
};

const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 7);

export function viewFor(agent: Reader, m: Memory): MemoryView {
  const rules = under(m.ceo, RULES_SECTION);
  const share = memoryFor(agent, m.core);
  const core = [
    share,
    rules && `## ${CEO_SECTION}（仍然有效的规则；想看某张卡的原文，用 search_memory 搜卡号）\n${rules}`,
    m.topics.length &&
      `## 主题索引（细节不在这里：做到相关的事之前，用 read_memory_topic 读）\n${m.topics.map((t) => `- \`${t.name}\` ${t.title}。什么时候读：${t.when}`).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const open = new Set(uncoveredCards(m.ceo, m.decisions));
  const recent = decisionLines(m.decisions).filter((d) => open.has(d.id)).map((d) => d.text).join('\n');
  return { core, recent, recentRev: hash(recent) };
}

// ---- updates ------------------------------------------------------------------------

// The entries of a text by section: every line that is not indented, with the indented lines below it.
function bySection(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let section = '';
  for (const line of text.split('\n')) {
    const h = line.match(/^#{1,3} (.+?)\s*$/);
    if (h) section = h[1].replace(/（.*$/, ''); // without the explanation in brackets
    else if (!line.trim()) continue;
    else {
      const list = out.get(section) ?? out.set(section, []).get(section)!;
      if (/^\s/.test(line) && list.length) list[list.length - 1] += `\n${line}`;
      else list.push(line);
    }
  }
  return out;
}

const OLD_ENTRY_CHARS = 60; // enough of a replaced entry to recognise it

// What changed between two versions of an agent's memory, for a reader who has the older one:
// new and reworded entries in full, dropped ones by their first words. null = nothing changed.
export function memoryDelta(before: string, after: string): string | null {
  const [old, now] = [bySection(before), bySection(after)];
  const added: string[] = [];
  const gone: string[] = [];
  for (const [section, list] of now) {
    const fresh = list.filter((e) => !old.get(section)?.includes(e));
    if (fresh.length) added.push(`〔${section || '开头'}〕\n${fresh.join('\n')}`);
  }
  for (const [section, list] of old)
    for (const e of list)
      if (!now.get(section)?.includes(e)) {
        const line = e.split('\n')[0];
        gone.push(`- 〔${section || '开头'}〕${line.replace(/^- /, '').slice(0, OLD_ENTRY_CHARS)}${e.length > OLD_ENTRY_CHARS ? '…' : ''}`);
      }
  if (!added.length && !gone.length) return null;
  return [
    added.length && `新增或改写的条目（全文）：\n\n${added.join('\n\n')}`,
    gone.length && `不再有效的旧条目（只列开头；上面有改写版的，以改写版为准）：\n${gone.join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// A new session within the hour reads its system prompt from the API's cache at 1/40 of the price of
// writing it, provided the text is the same to the letter. So the memory in there stays as it is while
// the cache lasts, and changes travel in the wake prompt. Once those pass this share of the memory,
// sending them with every session costs more than writing the new version (measured on the runs of
// 2026-12-25: 10-20% is the cheapest range).
const SWAP_SHARE = 0.15;
// A resumed session cannot get a new system prompt; past this share the whole text is clearer.
const WHOLE_SHARE = 0.5;

export type SessionMemory = {
  system: string; // for the system prompt
  base: string; // the commit it is from
  update: string | null; // changes since the version the session has (new and reworded entries, dropped ones)
  whole: string | null; // instead of `update`: the current text in full
};

// `seen`: the commit a resumed session already knows. `base`: the commit in the system prompt of the
// agent's last session, while that may still be in the cache.
export async function sessionMemory(agent: Agent, now: Memory, s: { resumed: boolean; seen: string | null; base: string | null }): Promise<SessionMemory> {
  const { core } = viewFor(agent, now);
  const fresh = { system: core, base: now.rev, update: null, whole: null };
  const known = s.resumed ? s.seen : s.base;
  const before = known ? await loadMemory(agent.project_id, known) : null;
  if (!before) return { ...fresh, whole: s.resumed ? core : null };
  const old = viewFor(agent, before).core;
  const update = memoryDelta(old, core);
  if (s.resumed) return update && update.length > core.length * WHOLE_SHARE ? { ...fresh, whole: core } : { ...fresh, update };
  if (update && update.length > core.length * SWAP_SHARE) return fresh;
  return { system: old, base: before.rev, update, whole: null };
}

// ---- the CEO's decisions ------------------------------------------------------------

const DECISION_LINE = /^- \d{4}-\d{2}-\d{2} #(\d+)/;
const CITES = /（卡 (#\d+(?:、#\d+)*)）\s*$/;
const RETIRED_LINE = /^- (#\d+(?:、#\d+)*)[：:]\s*(\S.*)$/;
const ids = (list: string) => [...list.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));

export function decisionLines(text: string): { id: number; text: string }[] {
  return text.split('\n').flatMap((l) => {
    const m = l.match(DECISION_LINE);
    return m ? [{ id: Number(m[1]), text: l }] : [];
  });
}

type Rule = { text: string; cards: number[] };

// A rule is a top-level bullet with its indented lines; the bullet itself names its cards.
function parseCeo(text: string): { rules: Rule[]; retired: Rule[]; problems: string[] } {
  const problems: string[] = [];
  for (const h of [RULES_SECTION, RETIRED_SECTION]) if (!new RegExp(`^## ${h}\\s*$`, 'm').test(text)) problems.push(`少了「## ${h}」这个标题`);
  const rules: Rule[] = [];
  for (const line of under(text, RULES_SECTION).split('\n')) {
    if (line.startsWith('- ')) {
      const m = line.match(CITES);
      if (!m) problems.push(`这条规则末尾没有注明出处（卡 #…）：${line.slice(0, 60)}`);
      rules.push({ text: line, cards: m ? ids(m[1]) : [] });
    } else if (/^\s+\S/.test(line) && rules.length) rules.at(-1)!.text += `\n${line}`;
  }
  const retired: Rule[] = [];
  for (const line of under(text, RETIRED_SECTION).split('\n')) {
    if (!line.trim()) continue;
    const m = line.match(RETIRED_LINE);
    if (m) retired.push({ text: line, cards: ids(m[1]) });
    else problems.push(`「${RETIRED_SECTION}」要写成「- #10、#15：原因」：${line.slice(0, 60)}`);
  }
  return { rules, retired, problems };
}

function coveredCards(ceo: string): Set<number> {
  const { rules, retired } = parseCeo(ceo);
  return new Set([...rules, ...retired].flatMap((r) => r.cards));
}

function checkCeo(after: string, before: string, decisions: string): string[] {
  const { problems } = parseCeo(after);
  const known = new Set(decisionLines(decisions).map((d) => d.id));
  const covered = coveredCards(after);
  const list = (cards: number[]) => cards.map((c) => `#${c}`).join('、');
  const unknown = [...covered].filter((c) => !known.has(c));
  if (unknown.length) problems.push(`DECISIONS.md 里没有这些卡：${list(unknown)}`);
  const dropped = [...coveredCards(before)].filter((c) => !covered.has(c));
  if (dropped.length) problems.push(`这些卡漏掉了，要么写进规则，要么列进「${RETIRED_SECTION}」并写明原因：${list(dropped)}`);
  return problems;
}

// Appends one answer, word for word. Until a rule covers it, every agent gets it as it is.
export async function recordCeoDecision(projectId: string, line: string): Promise<void> {
  return exclusive(projectId, async () => {
    const repo = memoryRepo(projectId);
    const file = join(repo, 'DECISIONS.md');
    if (!existsSync(file)) return;
    // from the last commit, not the working file: nobody else's edit may slip in
    writeFileSync(file, `${await atHead(repo, 'DECISIONS.md')}${line.replace(/\n/g, ' ')}\n`, 'utf8');
    await commit(repo, 'ceo: decision recorded', ['DECISIONS.md']);
  });
}

export type RulesDraft = { items: string[]; hash: string };

// What the director has to compare: each new or changed rule next to the originals it cites, then
// what was dropped. Rules that stay as they are do not need another look.
export async function rulesDraft(projectId: string): Promise<RulesDraft | null> {
  const draft = read(draftFile(projectId));
  const m = draft && (await loadMemory(projectId));
  if (!m) return null;
  const originals = new Map(decisionLines(m.decisions).map((d) => [d.id, d.text]));
  const [now, next] = [parseCeo(m.ceo), parseCeo(draft)];
  const fresh = (after: Rule[], before: Rule[]) => after.filter((r) => !before.some((b) => b.text === r.text));
  const printed = new Set<number>(); // an original that several rules cite is given in full only once
  const original = (c: number) => {
    if (printed.has(c)) return `#${c}（全文见上）`;
    printed.add(c);
    return originals.get(c)?.replace(/^- /, '') ?? `#${c}（没有）`;
  };
  const show = (label: string, r: Rule) => `【${label}】${r.text.replace(/^- /, '')}\n${r.cards.map((c) => `  原文 ${original(c)}`).join('\n')}`;
  // An old rule needs no line of its own when a new rule or a reason cites its cards.
  const shown = new Set([...fresh(next.rules, now.rules), ...fresh(next.retired, now.retired)].flatMap((r) => r.cards));
  const gone = fresh(now.rules, next.rules).filter((r) => !r.cards.every((c) => shown.has(c)));
  return {
    hash: hash(draft),
    items: [
      ...fresh(next.rules, now.rules).map((r) => show('规则', r)),
      ...fresh(next.retired, now.retired).map((r) => show(RETIRED_SECTION, r)),
      ...gone.map((r) => `【删掉的旧规则】${r.text.replace(/^- /, '')}`),
    ],
  };
}

export async function resolveRulesDraft(projectId: string, draftHash: string, approve: boolean): Promise<{ rev: string } | { error: string }> {
  return exclusive(projectId, async () => {
    const repo = memoryRepo(projectId);
    const draft = read(draftFile(projectId));
    if (!draft) return { error: '没有等你核对的整理稿' };
    if (hash(draft) !== draftHash) return { error: '整理稿在你核对期间又更新了：请用 read_ceo_rules_draft 重新看一遍' };
    if (approve) {
      const problems = checkCeo(draft, await atHead(repo, 'CEO.md'), await atHead(repo, 'DECISIONS.md'));
      if (problems.length) return { error: problems.join('；') };
      const file = join(repo, 'CEO.md');
      const working = read(file); // the archivist may already be working on the next version
      writeFileSync(file, draft, 'utf8');
      await commit(repo, 'ceo: rules updated, checked by the director', ['CEO.md']);
      if (working !== draft) writeFileSync(file, working, 'utf8');
    }
    if (approve) rmSync(draftFile(projectId));
    else renameSync(draftFile(projectId), rejectedFile(projectId));
    return { rev: await git(repo, 'rev-parse', '--short', 'HEAD') };
  });
}

// ---- publishing -------------------------------------------------------------------

// `rules`: what became of CEO.md. sent = the director has to check it now; rejected = still the version
// they sent back; waiting = already with them.
export type Published = { rev: string; rules: 'unchanged' | 'sent' | 'waiting' | 'rejected'; uncovered: number[] };

// CEO answers that no rule and no reason covers yet.
export function uncoveredCards(ceo: string, decisions: string): number[] {
  const covered = coveredCards(ceo);
  return decisionLines(decisions).map((d) => d.id).filter((id) => !covered.has(id));
}

// What the size of the memory allows (memory-budget.ts). `review` is set while the archivist goes through
// all of it (T2, T4): what it takes out is archived, and the core may shrink as far as the quiz allows.
export type Gate = {
  budget: number;
  load: (m: Pick<Memory, 'core' | 'ceo' | 'topics'>) => number;
  review: 'T2' | 'T4' | null;
  mayShrink: boolean;
};
const MAX_LOAD = 1.2; // of the budget
const MAX_SHRINK = 0.3; // of AGENTS.md, in one ordinary publish

type Draft = Pick<Memory, 'core' | 'ceo' | 'topics' | 'decisions'> & { ceoChanged: boolean };

// Checks the archivist's edits against the last commit. When a check fails the edits stay, to be corrected.
async function checkDraft(projectId: string, gate?: Gate): Promise<Draft | { error: string }> {
  const repo = memoryRepo(projectId);
  const decisions = await atHead(repo, 'DECISIONS.md');
  if (!same(read(join(repo, 'DECISIONS.md')), decisions)) {
    await git(repo, 'checkout', 'HEAD', '--', 'DECISIONS.md');
    return { error: 'DECISIONS.md 是 CEO 的原文，只能由协调器追加。你对它的改动已撤销，其他改动还在，可以直接再发布。' };
  }
  const archived = await atHead(repo, 'ARCHIVE.md');
  if (!read(join(repo, 'ARCHIVE.md')).startsWith(archived.trimEnd())) {
    await git(repo, 'checkout', 'HEAD', '--', 'ARCHIVE.md');
    return { error: 'ARCHIVE.md 只能在末尾追加，不能改动或删除已经存档的内容。它已恢复成上次发布的样子，请重新追加；其他改动还在。' };
  }

  const problems: string[] = [];
  const core = read(join(repo, 'AGENTS.md'));
  if (!core.includes(`## ${DOMAIN_SECTION}`)) problems.push('AGENTS.md 里固定的章节标题被删掉了');
  if (new RegExp(`^## ${CEO_SECTION}`, 'm').test(core)) problems.push(`AGENTS.md 里不要再写「${CEO_SECTION}」一节，规则写在 CEO.md`);
  const dir = join(repo, 'topics');
  const topics: Topic[] = [];
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    const text = read(join(dir, f));
    if (f.endsWith('.md') && !text.trim()) {
      rmSync(join(dir, f)); // the archivist has no way to delete a file: emptying it means that
      continue;
    }
    const t = f.endsWith('.md') ? parseTopic(f.slice(0, -'.md'.length), text) : { error: `topics/${f}：主题文件要以 .md 结尾` };
    if ('error' in t) problems.push(t.error);
    else topics.push(t);
  }
  const ceoBefore = await atHead(repo, 'CEO.md');
  const ceo = read(join(repo, 'CEO.md'));
  const ceoChanged = !same(ceo, ceoBefore);
  if (ceoChanged) problems.push(...checkCeo(ceo, ceoBefore, decisions).map((p) => `CEO.md：${p}`));
  if (gate) {
    const before = (await loadMemory(projectId))!;
    // the rules count as they are now: an edit of CEO.md only takes effect with the director's approval
    const [was, is] = [gate.load(before), gate.load({ core, ceo: ceoBefore, topics })];
    if (is > gate.budget * MAX_LOAD && is > was)
      problems.push(`核心记忆约 ${is} token，超过预算 ${gate.budget} 的 ${MAX_LOAD * 100}%，而且比上次发布还大：先压缩，或把细节移进 topics/`);
    const shrunk = 1 - core.length / before.core.length;
    if (shrunk > MAX_SHRINK && !gate.mayShrink)
      problems.push(`AGENTS.md 一次缩小了 ${Math.round(shrunk * 100)}%。平时审阅最多缩小 ${MAX_SHRINK * 100}%：先检查有没有误删；确实要大改就分几次发布，每次只动一部分`);
  }
  if (problems.length)
    return { error: `没有发布，你的改动都还在，改好后再发布一次：\n${problems.slice(0, 12).map((p) => `- ${p}`).join('\n')}` };
  return { core, ceo, topics, decisions, ceoChanged };
}

// What would be published now, for the quiz of a whole review (memory-quiz.ts).
export const readDraft = (projectId: string, gate?: Gate) => exclusive(projectId, () => checkDraft(projectId, gate));

// The entries that a whole review reworded, moved into another entry or dropped, word for word, with
// where they stood. The archivist need not copy them, and nothing depends on it remembering to.
function originals(before: Memory, after: Draft, archive: string, level: 'T2' | 'T4'): string {
  const all = (m: Pick<Memory, 'core' | 'topics'>) => [...memoryEntries('核心记忆', m.core), ...m.topics.flatMap((t) => memoryEntries(`主题 ${t.name}`, t.text))];
  const kept = new Set(all(after).map((e) => e.text));
  const places = new Map<string, string[]>();
  for (const e of all(before)) if (!kept.has(e.text) && !archive.includes(e.text)) places.set(e.where, [...(places.get(e.where) ?? []), e.text]);
  if (!places.size) return '';
  const day = new Date().toLocaleDateString('sv'); // local time, as YYYY-MM-DD
  return [`## ${day} ${level === 'T4' ? '全局压缩' : '全局整理'}（${level}）前的原文`, ...[...places].map(([where, list]) => `### 原在「${where}」\n\n${list.join('\n')}`)].join('\n\n');
}

// Puts unpublished edits away: the working folder is back at the last commit, and they can still be found.
export async function shelveEdits(projectId: string, why: string): Promise<boolean> {
  return exclusive(projectId, async () => {
    const repo = memoryRepo(projectId);
    if (!(await git(repo, 'status', '--porcelain'))) return false;
    await stash(repo, why);
    return true;
  });
}

// Commits the edits once they pass the checks. Changed CEO rules are set aside for the director.
export async function publishMemory(projectId: string, summary: string, gate?: Gate): Promise<Published | { error: string }> {
  return exclusive(projectId, async () => {
    const repo = memoryRepo(projectId);
    const checked = await checkDraft(projectId, gate);
    if ('error' in checked) return checked;
    const { ceo, ceoChanged, decisions } = checked;
    if (gate?.review) {
      const file = join(repo, 'ARCHIVE.md');
      const archive = read(file);
      const text = originals((await loadMemory(projectId))!, checked, archive, gate.review);
      if (text) writeFileSync(file, `${archive.trimEnd()}\n\n${text}\n`.trimStart(), 'utf8');
    }
    const files = ['AGENTS.md', 'ARCHIVE.md', 'topics'].filter((f) => existsSync(join(repo, f)));
    // a topics folder that is gone altogether still has to be committed as gone
    if (!files.includes('topics') && (await git(repo, 'ls-files', 'topics'))) files.push('topics');
    const rev = await commit(repo, `archivist: ${summary.slice(0, 72)}`, files);
    const draft = draftFile(projectId);
    let rules: Published['rules'] = 'unchanged';
    if (!ceoChanged) rmSync(draft, { force: true }); // taken back
    else if (same(ceo, read(draft))) rules = 'waiting';
    else if (same(ceo, read(rejectedFile(projectId)))) rules = 'rejected';
    else {
      writeFileSync(draft, ceo, 'utf8');
      rules = 'sent';
    }
    return { rev, rules, uncovered: uncoveredCards(ceo, decisions) };
  });
}

// ---- searching --------------------------------------------------------------------

export type Hit = { where: string; text: string };

// An entry is a top-level bullet with everything indented under it.
export function memoryEntries(file: string, text: string): Hit[] {
  const out: Hit[] = [];
  const path: string[] = [];
  let open = false;
  for (const line of text.split('\n')) {
    const h = line.match(/^(#{1,3}) (.+?)\s*$/);
    if (h) {
      path.length = Math.min(path.length, h[1].length - 1);
      path[h[1].length - 1] = h[2];
      open = false;
    } else if (line.startsWith('- ')) {
      out.push({ where: [file, ...path.slice(1).filter(Boolean)].join(' › '), text: line });
      open = true;
    } else if (line.trim() && open) out.at(-1)!.text += `\n${line}`;
  }
  return out;
}

const MAX_HIT_CHARS = 700;

// Entries with all the words, else those with the most of them. What holds today comes first, the
// archive last with its newest entries on top. `judged`: what agents made of tasks that are over (task-file.ts).
export function searchMemory(m: Memory, query: string, limit: number, judged: Hit[] = []): Hit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (text: string, w: string) => (/^#\d+$/.test(w) ? new RegExp(`${w}(?!\\d)`).test(text) : text.includes(w));
  const all = [
    ...memoryEntries('CEO 的规则', m.ceo),
    ...memoryEntries('核心记忆', m.core),
    ...m.topics.flatMap((t) => memoryEntries(`主题 ${t.name}`, t.text)),
    ...memoryEntries('CEO 决定原文', m.decisions).reverse(),
    ...judged,
    ...memoryEntries('存档（已过时）', m.archive).reverse(),
  ];
  const scored = all.map((e) => ({ e, n: words.filter((w) => has(e.text.toLowerCase(), w)).length }));
  const best = Math.max(0, ...scored.map((s) => s.n));
  return scored
    .filter((s) => best && s.n === best)
    .slice(0, limit)
    .map(({ e }) => (e.text.length > MAX_HIT_CHARS ? { ...e, text: `${e.text.slice(0, MAX_HIT_CHARS)}…` } : e));
}

// One-off: the per-agent working-memory files from before notebooks become each agent's first handoff note.
export async function importLegacyMemoryFiles(db: Db): Promise<number> {
  const { rows } = await db.query(
    `SELECT a.id, a.project_id, a.name FROM agents a
     WHERE NOT EXISTS (SELECT 1 FROM notebook_entries e WHERE e.agent_id = a.id AND e.kind = 'handoff')`,
  );
  let n = 0;
  for (const a of rows) {
    const file = paths(a.project_id).memory(a.name);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8').trim();
    if (!text) continue;
    await appendNote(db, { agentId: a.id, kind: 'handoff', text: text.slice(0, 3000), evidence: 'imported from the old working-memory file' });
    n++;
  }
  return n;
}
