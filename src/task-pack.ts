import { z } from 'zod';
import { projectPath } from './workers.ts';

// What goes along with a task for one of the standing agents: the same package a
// one-shot worker gets, except that files and memory topics are named and not copied in. These agents
// have a worktree and the memory tools, and whatever is pasted into a message stays in their context
// until their session ends.

export const MAX_PACK_CHARS = 8000;
const MAX_ANSWER_CHARS = 500;

export const taskPackShape = z.object({
  files: z
    .array(
      z.object({
        path: z.string().min(1).describe('相对项目根目录的文件或文件夹'),
        lines: z.string().regex(/^\d+-\d+$/).optional().describe('只看这几行，如 "40-120"'),
        why: z.string().max(200).optional().describe('为什么要看'),
      }),
    )
    .max(20)
    .default([])
    .describe('对方要先看的文件。只写位置，对方在自己的工作区里读，不用贴内容'),
  memory: z.array(z.string()).max(5).default([]).describe('对方要先读的共同记忆主题（名字见「主题索引」）'),
  snippets: z
    .array(z.object({ label: z.string().max(80), text: z.string().max(4000) }))
    .max(8)
    .default([])
    .describe(`你已经知道、对方看不到的信息：接口约定、报错原文、别组的结论、已经否掉的做法。整个 context 最多 ${MAX_PACK_CHARS} 字`),
});
export type TaskPack = z.infer<typeof taskPackShape>;

export const questionsShape = z.array(z.string().min(1).max(300)).max(8).default([]).describe('对方交回时必须逐条回答的问题；只问你接下来做决定真正需要的');
export const answersShape = z
  .array(z.string().min(1).max(MAX_ANSWER_CHARS))
  .max(8)
  .optional()
  .describe('任务里列了「交回时要回答」的，交审时按顺序逐条回答，一条对一问');

// The package as text for the brief. `find`: how the person who gets it reaches that path ('' = it is in their worktree),
// or why they cannot.
export async function renderPack(
  pack: TaskPack,
  root: string,
  denied: string[],
  topics: string[],
  find: (path: string) => Promise<{ how: string } | { error: string }>,
): Promise<{ text: string } | { error: string }> {
  const parts: string[] = [];
  const files: string[] = [];
  for (const f of pack.files) {
    const at = projectPath(root, f.path, denied);
    if ('error' in at) return at;
    const there = await find(at.rel);
    if ('error' in there) return there;
    files.push(`- \`${at.rel}\`${f.lines ? ` 第 ${f.lines} 行` : ''}${there.how}${f.why ? ` — ${f.why}` : ''}`);
  }
  const unknown = pack.memory.filter((n) => !topics.includes(n));
  if (unknown.length) return { error: `共同记忆里没有主题 ${unknown.join('、')}。现有：${topics.join('、') || '（还没有主题文件）'}` };
  if (files.length) parts.push(`### 先看这些文件\n${files.join('\n')}`);
  if (pack.memory.length) parts.push(`### 先读这些共同记忆\n用 read_memory_topic 读：${pack.memory.join('、')}`);
  for (const s of pack.snippets) parts.push(`### ${s.label}\n${s.text}`);
  const text = parts.join('\n\n');
  return text.length > MAX_PACK_CHARS ? { error: `附带的上下文有 ${text.length} 字，超过上限 ${MAX_PACK_CHARS}：只留对方真正需要的` } : { text };
}

export const renderQuestions = (questions: string[]) => questions.map((q, i) => `${i + 1}. ${q}`).join('\n');
