import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadMemory, memoryEntries, viewFor, type Memory } from './memory.ts';
import { paths } from './project.ts';
import type { Ask, AskRequest } from './runtimes/types.ts';

// Does a whole review (T2, T4) lose anything the agents need? Before it, questions are made from the
// entries of the memory as it is. A cheap model that sees nothing but the memory answers them; the ones
// it gets right are the quiz. The compressed memory is only published while it still answers all of those.

const QUESTIONS = 20;
const CANDIDATES = 34; // the writer skips some of these entries, and the first round drops some questions
const MAX_OPENED = 3; // topics the model may open for one question, as an agent would
const [WRITER, READER, JUDGE] = ['plain', 'small', 'plain'] as const;

type Text = Pick<Memory, 'core' | 'ceo' | 'topics'>;
export type Question = { id: number; question: string; answer: string; where: string; source: string };
// `lost`: questions the readers cannot answer even now: a bad question, or a fact nobody would find.
export type Quiz = {
  rev: string;
  questions: Question[];
  written: number;
  lost: Miss[];
  outdated: Record<number, string>; // questions the archivist took out: why the answer no longer holds
  costUsd: number;
};
export type Miss = Question & { got: string };
export type QuizResult = { asked: number; missed: Miss[]; costUsd: number };

const list = (item: object) => ({ type: 'object', properties: { items: { type: 'array', items: item } }, required: ['items'], additionalProperties: false });
const item = (properties: object, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const [int, str, bool] = [{ type: 'integer' }, { type: 'string' }, { type: 'boolean' }];

async function asked<T>(ask: Ask, cost: { usd: number }, size: AskRequest['size'], system: string, prompt: string, schema: object): Promise<T[]> {
  for (let attempt = 1; ; attempt++) {
    const r = await ask({ size, system, prompt, schema });
    cost.usd += r.costUsd;
    if (Array.isArray(r.data?.items)) return r.data.items;
    if (attempt === 2) throw new Error(r.error ?? '模型没有按格式回答');
  }
}

// ---- writing the questions ----------------------------------------------------------

function shuffled<T>(all: T[]): T[] {
  const out = [...all];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Every part of the memory gets its share: the core and the CEO's rules are what a review cuts most.
export function pickEntries(m: Text, count = CANDIDATES): { where: string; text: string }[] {
  const parts = [
    { share: 0.4, all: memoryEntries('核心记忆', m.core) },
    { share: 0.25, all: memoryEntries('CEO 的规则', m.ceo).filter((e) => !e.text.startsWith('- #')) },
    { share: 0.35, all: m.topics.flatMap((t) => memoryEntries(`主题 ${t.name}`, t.text)) },
  ].map((p) => ({ share: p.share, all: shuffled(p.all) }));
  const picked = parts.flatMap((p) => p.all.splice(0, Math.round(count * p.share)));
  const rest = shuffled(parts.flatMap((p) => p.all)); // a small part leaves room for the others
  return [...picked, ...rest.splice(0, count - picked.length)];
}

const WRITE = `你给一个软件团队的共同记忆出考题，用来检查记忆压缩以后有没有丢掉有用的内容。

对给你的每一条记忆，出一道题。要求：
- 从「以后做事的人会遇到的情况」来问，例如「休市日哪些时段不能部署？」「推送前要过哪几项检查？」。题目要自己说得清楚，不提「这条记忆」，也不透露答案或它写在哪里。
- 只考一个要点：做法、条件、数字、名字或原因里最要紧的那个。没有看过记忆的人凭常识答不出来。
- 答案写要点，不超过 60 字，必须能从这条记忆里直接找到。
- 只讲进度、某次任务的经过、眼下谁在做什么的条目，不出题，跳过。`;

async function writeQuestions(m: Text, ask: Ask, cost: { usd: number }): Promise<Question[]> {
  const entries = pickEntries(m);
  const prompt = entries.map((e, i) => `【${i + 1}】（${e.where}）\n${e.text}`).join('\n\n');
  const schema = list(item({ entry: { ...int, description: '条目编号' }, question: str, answer: str }));
  const items = await asked<{ entry: number; question: string; answer: string }>(ask, cost, WRITER, WRITE, prompt, schema);
  return items.flatMap((q, i) => {
    const e = entries[q.entry - 1];
    return e && q.question.trim() && q.answer.trim() ? [{ id: i + 1, question: q.question, answer: q.answer, where: e.where, source: e.text }] : [];
  });
}

// ---- answering from the memory alone -------------------------------------------------

const READ = `你是一个软件团队的新成员，手里只有团队的共同记忆。根据它回答问题。

- 只能用记忆里写着的内容回答，不要凭常识猜。
- 答案写全：做法、条件、数字、名字，照记忆里的写。`;
const FIRST = `下面是共同记忆的核心。主题文件的内容不在这里，末尾的「主题索引」写着每个主题什么时候该读。

每道题：核心里有完整答案的，写在 answer 里，topics 留空；没有的，answer 留空，在 topics 里写出你会打开的主题名，最多 ${MAX_OPENED} 个，最可能的放前面。`;
const SECOND = `下面是几个主题文件的全文。每道题只能用它名下列出的主题来回答；那几个主题里没有答案，answer 就留空。`;

const ANSWER = item({ id: int, answer: str });

async function answer(m: Text, questions: Question[], ask: Ask, cost: { usd: number }): Promise<Map<number, string>> {
  const { core } = viewFor({ role: 'archivist', name: 'archivist' }, { rev: '', decisions: '', archive: '', ...m });
  const lines = questions.map((q) => `${q.id}. ${q.question}`).join('\n');
  const first = await asked<{ id: number; answer: string; topics: string[] }>(
    ask, cost, READER, READ, `${FIRST}\n\n<共同记忆>\n${core}\n</共同记忆>\n\n问题：\n${lines}`,
    list(item({ id: int, answer: str, topics: { type: 'array', items: str } })),
  );
  const answers = new Map(first.map((a) => [a.id, a.answer.trim()]));
  const known = new Map(m.topics.map((t) => [t.name, t.text]));
  const open = questions
    .filter((q) => !answers.get(q.id))
    .map((q) => ({ q, topics: (first.find((a) => a.id === q.id)?.topics ?? []).filter((t) => known.has(t)).slice(0, MAX_OPENED) }))
    .filter((o) => o.topics.length);
  if (!open.length) return answers;
  const texts = [...new Set(open.flatMap((o) => o.topics))].map((t) => `<主题 名字="${t}">\n${known.get(t)}\n</主题>`).join('\n\n');
  const second = await asked<{ id: number; answer: string }>(
    ask, cost, READER, READ, `${SECOND}\n\n${texts}\n\n问题：\n${open.map((o) => `${o.q.id}. ${o.q.question}（主题：${o.topics.join('、')}）`).join('\n')}`,
    list(ANSWER),
  );
  for (const a of second) if (a.answer.trim()) answers.set(a.id, a.answer.trim());
  return answers;
}

const GRADE = `你给考试判卷。每道题给你标准答案和考生的回答，判断回答对不对（right）。

- 标准答案里的要点、数字、名字、条件都答到，意思一致，就算对；措辞不同、多说了别的都没关系。
- 漏了关键的数字或条件、说反了、答非所问、没有回答，算错。`;

async function grade(questions: Question[], answers: Map<number, string>, ask: Ask, cost: { usd: number }): Promise<Set<number>> {
  const given = questions.filter((q) => answers.get(q.id));
  if (!given.length) return new Set();
  const prompt = given.map((q) => `第 ${q.id} 题：${q.question}\n标准答案：${q.answer}\n考生回答：${answers.get(q.id)}`).join('\n\n');
  const marks = await asked<{ id: number; right: boolean }>(ask, cost, JUDGE, GRADE, prompt, list(item({ id: int, right: bool })));
  return new Set(marks.filter((k) => k.right).map((k) => k.id));
}

type Reading = { answers: Map<number, string>; right: Set<number> };

// Two readers answer on their own: one slip of the cheap model should not decide.
async function twice(m: Text, questions: Question[], ask: Ask, cost: { usd: number }): Promise<[Reading, Reading]> {
  const one = async (): Promise<Reading> => {
    const answers = await answer(m, questions, ask, cost);
    return { answers, right: await grade(questions, answers, ask, cost) };
  };
  return Promise.all([one(), one()]);
}

const missedBy = (a: Reading, b: Reading, questions: Question[]): Miss[] =>
  questions.filter((q) => !a.right.has(q.id) && !b.right.has(q.id)).map((q) => ({ ...q, got: a.answers.get(q.id) || b.answers.get(q.id) || '' }));

// ---- the quiz ------------------------------------------------------------------------

const file = (projectId: string) => join(paths(projectId).base, 'memory-quiz.json');
const save = (projectId: string, quiz: Quiz) => writeFileSync(file(projectId), JSON.stringify(quiz, null, 2), 'utf8');

// Only questions that both readers get right with the memory as it is now: anything else would blame
// the review for a bad question.
export async function makeQuiz(m: Memory, ask: Ask): Promise<Quiz> {
  const cost = { usd: 0 };
  const written = await writeQuestions(m, ask, cost);
  const [a, b] = await twice(m, written, ask, cost);
  const good = written.filter((q) => a.right.has(q.id) && b.right.has(q.id));
  const lost = missedBy(a, b, written);
  const questions = shuffled(good).slice(0, QUESTIONS).map((q, i) => ({ ...q, id: i + 1 }));
  return { rev: m.rev, questions, written: written.length, lost, outdated: {}, costUsd: cost.usd };
}

// The questions made for the memory at this commit, from the file when they were made before.
const making = new Map<string, Promise<Quiz>>();
export function quizFor(projectId: string, m: Memory, ask: Ask): Promise<Quiz> {
  const key = `${projectId}@${m.rev}`;
  const known = making.get(key);
  if (known) return known;
  const made = (async () => {
    const saved: Quiz | null = existsSync(file(projectId)) ? JSON.parse(readFileSync(file(projectId), 'utf8')) : null;
    if (saved?.rev === m.rev) return saved;
    const quiz = await makeQuiz(m, ask);
    save(projectId, quiz);
    return quiz;
  })();
  making.set(key, made);
  made.catch(() => undefined).finally(() => making.delete(key));
  return made;
}

// A question counts as missed only when both readers miss it.
export async function takeQuiz(m: Text, questions: Question[], ask: Ask): Promise<QuizResult> {
  const cost = { usd: 0 };
  const [a, b] = await twice(m, questions, ask, cost);
  return { asked: questions.length, missed: missedBy(a, b, questions), costUsd: cost.usd };
}

// ---- the check before a whole review is published --------------------------------------

export type Outdated = { question: number; reason: string };
// `refused`: what the archivist has to put right. `failed`: the quiz itself could not be held.
export type Checked = { asked: number; outdated: number; costUsd: number } | { refused: string; missed: number[] } | { failed: string };

export async function checkReview(projectId: string, rev: string | null, draft: Text, outdated: Outdated[], ask: Ask | undefined): Promise<Checked> {
  try {
    const before = rev && (await loadMemory(projectId, rev));
    if (!before || !ask) return { failed: ask ? '找不到整理前的版本' : '没有可用的模型' };
    const quiz = await quizFor(projectId, before, ask);
    if (quiz.questions.length * 2 < Math.min(quiz.written, QUESTIONS)) return { failed: `出了 ${quiz.written} 道题，只有 ${quiz.questions.length} 道能用` };
    const result = await takeQuiz(draft, quiz.questions.filter((q) => !(q.id in quiz.outdated)), ask);
    const taken = { ...quiz.outdated, ...Object.fromEntries(outdated.filter((o) => result.missed.some((q) => q.id === o.question)).map((o) => [o.question, o.reason])) };
    const most = Math.max(1, Math.floor(quiz.questions.length / 5));
    if (Object.keys(taken).length > most) return { refused: `最多只能有 ${most} 道题算过时，这次有 ${Object.keys(taken).length} 道：删得太多了，把还有用的补回来`, missed: result.missed.map((q) => q.id) };
    const missed = result.missed.filter((q) => !(q.id in taken));
    if (missed.length) return { refused: explain(missed, result.asked), missed: missed.map((q) => q.id) };
    if (Object.keys(taken).length) save(projectId, { ...quiz, outdated: taken });
    return { asked: result.asked, outdated: Object.keys(taken).length, costUsd: quiz.costUsd + result.costUsd };
  } catch (e: any) {
    return { failed: String(e?.message ?? e) };
  }
}

const explain = (missed: Miss[], asked: number): string =>
  [
    `${asked} 道考题里有 ${missed.length} 道答不上来了，整理之前都答得对：`,
    ...missed.map((q) => `第 ${q.id} 题：${q.question}\n  标准答案：${q.answer}\n  现在的回答：${q.got || '（在核心和它选的主题里都没找到）'}\n  原来写在「${q.where}」：${q.source}`),
    '把答案补回核心或主题。内容还在某个主题里的，说明从索引看不出该读它：把「什么时候读」写清楚。',
    '答案确实已经过时、是有意删掉的，再发布时在 outdated 里写题号和理由。',
  ].join('\n\n');
