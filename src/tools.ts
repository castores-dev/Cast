import { existsSync, readFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { askPermission, notToAsk } from './ask-permission.ts';
import { emitChange } from './bus.ts';
import type { Db } from './db/pool.ts';
import {
  ALLOW,
  answerDecision,
  answerSchema,
  checkAnswer,
  choiceCard,
  choiceCardShape,
  escalate,
  formatIssues,
  openCard,
  openCardShape,
  raiseChoice,
  raiseOpen,
} from './decisions.ts';
import { bytesAt, fileAt, git, leadBranch, liveRef, matching, pushBranch, summarizeBranch } from './git.ts';
import { offerFullCompression } from './full-compression.ts';
import { wordsFor } from './language.ts';
import { MAX_ADJUST, occupancy, occupancyLine, openReview, percent, publishGate, sizeReport } from './memory-budget.ts';
import { checkReview, type Checked } from './memory-quiz.ts';
import { loadMemory, publishMemory, readDraft, resolveRulesDraft, rulesDraft, searchMemory, uncoveredCards, viewFor } from './memory.ts';
import { attachmentsDir, attachmentsOf, MAX_FILE_BYTES, MAX_FILES, SENDABLE, type Upload } from './attachments.ts';
import { changeTask, isOpen, stopTask, type Hands } from './change-task.ts';
import { condenseLog } from './runlog.ts';
import { getQuota } from './quota.ts';
import { fileIn, PICTURE, pictureIn, shownType } from './pictures.ts';
import { MAX_COMMAND } from './preview/how.ts';
import type { Opened, Previews } from './preview/index.ts';
import { nextRound, releaseByItself, replaceCards, reviewRelease, withdrawCard } from './reviews.ts';
import { KIND, route, runSettings, whyNot, type Route } from './routing.ts';
import type { Ask } from './runtimes/types.ts';
import {
  buildContextPack,
  createWorker,
  getWorker,
  listWorkers,
  MAX_CONTEXT_CHARS,
  NO_TOOL,
  projectPath,
  removeWorktree,
  renderWorkerPrompt,
  spawnShape,
  updateWorker,
  type WorkerSpec,
} from './workers.ts';
import { borrowed, ownWork, syncBranch, takeOver, trunkOf } from './org-code.ts';
import { cardReached, contactsOf, DIRECTOR, isNear, managerOf, reportsOf, titleOf } from './org-tree.ts';
import { privateIn, privateLines } from './private-data.ts';
import { brokenWhy, canDo, isSignedIn, listSubscriptions, nameOf, vendorOf } from './subscriptions.ts';
import { accountFor, currentOrg, loadOrg, mayStart, paths, runtimeUse, wordsIn, type Org } from './project.ts';
import { SHORT_HINT, shortName } from './short-names.ts';
import { systemName, VERSION } from './config.ts';
import { answer, inWords, keepForLater, laterIdeas, say, takeTalk } from './talk.ts';
import { judgementDue, lastJudgement, MAX_JUDGEMENT, mayRead, pastJudgements, renderTaskFile, taskFile, writeJudgement } from './task-file.ts';
import { lookIntoLog, MAX_SHOWN } from './task-log.ts';
import { answersShape, questionsShape, renderPack, renderQuestions, taskPackShape } from './task-pack.ts';
import {
  appendDecisionContext,
  appendNote,
  currentRun,
  lastEvent,
  pendingSubmissions,
  readNotes,
  reviewNote,
  submitNotes,
  createTask,
  getAgent,
  getAgentByName,
  getMessage,
  ideasWaitingOn,
  isRepeat,
  getDecision,
  getDirector,
  getTask,
  insertDecision,
  listAgents,
  listDecisions,
  listIdeas,
  listTasks,
  logEvent,
  openSubtasks,
  publishBriefing,
  sendMessage,
  takeInbox,
  triageIdea,
  unreadNews,
  updateTask,
  type Agent,
  type Task,
} from './store.ts';

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean };

const ok = (data: unknown): Result => ({
  // compact JSON: indentation alone was a fifth of the tokens of a tool result
  content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }],
});
const fail = (msg: string): Result => ({ content: [{ type: 'text', text: msg }], isError: true });

// Every tool call is audited and turned into a readable error instead of a protocol failure.
function wrap<A>(db: Db, agent: Agent, name: string, fn: (args: A) => Promise<Result>) {
  return async (args: A): Promise<Result> => {
    let r: Result;
    try {
      r = await fn(args);
    } catch (e: any) {
      r = fail(String(e?.message ?? e));
    }
    await logEvent(db, agent.project_id, agent.id, 'tool', { name, error: r.isError ? r.content[0].text : undefined });
    if (agent.role === 'director') return withNews(db, agent, r);
    return agent.role === 'lead' ? withReminder(db, agent, r) : r;
  };
}

// What the CEO says while the main agent is at work reaches it with the result of its next tool call.
async function withNews(db: Db, agent: Agent, r: Result): Promise<Result> {
  const run = await currentRun(db, agent.id);
  const said = run ? await takeTalk(db, agent.project_id, run) : [];
  if (!said.length) return r;
  return { ...r, content: [...r.content, { type: 'text', text: `---\n（上面是工具的结果。以下是 CEO 刚对你说的，和唤醒时的话一样算数，先用 reply 回应）\n\n${inWords(said)}` }] };
}

// A lead that has committed something and not yet said in the task's file what it makes of it hears so, once.
async function withReminder(db: Db, agent: Agent, r: Result): Promise<Result> {
  if (!currentOrg(agent.project_id).context.task_files) return r;
  const due = await judgementDue(db, agent, await currentRun(db, agent.id)).catch(() => null);
  return due ? { ...r, content: [...r.content, { type: 'text', text: due }] } : r;
}

const MESSAGE_CAPS: Record<string, number> = { question: 1500, report: 800, note: 400 };
const ACK_ONLY = /^(收到|好的|好|明白|了解|知道了|ok|okay|thanks|thank you|谢谢|没问题)[。.!！~～]*$/i;
const INBOX_FULL_CHARS = 6000; // past this, non-urgent messages arrive shortened
const SHORTENED_CHARS = 200;
const HEAD_CHARS = 150;
const firstOf = (text: string, max: number): string => { const line = text.replace(/\s+/g, ' '); return line.length > max ? `${line.slice(0, max)}…` : line; };
const NOBODY_AGAIN_MS = 6 * 3600_000;
const DRAFT_PAGE_CHARS = 12_000; // Claude Code cuts a tool result off at about 25,000 tokens

// L2 compression: urgent messages and what one-shot agents hand in, which has its own limit, always in full; when the backlog is large the rest show their
// opening lines and an id for get_message.
export function compressInbox(msgs: { id: number; from_name: string | null; kind: string; task_id: number | null; priority?: string; body: string }[]) {
  const total = msgs.reduce((n, m) => n + m.body.length, 0);
  return msgs.map((m) => {
    const shorten = total > INBOX_FULL_CHARS && m.priority !== 'urgent' && !(m.from_name === null && m.kind === 'report') && m.body.length > SHORTENED_CHARS;
    return {
      id: m.id,
      from: m.from_name ?? 'coordinator',
      kind: m.kind,
      ...(m.task_id ? { task: m.task_id } : {}),
      body: shorten ? `${m.body.slice(0, SHORTENED_CHARS)}…（截短了，全文用 get_message(${m.id})）` : m.body,
    };
  });
}

// Builds the tool set for one agent. Its role and its place in the org decide which tools exist at all.
// `ask`: puts a plain question to a model, for the quiz of a whole review of the memory. `hands`: stops who is at work.
// `previews`: opens the pages of the project.
export function buildMcpServer(db: Db, agent: Agent, ask?: Ask, hands: Hands | null = null, previews: Previews | null = null): McpServer {
  const server = new McpServer({ name: 'coord', version: '0.1.0' });
  const project = agent.project_id;
  const isDirector = agent.role === 'director';
  const org = currentOrg(project);
  const boss = managerOf(org, agent.name) ?? 'ceo';
  const bossTitle = isDirector ? 'CEO' : titleOf(org, boss);
  const tool = <S extends z.ZodRawShape>(
    name: string,
    description: string,
    inputSchema: S,
    fn: (args: z.infer<z.ZodObject<S>>) => Promise<Result>,
  ) => server.registerTool(name, { description, inputSchema }, wrap(db, agent, name, fn) as any);

  // ---- shared -------------------------------------------------------------------

  tool('get_inbox', '取出你所有未读消息（取出即标记已读）。每次被唤醒后先调用它。积压多时非紧急消息只给开头，需要全文用 get_message。', {}, async () => {
    const msgs = await takeInbox(db, agent.id);
    if (!msgs.length) return ok('收件箱为空。');
    return ok(compressInbox(msgs));
  });

  tool('get_message', '按编号取一条发给你的消息的全文（收件箱里被截短的那些）。', { id: z.number().int() }, async ({ id }) => {
    const m = await getMessage(db, id, agent.id);
    return m ? ok(`#${m.id} 来自 ${m.from_name ?? 'coordinator'}（${m.kind}）：\n${m.body}`) : fail('没有这条消息（或者不是发给你的）');
  });

  tool(
    'send_message',
    '给本项目的另一个 Agent 发消息。question = 需要对方答复（马上唤醒）；report = 里程碑结果：完成、卡住、需要决定（几分钟内合并唤醒）；' +
      'note = 仅供参考（不唤醒，对方下次醒来时看到）。进度不要发消息，用 update_task；不要发「收到」「好的」之类的确认。',
    {
      to: z.string().describe(`对方名字。你可以找：${contactsOf(org, agent.name).join('、')}`),
      kind: z.enum(['report', 'question', 'note']),
      body: z.string().min(1).max(1500).describe('question 不超过 1500 字，report 不超过 800 字，note 不超过 400 字'),
      task_id: z.number().int().optional(),
    },
    async ({ to, kind, body, task_id }) => {
      const target = await getAgentByName(db, project, to);
      if (!target) return fail(`没有名为 ${to} 的 Agent`);
      if (target.id === agent.id) return fail('不能给自己发消息');
      if (!isNear(org, agent.name, target.name))
        return fail(`${to} 不和你同组。你可以直接找：${contactsOf(org, agent.name).join('、')}。跨组的事交给你的上级 ${boss} 去协调`);
      const cap = MESSAGE_CAPS[kind];
      if (body.length > cap) return fail(`${kind} 最多 ${cap} 字（现在 ${body.length}）：只写结论和对方要做的事，细节留在任务说明或你的小本子里`);
      if (ACK_ONLY.test(body.trim())) return fail('不用发纯确认的消息：对方不需要知道你收到了');
      if (await isRepeat(db, agent.id, target.id, body)) return fail('30 分钟内已经给对方发过一模一样的内容');
      const id = await sendMessage(db, { projectId: project, from: agent.id, to: target.id, kind, body, taskId: task_id });
      return ok(`已发送（消息 #${id}）`);
    },
  );

  if (agent.role === 'archivist') {
    registerArchivistTools(db, agent, tool, ask);
    return server;
  }

  tool('read_project_state', '读取项目状态：和你打交道的 Agent、他们未完成的任务（说明截短）、未决的决策卡；还有 Cast 自己的版本号和电脑系统，写 Cast 的使用反馈时用。完成的任务不在这里。', {}, async () => {
    const [agents, tasks, decisions] = await Promise.all([
      listAgents(db, project),
      listTasks(db, project),
      listDecisions(db, project, { status: 'open' }),
    ]);
    const near = (name: string | null) => (name === null ? isDirector || boss === DIRECTOR : isNear(org, agent.name, name));
    const open = tasks.filter((t) => !['done', 'cancelled'].includes(t.status));
    // of the levels further down only how much is still open
    const below = (id: number) => open.filter((t) => t.parent_task_id === id && !near(t.owner_name)).length;
    return ok({
      cast: { version: VERSION, system: systemName() },
      agents: agents.filter((a) => near(a.name)).map((a) => ({ name: a.name, role: a.role, status: a.status })),
      tasks: open.filter((t) => near(t.owner_name)).map((t) => ({
        id: t.id,
        owner: t.owner_name ?? 'ceo',
        title: t.title,
        status: t.status,
        progress: t.progress_pct,
        note: t.last_note.slice(0, 120),
        ...(below(t.id) && { open_subtasks: below(t.id) }),
      })),
      open_decisions: decisions
        .filter((d) => near(d.raised_by_name) || cardReached(org, agent.name, d.raised_by_name, holderOf(d)))
        .map((d) => ({ id: d.id, waits_on: holderOf(d) ?? 'ceo', kind: d.kind, title: d.title, by: d.raised_by_name })),
    });
  });

  tool(
    'update_task',
    `更新任务状态/进度。只能更新你负责的任务${isDirector ? '和直接下级的任务' : reportsOf(org, agent.name).length ? '，以及你直接下级的任务' : ''}。`,
    {
      task_id: z.number().int(),
      status: z
        .enum(['todo', 'doing', 'review', 'queuing', 'blocked', 'done', 'cancelled'])
        .optional()
        .describe(
          `review = 做完了，等派活的上级审阅；queuing = ${titleOf(org, DIRECTOR)}审阅通过，排队等上线（只有${titleOf(org, DIRECTOR)}能设）；done = 已上线，或不需要单独上线`,
        ),
      progress_pct: z.number().int().min(0).max(100).optional(),
      note: z.string().max(1000).optional().describe('一句话说明现在的情况'),
      answers: answersShape,
    },
    async ({ task_id, status, progress_pct, note, answers }) => {
      const t = await getTask(db, task_id);
      if (!t || t.project_id !== project) return fail(`任务 ${task_id} 不存在`);
      const mine = t.owner_agent_id === agent.id;
      const owner = t.owner_agent_id === null ? null : (await getAgent(db, t.owner_agent_id))!.name;
      // whoever hands out the work reviews it; the CEO's own tasks are looked after by the director
      const reviewer = owner === null ? DIRECTOR : managerOf(org, owner);
      if (!mine && reviewer !== agent.name) return fail(`这个任务不归你负责${reviewer ? `，由 ${reviewer} 审阅` : ''}`);
      if (status === 'queuing' && t.status !== 'queuing' && !isDirector)
        return fail(
          mine
            ? `queuing（排队上线）由${titleOf(org, DIRECTOR)}审阅通过后设置。做完了请设为 review`
            : `queuing 只用于${titleOf(org, DIRECTOR)}派的任务。下级的任务审阅通过、收进你的分支后设为 done`,
        );
      // work that a lead handed on has to come back before the whole is called finished
      const closing = status !== undefined && ['review', 'queuing', 'done', 'cancelled'].includes(status);
      const waiting = closing && owner !== DIRECTOR ? await openSubtasks(db, t) : [];
      const list = waiting.map((w) => `任务 #${w.id}（${w.owner_name}）`).join('、');
      if (waiting.length && status !== 'cancelled') return fail(`任务 #${t.id} 下面还有没做完的任务：${list}。先等它们完成，或者取消不需要的`);
      // the questions that came with the task are part of handing it in
      const handingIn = mine && (status === 'review' || (status === 'done' && !['review', 'queuing'].includes(t.status)));
      if (handingIn && t.questions.length !== (answers?.length ?? 0))
        return fail(
          t.questions.length
            ? `交回任务 #${t.id} 要在 answers 里按顺序逐条回答这 ${t.questions.length} 个问题：\n${renderQuestions(t.questions)}`
            : `任务 #${t.id} 没有要回答的问题，不用填 answers`,
        );
      const u = await updateTask(db, task_id, { status, progressPct: progress_pct, note }, agent.id);
      const reader = handingIn && t.questions.length && reviewer ? await getAgentByName(db, project, reviewer) : undefined;
      if (reader) {
        const say = wordsFor(org.language);
        const done = status === 'review' ? say('is done, please review it', '做完了，请审阅') : say('is done', '做完了');
        const body = [say(`Task #${u.id} “${u.title}” ${done}.`, `任务 #${u.id}「${u.title}」${done}。`), note, ...t.questions.map((q, i) => `- ${say('Q: ', '问：')}${q}\n  ${say('A: ', '答：')}${answers![i]}`)];
        await sendMessage(db, { projectId: project, from: agent.id, to: reader.id, kind: 'report', taskId: u.id, body: body.filter(Boolean).join('\n') });
      }
      const left = status === 'done' && !mine && !isDirector ? await ownWork(project, owner!).then((w) => w.commits.length, () => 0) : 0;
      return ok(
        `任务 #${u.id} → ${u.status} ${u.progress_pct}%` +
          (reader ? `\n你的回答已经发给 ${reader.name}，不用再发一条 report。` : '') +
          (left ? `\n注意：${owner} 的分支上还有 ${left} 个提交没收进你的分支。属于这个任务的，用 review_branch 看过后用 merge_branch 收进来。` : '') +
          (waiting.length ? `\n它下面还有没做完的任务：${list}。${mine ? '请一并处理' : `请让 ${owner} 一并处理`}。` : ''),
      );
    },
  );

  if (org.context.task_files) registerTaskFileTools(db, agent, org, tool);

  // ---- notebook (append-only) and shared memory ----------------------------------

  tool(
    'note_append',
    '往你的小本子里追加一条（不能修改或删除）。handoff = 交接记录（当前任务、进行到哪、下一步），新会话会自动读到最新一条；' +
      'fact / convention / pitfall / decision 是值得团队记住的东西，之后可以用 note_submit 提交给档案员。',
    {
      kind: z.enum(['handoff', 'fact', 'convention', 'pitfall', 'decision', 'note']),
      text: z.string().min(1).max(3000),
      evidence: z.string().max(500).optional().describe('依据：文件路径、提交号、测试结果、ADR'),
      task_id: z.number().int().optional(),
    },
    async ({ kind, text, evidence, task_id }) => {
      const id = await appendNote(db, { agentId: agent.id, kind, text, evidence, taskId: task_id });
      return ok(`已记下（#${id}）。`);
    },
  );

  tool(
    'note_read',
    '读你自己小本子里最近的条目（含档案员的审阅回执）。',
    { kind: z.enum(['handoff', 'fact', 'convention', 'pitfall', 'decision', 'note', 'receipt']).optional(), limit: z.number().int().min(1).max(50).default(15) },
    async ({ kind, limit }) => ok(await readNotes(db, agent.id, { kind, limit })),
  );

  tool(
    'note_submit',
    '把小本子里的几条提交给档案员审阅，通过后写进团队共同记忆（AGENTS.md）。只提交对别的 Agent 以后也有用的内容。',
    { entry_ids: z.array(z.number().int()).min(1).max(20), reason: z.string().min(1).max(300) },
    async ({ entry_ids, reason }) => {
      const n = await submitNotes(db, agent.id, entry_ids, reason);
      return ok(n ? `已提交 ${n} 条，档案员审阅后会在你的小本子里留回执。` : '没有可提交的条目（只能提交自己未提交过的，handoff 不提交）。');
    },
  );

  tool('read_shared_memory', '重读团队共同记忆的核心（和角色说明后面附的一样）和 CEO 的新决定。细节用 read_memory_topic 或 search_memory。只读。', {}, async () => {
    const m = await loadMemory(project);
    const view = m && viewFor(agent, m);
    return ok([view?.core, view?.recent && `## CEO 的新决定（原文，还没整理成规则）\n${view.recent}`].filter(Boolean).join('\n\n') || '（共同记忆还是空的）');
  });

  tool(
    'read_memory_topic',
    '读共同记忆里的主题文件（名字见「主题索引」）。只在做到相关的事时读；要交给 Worker 的，直接写进 spawn_worker 的 context.memory，不用自己先读一遍再转述。',
    { names: z.array(z.string()).min(1).max(5) },
    async ({ names }) => {
      const topics = (await loadMemory(project))?.topics ?? [];
      const unknown = names.filter((n) => !topics.some((t) => t.name === n));
      if (unknown.length) return fail(`没有这些主题：${unknown.join('、')}。现有：${topics.map((t) => t.name).join('、') || '（还没有主题文件）'}`);
      await logEvent(db, project, agent.id, 'memory.read', { names });
      return ok(topics.filter((t) => names.includes(t.name)).map((t) => t.text.trim()).join('\n\n---\n\n'));
    },
  );

  tool(
    'search_memory',
    '在全部共同记忆里搜：规则、核心、主题、CEO 决定的原文、已过时的存档。几个词用空格分开，先找全部命中的条目；搜卡号写 #45。每条结果都注明出处，标着「已过时」的不能当依据。' +
      (org.context.task_files ? '做完的任务里，做的人当时的判断（为什么这么定、试过什么没成）也搜得到：那是写下时的情况，先对照现在的代码；要看整份档案用 read_task_file。' : ''),
    { query: z.string().min(1).max(200), limit: z.number().int().min(1).max(20).default(8) },
    async ({ query, limit }) => {
      const m = await loadMemory(project);
      const judged = org.context.task_files ? await pastJudgements(db, project, org, agent.name) : [];
      const all = m ? searchMemory(m, query, Infinity, judged) : [];
      const hits = all.slice(0, limit);
      await logEvent(db, project, agent.id, 'memory.search', { query, hits: hits.length });
      const more = all.length - hits.length;
      return ok(
        [...hits.map((h) => `【${h.where}】\n${h.text}`), ...(more ? [`（还有 ${more} 条没列出来：多写一个词缩小范围，或者把 limit 调大）`] : [])].join('\n\n') ||
          '没有找到。换个说法，或少用几个词再试。',
      );
    },
  );

  tool(
    'set_preview',
    '项目里做出能在浏览器里打开的页面后，登记怎么启动它，CEO 在 Cast 里点「预览」就能看到。命令变了再登记一次。登记时会在你的工作目录里真的启动一次、打开首页、截图，再停掉；打不开就不登记，告诉你原因。',
    {
      command: z.string().trim().min(1).max(MAX_COMMAND).regex(/^[^\x00-\x1f\x7f]+$/, '写在一行里').describe('在项目文件夹里直接能跑、一直运行到被停下的命令，例如 npm run dev。端口用环境变量 PORT，或者在启动后打印本机网址'),
      dir: z.string().max(200).default('').describe('在哪个文件夹里运行，相对项目根目录；根目录留空'),
      anyway: z.string().trim().min(1).max(300).optional().describe('打不开但确定不是代码的问题（例如要连只有 CEO 电脑上才有的服务）时写原因，照样登记'),
    },
    async ({ command, dir, anyway }) => {
      const at = projectPath(paths(project).worktree(agent.name), dir || '.', org.denied_paths);
      if ('error' in at) return fail(at.error);
      if (!existsSync(join(paths(project).worktree(agent.name), at.rel))) return fail(`没有 ${dir} 这个文件夹`);
      const opened = anyway ? 'none' : await previews?.check(project, `a${agent.id}`, agent.id, { command, dir: at.rel === '.' ? '' : at.rel });
      if (opened && typeof opened === 'object' && !opened.ok) return fail(`没有登记。${openedAs(opened)}`);
      await logEvent(db, project, agent.id, 'preview.suggested', { command, dir: at.rel });
      emitChange({ projectId: project, type: 'preview' });
      if (opened && typeof opened === 'object') return ok(`已登记。${openedAs(opened)}`);
      return ok(`已登记，但没有打开过：${opened ? NOT_OPENED[opened] : '这里不能替你打开'}。确认能打开之前，不要请 CEO 看。`);
    },
  );

  if (previews) tool(
    'check_preview',
    `请 CEO 看页面之前用：真的启动一次，分别按电脑和手机的宽度打开首页和 pages 里的页面，截图，记下报错，再停掉。代码改过就要重新检查。${isDirector ? '不写 version 就检查 CEO 点「预览」会看到的那一版。' : '检查的是你工作目录里现在的版本。'}`,
    (isDirector ? checkShape : { pages: checkShape.pages }) as typeof checkShape,
    async ({ version, pages }) => {
      const now = isDirector && !version ? (await previews.standing(project))?.key : undefined;
      const opened = await previews.check(project, version ?? (now && now !== 'main' ? now : `a${agent.id}`), agent.id, undefined, pages);
      if (typeof opened === 'string') return fail(NOT_OPENED[opened]);
      return opened.ok ? ok(openedAs(opened)) : fail(openedAs(opened));
    },
  );

  if (org.permissions.access === 'listed') tool(
    'ask_permission',
    '这个项目只运行指定的命令。需要的命令因为不在清单里被拒绝、又没有别的做法时，用它向 CEO 申请：他会看到一张卡，点一下就批准并记住，对你和子 agent 都生效。不要反复重试，也不要在回复里让他去放行。',
    {
      command: z.string().trim().min(2).max(120).describe('命令开头不变的部分，例如 npm test、uv run pytest。以后这样开头的命令都允许'),
      why: z.string().trim().min(4).max(300).describe('用来做什么、不批准会怎样，一两句话，写给不懂代码的人看'),
      task_id: z.number().int().optional(),
    },
    async ({ command, why, task_id }) => {
      const no = notToAsk(command);
      if (no) return fail(no);
      if (task_id !== undefined && (await getTask(db, task_id))?.project_id !== project) return fail(`任务 ${task_id} 不存在`);
      return ok((await askPermission(db, agent, command, why, task_id)).text);
    },
  );

  tool(
    'raise_decision',
    isDirector
      ? '向 CEO 提交一张决策卡（会出现在 CEO 的 Dashboard 上）。只在满足上报条件时使用。'
      : `向${bossTitle}提交一张决策卡。${bossTitle}会自己回答，或上报给${boss === DIRECTOR ? ' CEO' : '再上一级'}。`,
    choiceCardShape,
    async (args) => {
      const parsed = choiceCard.safeParse(args);
      if (!parsed.success) return fail(`决策卡不合格：\n${formatIssues(parsed.error)}`);
      const pictures: { data: Buffer; type: string }[] = [];
      for (const { picture } of parsed.data.questions.flatMap((q) => q.options)) {
        if (picture === undefined) continue;
        const data = await optionPicture(db, agent, org, picture);
        const type = typeof data === 'string' ? null : shownType(data);
        if (typeof data === 'string' || !type) return fail(`选项的图片 ${picture}：${typeof data === 'string' ? data : '不是 PNG、JPEG、WebP 或 GIF 图片'}`);
        pictures.push({ data, type });
      }
      const d = await raiseChoice(db, agent, parsed.data, pictures);
      return ok(`已提交决策卡 #${d.id}。等待答复期间，先做不依赖它的工作。`);
    },
  );

  tool(
    'raise_open_question',
    '提交一个无法整理成选项的开放问题。必须说明为什么给不出选项。能给选项时请用 raise_decision。',
    openCardShape,
    async (args) => {
      const parsed = openCard.safeParse(args);
      if (!parsed.success) return fail(`开放问题不合格：\n${formatIssues(parsed.error)}`);
      if (isDirector) {
        const open = (await listDecisions(db, project, { level: 'ceo', status: 'open' })).filter((d) => d.kind === 'open');
        if (open.length >= 1) return fail(`CEO 已经有一个未答的开放问题（#${open[0].id}），一次只能有一个。`);
      }
      const d = await raiseOpen(db, agent, parsed.data);
      return ok(`已提交开放问题 #${d.id}。`);
    },
  );

  tool(
    'withdraw_card',
    '撤回你自己提的、还没有答复的卡：决策卡、开放问题、部署卡都可以。提了之后发现有错、情况变了、不用再问了，就马上撤回，不要留着卡请人别点。改好后再提新的；同一个分支交了新的部署卡，旧的会自动撤回，不用先撤。',
    { decision_id: z.number().int(), reason: z.string().trim().min(1).max(200).describe('一句话，会显示在撤回的卡上') },
    async ({ decision_id, reason }) => {
      const d = await getDecision(db, decision_id);
      if (!d || d.project_id !== project) return fail(`没有决策卡 #${decision_id}`);
      if (d.raised_by !== agent.id) return fail(`决策卡 #${decision_id} 不是你提的`);
      if (d.action && d.action.type !== 'deploy' && d.action.type !== ALLOW) return fail('这张卡是 Cast 自己提的，不能撤回');
      const ideas = await ideasWaitingOn(db, d.id);
      if (d.status !== 'open' || !(await withdrawCard(db, hands, d, agent.name, reason))) return fail(`决策卡 #${decision_id} 已经答复过了，撤不回来${d.kind === 'deploy' ? '。已经上线的，要改就改好后再申请一次；要退回去，CEO 可以在 设置 → 改动 里撤回上线' : ''}`);
      const holder = d.level === 'ceo' ? null : d.waiting_on ? await getAgent(db, d.waiting_on) : await getDirector(db, project);
      if (holder && holder.id !== agent.id) await sendMessage(db, { projectId: project, from: agent.id, to: holder.id, kind: 'note', taskId: d.task_id, body: wordsIn(project)(`I have taken back decision card #${d.id} “${d.title}”: ${reason}`, `决策卡 #${d.id}「${d.title}」我撤回了：${reason}`) });
      return ok(`已撤回决策卡 #${d.id}。${ideas.length ? `在等它的想法：${ideas.map((i) => `#${i}`).join('、')}，用 triage_idea 更新。` : ''}`);
    },
  );

  if (isDirector || reportsOf(org, agent.name).length) registerManagerTools(db, agent, org, tool, hands);
  if (isDirector) registerDirectorTools(db, agent, tool, previews);
  else if (reportsOf(org, agent.name).length) registerTakeOverTools(db, agent, org, tool);
  registerBranchTools(db, agent, org, tool, previews, hands);
  registerWorkerTools(db, agent, tool, hands);
  return server;
}

const checkShape = {
  pages: z.array(z.string().max(300).regex(/^\/(?![/\\])[^\s\\]*$/, '写站内地址，从 / 开始')).max(4).optional().describe('首页以外还要看的页面，例如 ["/about", "/jobs/3"]：改了哪几页就写哪几页'),
  version: z.string().regex(/^[aw]\d{1,15}$/).optional().describe('要检查别的版本时写它的编号，例如 a3（主任）或 w12（Worker）'),
};
const NOT_OPENED = {
  none: '还不知道怎么启动这个项目的页面：先用 set_preview 登记',
  ask: '这个项目只运行指定的命令，启动命令不在清单里：用 ask_permission 申请，或者等 CEO 在预览里点过「启动」',
  never: '在这台电脑上，Cast 不能替你打开：自己启动，用浏览器或 curl 确认能打开',
} as const;
const WHY_NOT: Record<string, string> = { ended: '程序一启动就退出了', silent: '程序在运行，但等不到网页', slow: '5 分钟还没启动好', gone: 'Cast 正在停止，稍后再试', page: '页面打开了，但有错误' };
// What a check has found, for the agent that asked for it.
function openedAs(c: Opened): string {
  const of = (kind: string, tell = (text: string) => text) => c.heard.filter((h) => h.kind === kind).map((h) => `${tell(h.text)}${h.page ? `（${h.page}）` : ''}`);
  const size = (text: string) => (text.startsWith('phone') ? '手机' : '电脑');
  const pageOf = (f: string) => c.pages[Number(/^page-(\d+)-/.exec(basename(f))?.[1] ?? 1) - 1];
  const many = c.pages.length > 1;
  const blank = c.heard.filter((h) => h.kind === 'empty').map((h) => h.page ?? '首页');
  const long = of('long', (l) => `${size(l)}宽度共 ${l.split(' ')[1]} 屏`);
  const list = (title: string, all: string[]) => (all.length ? [`${title}：\n${all.map((x) => `- ${x}`).join('\n')}`] : []);
  return [
    c.ok ? `页面打开过了，${c.pictures.length ? `${many ? `${c.pages.length} 个页面都` : '首页'}没有脚本错误` : `${many ? `${c.pages.length} 个页面都` : '首页'}有回应；这台电脑没能截图，没有看到页面的样子`}。` : `页面还不能给 CEO 看：${WHY_NOT[c.why ?? ''] ?? '没能打开'}。`,
    ...(blank.length ? [`${blank.join('、')}是空白的。`] : []),
    ...list('脚本错误', of('error')),
    ...list('加载失败', of('answer')),
    ...list('控制台里的错误', of('console')),
    ...list('横向超出屏幕', of('wide', (w) => `${size(w)}宽度下超出 ${w.split(' ')[1]} 像素`)),
    ...(c.why && c.why !== 'page' ? [`启动命令：${c.command}${c.dir ? `（在 ${c.dir}/ 里）` : ''}\n输出的最后几行：\n${c.lines.slice(-25).join('\n') || '（没有输出）'}`] : []),
    ...(c.why && c.fenced ? [`检查时只能读写项目里的文件。${c.unsure ? 'CEO 在预览里启动过这条命令，也许只是检查时的限制造成的。是这样的话可以请他看，但要说明这一版没有检查过。' : ''}`] : []),
    ...(c.pictures.length ? [`截图（从上到下每屏一张，逐张打开看：文字、数字、图片、每种语言对不对${long.length ? `；页面更长，${long.join('，')}，没有截完` : ''}）：\n${c.pictures.map((f) => `- ${many ? `${pageOf(f)}：` : ''}${f}`).join('\n')}`] : []),
  ].join('\n\n');
}

type ToolFn = <S extends z.ZodRawShape>(
  name: string,
  description: string,
  inputSchema: S,
  fn: (args: z.infer<z.ZodObject<S>>) => Promise<Result>,
) => unknown;

// Who has to answer a card; null = the CEO.
const holderOf = (d: { level: string; waiting_on_name: string | null }) => (d.level === 'ceo' ? null : (d.waiting_on_name ?? DIRECTOR));

// ---- for everybody with people of their own, on any level ------------------------------

function registerManagerTools(db: Db, agent: Agent, org: Org, tool: ToolFn, hands: Hands | null): void {
  const project = agent.project_id;
  const isDirector = agent.role === 'director';
  const team = reportsOf(org, agent.name).map((l) => l.name);

  tool(
    'create_task',
    isDirector
      ? `立项。不写 owner：由你自己用子 agent 完成，spawn_worker 时填上这个任务的编号。${team.length ? '写 owner：派给一位主任（对方会被唤醒）。' : ''}brief 要写清背景和边界，acceptance 写可检验的验收标准。`
      : '把你手上的一个任务拆一块，派给你的直接下级（对方会被唤醒）。对方只看得到你写在这里的内容：brief 写清背景和边界，acceptance 写可检验的验收标准，context 列出要先看的文件和你已经知道的信息，questions 写交回时要回答的问题。',
    {
      owner: isDirector ? z.string().optional().describe(team.length ? `直接下级的名字：${team.join('、')}。不写 = 你自己用子 agent 做` : '不用写：现在没有主任') : z.string().describe(`直接下级的名字：${team.join('、')}`),
      title: z.string().min(1).max(120),
      short: z.string().max(60).optional().describe(SHORT_HINT),
      brief: z.string().min(1).max(6000),
      acceptance: z.string().min(1).max(2000),
      context: taskPackShape.optional(),
      questions: questionsShape,
      parent_task_id: z.number().int().optional().describe(isDirector ? '属于哪个更大的任务' : '必填：属于你手上的哪个任务'),
    },
    async ({ owner, title, short, brief: told, acceptance, context, questions, parent_task_id }) => {
      if (owner === undefined || (isDirector && owner === agent.name)) {
        const t = await createTask(db, { projectId: project, ownerAgentId: agent.id, createdBy: agent.id, title, short: shortName(short), brief: told, acceptance, parentTaskId: parent_task_id });
        await updateTask(db, t.id, { status: 'doing' }, agent.id);
        return ok(`已立项：任务 #${t.id}，由你自己完成：用 spawn_worker 派子 agent（task_id: ${t.id}）。`);
      }
      const to = await getAgentByName(db, project, owner);
      if (!to || to.role !== 'lead') return fail(`没有名为 ${owner} 的下级。你能派活给：${team.join('、')}`);
      const theirs = managerOf(org, owner);
      if (theirs !== agent.name) return fail(`${owner} 归 ${theirs} 管，不能越级派活。你能派活给：${team.join('、')}`);
      const parent = parent_task_id === undefined ? undefined : await getTask(db, parent_task_id);
      if (parent_task_id !== undefined && parent?.project_id !== project) return fail(`任务 ${parent_task_id} 不存在`);
      // so that from any task of the director's one can follow the work down to the last level
      if (!isDirector && (parent?.owner_agent_id !== agent.id || ['done', 'cancelled'].includes(parent.status)))
        return fail('parent_task_id 要填你自己手上还没完成的任务：派下去的活都是它的一部分');
      // in the worktree of the owner now or from the start of the next turn on; else on the branch of whoever hands it out
      const [trunk, target, mine] = [trunkOf(org, owner), leadBranch(owner), leadBranch(agent.name)];
      const has = (rev: string, path: string) => git(paths(project).repo, 'cat-file', '-e', `${rev}:${path}`).then(() => true, () => false);
      const inReach = async (path: string) => {
        if ((await has(trunk, path)) || (await has(target, path))) return { how: '' };
        if (await has(mine, path)) return { how: `（还没有上线，只在 ${mine} 分支上：用 \`git show ${mine}:${path}\` 看）` };
        return { error: `找不到 ${path}：${[...new Set([trunk, target, mine])].join('、')} 这几个分支上都没有。刚写好的先提交；路径从项目根目录写起` };
      };
      const topics = context?.memory.length ? ((await loadMemory(project))?.topics ?? []).map((m) => m.name) : [];
      const pack = context ? await renderPack(context, paths(project).repo, org.denied_paths, topics, inReach) : { text: '' };
      if ('error' in pack) return fail(pack.error);
      if (context?.memory.length) await logEvent(db, project, agent.id, 'memory.read', { names: context.memory, for: owner });
      const brief = pack.text ? `${told}\n\n${pack.text}` : told;
      const t = await createTask(db, {
        projectId: project,
        ownerAgentId: to.id,
        createdBy: agent.id,
        title,
        short: shortName(short),
        brief,
        acceptance,
        questions,
        parentTaskId: parent_task_id,
      });
      await sendMessage(db, {
        projectId: project,
        from: agent.id,
        to: to.id,
        kind: 'assign',
        taskId: t.id,
        body:
          wordsIn(project)(`New task #${t.id}: ${title}\n\n## Brief\n${brief}\n\n## Acceptance criteria\n${acceptance}`, `新任务 #${t.id}：${title}\n\n## 说明\n${brief}\n\n## 验收标准\n${acceptance}`) +
          (questions.length ? wordsIn(project)(`\n\n## To answer when you hand it in\n${renderQuestions(questions)}\n(one by one, in this order, in the answers of update_task)`, `\n\n## 交回时要回答\n${renderQuestions(questions)}\n（交审时在 update_task 的 answers 里按顺序逐条回答）`) : ''),
      });
      return ok(`已立项：任务 #${t.id}，已派给 ${owner}。`);
    },
  );

  // The task, if it is this agent's to stop or change.
  const toChange = async (id: number) => {
    const t = await getTask(db, id);
    if (!t || t.project_id !== project) return `任务 ${id} 不存在`;
    if (!isOpen(t)) return `任务 #${id} 已经是 ${t.status} 了`;
    const owner = t.owner_agent_id === null ? null : (await getAgent(db, t.owner_agent_id))!.name;
    const boss = owner === null || owner === DIRECTOR ? DIRECTOR : managerOf(org, owner);
    return boss === agent.name ? t : `任务 #${id} 由 ${boss} 派出，要停或要改请找对方`;
  };

  tool(
    'stop_task',
    '马上停掉一个任务：它下面的子任务一起取消，正在为它干活的主任和子 agent 会被打断。CEO 说不做了、方向变了时用。',
    { task_id: z.number().int(), reason: z.string().min(1).max(300).describe('一句话，会写进任务，也会告诉干活的人') },
    async ({ task_id, reason }) => {
      const t = await toChange(task_id);
      if (typeof t === 'string') return fail(t);
      const { tasks, workers } = await stopTask(db, hands, t, agent, reason);
      return ok(`已停止：${tasks.map((id) => `任务 #${id}`).join('、')}${workers.length ? `；子 agent ${workers.map((id) => `#${id}`).join('、')} 已结束，用不上的分支用 discard_worker 丢掉` : ''}。`);
    },
  );

  tool(
    'change_task',
    '改一个已经派出去的任务，马上生效：干活的人会被打断，收到新的内容后在已有的基础上接着做。只写要换掉的部分，写了就整段替换。',
    {
      task_id: z.number().int(),
      what: z.string().min(1).max(500).describe('一句话说清改了什么、为什么'),
      title: z.string().min(1).max(120).optional(),
      short: z.string().max(60).optional().describe(`改了 title 就一起写。${SHORT_HINT}`),
      brief: z.string().min(1).max(6000).optional(),
      acceptance: z.string().min(1).max(2000).optional(),
    },
    async ({ task_id, what, short, ...change }) => {
      const t = await toChange(task_id);
      if (typeof t === 'string') return fail(t);
      if (!Object.values(change).some(Boolean)) return fail('title、brief、acceptance 至少写一个；只是补充一句话就用 send_message');
      const now = await changeTask(db, hands, t, agent, { ...change, short: shortName(short) }, what);
      const { rows } = await db.query(`SELECT id FROM workers WHERE task_id = $1 AND lead_id = $2 AND status IN ('queued', 'running') ORDER BY id`, [now.id, agent.id]);
      const mine = rows.length ? `。子 agent ${rows.map((w) => `#${w.id}`).join('、')} 还在按原来的要求做：影响它的话，用 discard_worker 停掉，重新派` : '';
      return ok(`任务 #${now.id} 已经改了${now.owner_agent_id === agent.id ? mine : '，对方马上会看到'}。`);
    },
  );

  tool(
    'list_decisions',
    '列出交到你这里或经过你手的决策卡（含完整内容）。waits_on=me 是等你回答的，waits_on=ceo 是在等 CEO 的。',
    { waits_on: z.enum(['me', 'ceo']).optional(), status: z.enum(['open', 'answered', 'defaulted', 'rework']).default('open') },
    async ({ waits_on, status }) => {
      const cards = await listDecisions(db, project, { status });
      return ok(
        cards.filter((d) => {
          const holder = holderOf(d);
          if (waits_on === 'me') return holder === agent.name;
          return (waits_on !== 'ceo' || holder === null) && cardReached(org, agent.name, d.raised_by_name, holder);
        }),
      );
    },
  );

  const waitsOnMe = (d: { level: string; waiting_on: number | null }) => d.level !== 'ceo' && (d.waiting_on === null ? isDirector : d.waiting_on === agent.id);

  tool(
    'resolve_decision',
    `直接回答${isDirector ? '主任' : '下级'}提交的决策卡（在你的权限内），或用 rework 打回。部署卡不能由你批准，只能上报 CEO 或打回。`,
    {
      decision_id: z.number().int(),
      answers: answerSchema.shape.answers,
      text: answerSchema.shape.text,
      rework: answerSchema.shape.rework,
    },
    async ({ decision_id, ...answer }) => {
      const d = await getDecision(db, decision_id);
      if (!d || d.project_id !== project || d.status !== 'open') return fail('没有这张未决的决策卡');
      if (!waitsOnMe(d)) return fail(d.level === 'ceo' ? '这张卡在等 CEO，你不能代答' : '这张卡在等别人回答，你不能代答');
      if (d.kind === 'deploy' && answer.rework === undefined)
        return fail('部署必须由 CEO 批准：用 escalate_decision 上报，或用 rework 打回');
      const err = checkAnswer(d, answer);
      if (err) return fail(err);
      await answerDecision(db, d, answer, agent);
      return ok('已答复，已通知提交人。');
    },
  );

  tool(
    'escalate_decision',
    `把${isDirector ? '主任' : '下级'}提交的决策卡上报给${isDirector ? ' CEO' : '你的上级'}，可附上你的意见。`,
    {
      decision_id: z.number().int(),
      note: z.string().max(800).default(''),
      default_after_hours: z.number().positive().max(336).optional().describe('仅当所有问题都有可逆的默认选项时可设；只在上报给 CEO 时有效'),
    },
    async ({ decision_id, note, default_after_hours }) => {
      const d = await getDecision(db, decision_id);
      if (!d || d.project_id !== project || d.status !== 'open') return fail('没有这张未决的决策卡');
      if (!waitsOnMe(d)) return fail(d.level === 'ceo' ? '这张卡已经在等 CEO 了' : '这张卡在等别人回答，不用你上报');
      if (default_after_hours !== undefined) {
        if (d.kind !== 'choice' || d.card.questions.some((q: any) => q.default_option === undefined))
          return fail('这张卡不是每个问题都有默认选项，不能设超时默认');
      }
      const deadline = default_after_hours ? new Date(Date.now() + default_after_hours * 3600_000) : null;
      const to = await escalate(db, d, agent, note, deadline);
      return ok(`已上报${to ? `给 ${to.name}` : ' CEO'}：决策卡 #${decision_id}。`);
    },
  );
}

// ---- the file of a task (task-file.ts) ---------------------------------------------

function registerTaskFileTools(db: Db, agent: Agent, org: Org, tool: ToolFn): void {
  const isDirector = agent.role === 'director';
  const nameOfOwner = async (t: Task) => (t.owner_agent_id === null ? null : (await getAgent(db, t.owner_agent_id))?.name ?? null);
  // the task, or why it is not for this agent to see
  const readable = async (id: number): Promise<Task | string> => {
    const t = await getTask(db, id);
    if (!t || t.project_id !== agent.project_id) return `任务 ${id} 不存在`;
    if (mayRead(org, agent.name, await nameOfOwner(t))) return t;
    return `任务 #${id} 是别的组的任务，要看就问你的上级 ${managerOf(org, agent.name)}`;
  };

  tool(
    'update_task_file',
    '更新任务档案里的「判断」：只写协调器查不到、但接手的人必须知道的。改了哪些文件、有哪些提交、测试过没过、子 agent 交回了什么，协调器会自己填，不要写。' +
      `没写的栏保留上次的内容，写了就替换那一栏，写空字符串就清掉。三栏合计不超过 ${MAX_JUDGEMENT} 字。`,
    {
      task_id: z.number().int(),
      tried: z.string().max(MAX_JUDGEMENT).optional().describe('试过、没成的办法，和没成的原因'),
      decided: z.string().max(MAX_JUDGEMENT).optional().describe('为什么选现在这个做法'),
      next: z.string().max(MAX_JUDGEMENT).optional().describe('下一步做什么，在等谁的什么'),
    },
    async ({ task_id, ...given }) => {
      const t = await getTask(db, task_id);
      if (!t || t.project_id !== agent.project_id) return fail(`任务 ${task_id} 不存在`);
      if (t.owner_agent_id !== agent.id && !(isDirector && t.owner_agent_id === null)) return fail(`任务 #${task_id} 不是你在做的任务，判断由做它的人写`);
      if (Object.values(given).every((v) => v === undefined)) return fail('三栏至少写一栏');
      const before = await lastJudgement(db, task_id);
      const j = { tried: (given.tried ?? before?.tried ?? '').trim(), decided: (given.decided ?? before?.decided ?? '').trim(), next: (given.next ?? before?.next ?? '').trim() };
      if (!j.next) return fail('还没有写过下一步：next 要写');
      const size = j.tried.length + j.decided.length + j.next.length;
      if (size > MAX_JUDGEMENT)
        return fail(`三栏合计 ${size} 字，超过 ${MAX_JUDGEMENT} 字（试过没成 ${j.tried.length}，为什么这么定 ${j.decided.length}，下一步 ${j.next.length}，没写的栏按上次的算）。只留接手的人用得上的`);
      await writeJudgement(db, agent, t, await currentRun(db, agent.id), j);
      return ok(`任务 #${task_id} 的档案已更新（判断共 ${size} 字）。`);
    },
  );

  tool(
    'read_task_file',
    '看一个任务的档案：目标、现在做到哪（提交、文件、测试、子 agent 的结论，由协调器从 Git 和日志里取）、做的人的判断。能看同组和下级的任务。',
    { task_id: z.number().int() },
    async ({ task_id }) => {
      const t = await readable(task_id);
      return typeof t === 'string' ? fail(t) : ok(renderTaskFile(await taskFile(db, t)));
    },
  );

  tool(
    'read_task_log',
    '在一个任务的完整日志里查当时的经过（只在档案不够用时用）。只写 task_id：列出做过它的每一轮；写 query：在日志里找这个词；写 turn：看那一轮的步骤；写 turn 和 step：看那一步的全文。',
    {
      task_id: z.number().int(),
      turn: z.string().max(30).optional().describe('哪一轮，例如 run-12 或 w-34'),
      query: z.string().max(200).optional().describe('要找的词，原样匹配，不分大小写'),
      step: z.number().int().min(1).optional().describe('第几步，要和 turn 一起写'),
      before: z.number().int().min(2).optional().describe('只看这一步之前的步骤'),
      max_chars: z.number().int().min(200).max(MAX_SHOWN).default(3000),
    },
    async ({ task_id, turn, query, step, before, max_chars }) => {
      const t = await readable(task_id);
      if (typeof t === 'string') return fail(t);
      if (step !== undefined && !turn) return fail('step 要和 turn 一起写');
      const r = await lookIntoLog(db, t, { turn, query, step, before, maxChars: max_chars });
      return 'error' in r ? fail(r.error) : ok(r.text);
    },
  );
}

// ---- for a lead with people of its own: their code comes in through its branch ----------

function registerTakeOverTools(db: Db, agent: Agent, org: Org, tool: ToolFn): void {
  const project = agent.project_id;
  const p = paths(project);
  const branch = leadBranch(agent.name);
  const worktree = p.worktree(agent.name);
  const team = reportsOf(org, agent.name);
  const owner = z.enum(team.map((l) => l.name) as [string, ...string[]]).describe('直接下级的名字');
  const ADRIFT = (who: string) => `${who} 的分支被改写过，已经不是接在你的分支上。请对方先调用 sync_branch，再重新交审`;

  tool(
    'review_branch',
    '看直接下级的分支上还没收进你分支的改动：提交、文件、有没有超出对方的范围，以及 diff。确认后用 merge_branch 收下。',
    {
      owner,
      files: z.array(z.string()).max(20).optional().describe('只看这几个文件的 diff；不写就是全部'),
      max_chars: z.number().int().min(200).max(20_000).default(6000).describe('diff 最多多少字'),
    },
    async ({ owner, files, max_chars }) => {
      const w = await ownWork(project, owner);
      if (w.adrift) return fail(ADRIFT(owner));
      const dirty = w.dirty.length ? `\n⚠️ 对方还有没提交的改动，不在下面：${w.dirty.slice(0, 20).join('、')}` : '';
      if (!w.commits.length) return ok(`${owner} 的分支上没有新的提交。${dirty}`);
      const owns = team.find((l) => l.name === owner)!.owns;
      const inside = matching(w.files, owns);
      const outside = owns.length ? w.files.filter((f) => !inside.includes(f)) : [];
      const hits = matching(w.files, org.protected_paths);
      const diff = await git(p.repo, 'diff', w.base, w.sha, '--', ...(files ?? []));
      return ok(
        [
          `${owner} 的分支停在 ${w.sha.slice(0, 10)}，有 ${w.commits.length} 个提交还没收进 ${branch}：`,
          ...w.commits.map((c) => `- ${c}`),
          `改动文件（${w.files.length}）：${w.files.slice(0, 40).join('、')}${w.files.length > 40 ? ' …' : ''}`,
          outside.length && `⚠️ 超出对方负责的范围：${outside.slice(0, 20).join('、')}`,
          hits.length && `⚠️ 涉及受保护路径：${hits.slice(0, 20).join('、')}`,
        ]
          .filter(Boolean)
          .join('\n') +
          dirty +
          `\n\n${diff.length > max_chars ? `${diff.slice(0, max_chars)}\n…（还有 ${diff.length - max_chars} 字：用 files 只看几个文件，或调大 max_chars）` : diff}` +
          `\n\n同意就用 merge_branch(owner: ${owner}, sha: ${w.sha.slice(0, 10)}) 收下；要返工就把任务设回 doing，并说明改什么。`,
      );
    },
  );

  tool(
    'merge_branch',
    `把直接下级的提交收进你的分支 ${branch}，只收到你审过的那个提交为止。收完在你的工作区里跑一遍测试。有冲突时不会改动你的分支。`,
    { owner, sha: z.string().regex(/^[0-9a-f]{7,40}$/).describe('你审过的最后一个提交，review_branch 会告诉你') },
    async ({ owner, sha: seen }) => {
      if ((await git(worktree, 'status', '--porcelain')).trim()) return fail('你的工作区有未提交的改动：先提交或收好再合并');
      if ((await git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD')) !== branch) return fail(`你的工作区现在不在 ${branch} 上（可能 rebase 到一半），先处理完再合并`);
      const w = await ownWork(project, owner);
      if (w.adrift) return fail(ADRIFT(owner));
      const own = (await git(p.repo, 'rev-list', `${w.base}..${w.sha}`)).split('\n');
      const sha = own.find((c) => c.startsWith(seen));
      if (!sha) return fail(`${seen} 不在 ${owner} 还没收下的提交里：可能已经收过，或者对方改写了提交。先用 review_branch 再看一遍`);
      const r = await takeOver(project, agent.name, owner, sha);
      if ('conflict' in r)
        return fail(`和你的分支有冲突，没有合并：${r.conflict.join('、')}。请 ${owner} 先调用 sync_branch 解决冲突、跑过测试，再重新交审`);
      return ok(
        r.taken.length
          ? `已收进 ${branch}（${r.taken.length} 个提交）：\n${r.taken.map((c) => `- ${c}`).join('\n')}\n先跑一遍测试，再把对方的任务设为 done。`
          : `${owner} 的这些改动你的分支里已经有了，没有新的提交。`,
      );
    },
  );
}

// What a message to the CEO comes to: Chinese characters, and words of other languages. Code and tables are not for reading through.
export const lengthOf = (text: string): number => {
  const prose = text.replace(/```[\s\S]*?(```|$)/g, '').replace(/^\s*\|.*$/gm, '');
  return (prose.match(/\p{Script=Han}/gu)?.length ?? 0) + (prose.match(/[\p{L}\p{N}][\p{L}\p{N}'._/-]*/gu)?.filter((w) => !/\p{Script=Han}/u.test(w)).length ?? 0);
};
const MAX_REPLY = 300;

// Whether a message asks the CEO to look at the page, in one of its clauses; only to speak of the preview is no such
// thing. What is unclear goes out: whoever asks for a look says so with `preview`, too.
const LOOK = [
  /(点开?|打开|点击|进入?|去|看看?|请看).{0,6}预览/, /预览.{0,12}(看一?下|看看|请看|能看|可以看|看得到|看到|确认|验收)/, /预览.{0,6}(准备好|好了|更新了|已更新)/,
  /\b(open|click|press|hit|see|check|view|look at|have a look)\b.{0,30}\bpreview\b/i, /\bpreview\b.{0,20}\b(is|it's) (now )?(ready|up|updated|live)\b/i,
];
const NOT_NOW = /以后|将来|下次|之后|不要|先别|还不能|还没|没有|不受|不影响|功能|检查|\b(later|not|never|don't|can't|isn't|feature|unaffected|once|after)\b/i;
export const asksToLook = (text: string): boolean => text.split(/[。！？!?；;，,：\n]|\.\s/).some((s) => LOOK.some((r) => r.test(s)) && !NOT_NOW.test(s));

function registerDirectorTools(db: Db, agent: Agent, tool: ToolFn, previews: Previews | null): void {
  const project = agent.project_id;

  // What has come in since it last looked may make out of date what it is about to tell the CEO. It hears so once for
  // each of the two; after that the same may go out as it is.
  const outOfDate = async (what: 'reply' | 'briefing'): Promise<Result | null> => {
    const news = await unreadNews(db, agent.id);
    const newest = news.at(-1)?.id;
    if (newest === undefined || (await lastEvent(db, project, `${what}.held`, { newest }))) return null;
    await logEvent(db, project, agent.id, `${what}.held`, { newest });
    const heads = news.slice(-5).map((m) => `- ${m.from_name ?? 'coordinator'}：${firstOf(m.body, HEAD_CHARS)}`);
    return fail(`还没有发出：有 ${news.length} 条你没读过的消息${news.length > 5 ? '，最新的 5 条' : ''}：\n${heads.join('\n')}\n和${what === 'reply' ? '这句话' : '这份汇报'}有关，就先用 get_inbox 看全文，改好再发；无关就原样再发一次。`);
  };

  tool(
    'reply',
    '在对话里对 CEO 说话，他马上能看到。他说了什么、问了什么，都用它回答；有他要知道的结果也用它说。他只看得到你用 reply 说的话，看不到你的其他输出。第一句就是结论，只说三件事里有的：做好了什么、要他定什么、哪里卡住。需要他选择或批准的，提决策卡，不要写在这里。',
    { text: z.string().min(1).max(4000).describe(`Markdown。先说结论，再说必要的细节，${MAX_REPLY} 字以内`), task_id: z.number().int().optional().describe('说的是哪个任务'),
      answers: z.array(z.number().int()).describe('回应的是 CEO 的第几句（他每句话前面写着），可以一次回应几句；他没有问、你主动说的写 []'),
      files: z.array(z.string().min(1).max(500)).max(MAX_FILES).optional().describe('直接放进对话给他看的东西：图片、表格（csv）、文档、音视频、单个网页文件。写你工作目录里的路径，或 "#12"（子 agent 12 画好的图片）；"preview" 是 check_preview 刚截的图'),
      preview: z.enum(['ready', 'not_ready']).optional().describe('请他看页面时写 ready：要先用 check_preview 打开过现在这一版。页面还不能看写 not_ready。只是提到预览不用写'),
      detailed: z.boolean().optional().describe('他明确要详细说明时才写 true') },
    async ({ text, task_id, answers, files, preview, detailed }) => {
      if (task_id !== undefined && (await getTask(db, task_id))?.project_id !== project) return fail(`任务 ${task_id} 不存在`);
      const length = lengthOf(text);
      if (!detailed && length > MAX_REPLY) return fail(`没有发出：${length} 字，太长。压到 ${MAX_REPLY} 字以内，只留做好了什么、要他定什么、哪里卡住；过程和细节不用说，真要给他的放进文件`);
      const held = await outOfDate('reply');
      if (held) return held;
      const at = preview === 'not_ready' || !(preview || asksToLook(text)) ? null : await previews?.standing(project);
      if (at && !at.checked)
        return fail(`没有发出：CEO 点「预览」会看到 ${at.who === 'main' ? '已上线的版本' : `${at.who ?? '主任'} 的版本（${at.key}）`}，它${at.failed ? '上次检查没有通过' : '改过以后还没有打开过'}。先用 check_preview 检查，有问题就修好再请他看；一时修不好，或者这句话不是请他看页面，写 preview: "not_ready"`);
      if (at && !answers.length && (await lastEvent(db, project, 'preview.offered', { state: at.state })))
        return fail('没有发出：同一版已经请他看过了，之后没有改动。不要再催，等他回话；有别的事就只说那件事');
      const sent: Upload[] = [];
      for (const path of files ?? []) {
        if (path === 'preview') {
          const last = await lastEvent(db, project, 'preview.checked', { ok: true });
          const picture = last?.payload.pictures?.[0];
          if (!picture || !existsSync(picture)) return fail('还没有截图：先用 check_preview');
          sent.push({ name: 'preview.png', data: readFileSync(picture).toString('base64') });
          continue;
        }
        const file = await fileToSend(db, agent, loadOrg(project), path);
        if (typeof file === 'string') return fail(`${path}：${file}`);
        sent.push(file);
      }
      const left = await answer(db, project, await currentRun(db, agent.id), answers, { text, taskId: task_id, files: sent });
      if (at) await logEvent(db, project, agent.id, 'preview.offered', { state: at.state });
      return ok(left.length ? `已发给 CEO。他还有话你没有回应，处理完再结束这一轮（全文已经给过你）：\n${left.map((s) => `- 第 ${s.id} 句：${firstOf(s.text || '（只有附件）', HEAD_CHARS)}`).join('\n')}` : '已发给 CEO。');
    },
  );

  tool(
    'keep_for_later',
    '把 CEO 说“以后再做”的事记进以后再做的清单。清单里的事不要自己开始：CEO 点了开始，会作为一条新消息发给你。',
    { text: z.string().min(1).max(2000).describe('照他的意思写，以后单独看也能明白') },
    async ({ text }) => {
      await keepForLater(db, project, text, [], agent.id);
      return ok('已经记进“以后再做”。');
    },
  );

  tool('list_later', '列出“以后再做”的清单。只供参考，不要自己开始。', {}, async () => {
    const all = await laterIdeas(db, project);
    return ok(all.length ? all.map(({ id, text, created_at }) => ({ id, text, since: created_at })) : '清单是空的。');
  });

  tool(
    'read_ceo_rules_draft',
    '取出档案员整理的 CEO 规则改动：每条新规则下面附着它引用的卡片原文，供你逐条核对。改动多时分几页，每页都要看。',
    { page: z.number().int().min(1).default(1) },
    async ({ page }) => {
      const draft = await rulesDraft(project);
      if (!draft) return ok('没有等你核对的整理稿。');
      const pages = [''];
      for (const item of draft.items) {
        if (pages.at(-1) && pages.at(-1)!.length + item.length > DRAFT_PAGE_CHARS) pages.push('');
        pages[pages.length - 1] += `${item}\n\n`;
      }
      if (page > pages.length) return fail(`只有 ${pages.length} 页`);
      return ok(`整理稿版本 ${draft.hash}，共 ${draft.items.length} 处改动，第 ${page}/${pages.length} 页：\n\n${pages[page - 1].trim()}`);
    },
  );

  tool(
    'review_ceo_rules',
    '核对完整理稿后给出结论。approve = true：所有改动都忠于原文，马上生效；false：退回给档案员，note 里写清楚哪条错了、原文是什么意思。',
    { draft: z.string().describe('整理稿版本'), approve: z.boolean(), note: z.string().max(1500).default('') },
    async ({ draft, approve, note }) => {
      if (!approve && !note.trim()) return fail('退回时要写清楚哪条错了');
      const r = await resolveRulesDraft(project, draft, approve);
      if ('error' in r) return fail(r.error);
      await logEvent(db, project, agent.id, 'memory.rules', { draft, approve });
      if (!approve) {
        const archivist = await getAgentByName(db, project, 'archivist');
        if (archivist)
          await sendMessage(db, { projectId: project, from: agent.id, to: archivist.id, kind: 'report', body: wordsIn(project)(`The draft ${draft} of the CEO's rules was sent back. Correct it in CEO.md and publish again:\n${note}`, `CEO 规则的整理稿 ${draft} 退回，请在 CEO.md 里改好后再发布：\n${note}`) });
      }
      return ok(approve ? `已生效（共同记忆 ${r.rev}）。` : '已退回给档案员。');
    },
  );

  tool(
    'publish_briefing',
    '发布给 CEO 的汇报（替换 Dashboard 上的上一份）。只写进度；决策卡会单独显示，不要在这里重复。',
    {
      progress_md: z
        .string()
        .min(1)
        .max(4000)
        .describe('Markdown：每位主任一行的进度表（立项/进度/状态/一句话），然后是“本期完成”和“风险”'),
      open_question: z.string().max(500).optional().describe('可选，最多一个开放问题的一句话摘要'),
    },
    async ({ progress_md, open_question }) => {
      const held = await outOfDate('briefing');
      if (held) return held;
      await publishBriefing(db, project, { progressMd: progress_md, openQuestion: open_question });
      return ok('汇报已更新。');
    },
  );

  tool(
    'list_ideas',
    '列出 CEO 想法箱里的想法。带附件的会列出文件路径：用 Read 打开（文本、Markdown、PDF、图片都能直接读）。需要主任处理时，把路径写进任务说明，主任也能读。',
    { only_new: z.boolean().default(true) },
    async ({ only_new }) => {
      const ideas = await listIdeas(db, project, only_new);
      const files = await attachmentsOf(db, 'idea', ideas.map((i) => i.id));
      return ok(
        ideas.map((i) => ({
          ...i,
          attachments: (files.get(i.id) ?? []).map((a) => ({ name: a.filename, type: a.mime, size: a.size, path: a.path })),
        })),
      );
    },
  );

  tool(
    'triage_idea',
    '处理一条想法：planned=已立项（填 task_id），merged=并入已有任务，answered=他在提问或告诉你一件事，note 就是回复、没有别的要做，clarify=有问题要 CEO 回答（先提决策卡，把编号填进 decision_id；他答复后再更新一次状态），rejected=建议不做（写理由），ceo=CEO 自己在做。',
    {
      idea_id: z.number().int(),
      status: z.enum(['planned', 'merged', 'answered', 'clarify', 'rejected', 'ceo']),
      note: z.string().min(1).max(500),
      task_id: z.number().int().optional(),
      decision_id: z.number().int().optional().describe('clarify 必填：等 CEO 答复的决策卡编号'),
    },
    async ({ idea_id, status, note, task_id, decision_id }) => {
      if (status === 'clarify') {
        const d = decision_id === undefined ? null : await getDecision(db, decision_id);
        if (d?.project_id !== project || d.level !== 'ceo' || d.status !== 'open')
          return fail('clarify 只用于有问题等 CEO 回答：先提决策卡，再把还没答复的那张卡的编号填进 decision_id。没有问题要问，只是回复他，就用 answered。');
      }
      const done = await triageIdea(db, project, idea_id, { status, note, taskId: task_id, decisionId: status === 'clarify' ? decision_id : null }, agent.id);
      return done ? ok('已处理。') : fail(`没有想法 #${idea_id}，或者 CEO 已经把它收掉了，不用再处理。`);
    },
  );

  tool(
    'propose_full_compression',
    '向 CEO 提一张决策卡，建议对共同记忆做一次全局压缩（T4）：核心只留项目骨架，其余搬进主题文件。只在一个大阶段结束时用（例如一整条路线做完并稳定上线，它的细节以后很少用到）；记忆超预算时协调器会自己提。',
    { reason: z.string().min(10).max(400).describe('哪个阶段结束了，哪些内容以后很少用到；写给 CEO 看，用大白话') },
    async ({ reason }) => {
      const r = await offerFullCompression(db, loadOrg(project), agent, reason);
      return 'error' in r ? fail(r.error) : ok(`已提交决策卡 #${r.id}。CEO 批准后协调器会直接叫档案员去做，你不用跟进。`);
    },
  );
}

// The repository of a project as people know it, like github.com/name/project; null: a folder on this computer.
export function repoName(url: string): string | null {
  if (!url || /^(file:|[./~\\]|[A-Za-z]:[\\/])/.test(url)) return null;
  const [, host, path] = /^(?:[a-z+]+:\/\/)?(?:[^/@]*@)?([^/:]+)(?::\d+(?=\/))?[/:]\/?(.*?)(?:\.git)?\/*$/.exec(url) ?? [];
  return host ? `${host}/${path}` : '远程仓库';
}
const repoOf = async (dir: string) => repoName((await git(dir, 'remote', 'get-url', 'origin').catch(() => '')).trim());

// Where a push has gone: what happens to it there is not the same everywhere.
async function whereTo(worktree: string): Promise<string> {
  const host = (await repoOf(worktree))?.split('/')[0];
  if (!host) return '这台电脑上的仓库。没有 CI，测试要自己跑。';
  const ci = ['.github/workflows', '.gitlab-ci.yml', '.gitea/workflows'].some((f) => existsSync(join(worktree, f)));
  return ` ${host}。${ci ? 'CI 会跑测试，等它通过。' : '项目里没有 CI 配置，测试要自己跑。'}`;
}

// ---- for whoever has a branch: how it gets out of there --------------------------------

function registerBranchTools(db: Db, agent: Agent, org: Org, tool: ToolFn, previews: Previews | null, hands: Hands | null): void {
  const project = agent.project_id;
  const isDirector = agent.role === 'director';
  const p = paths(project);
  const branch = leadBranch(agent.name);
  const worktree = p.worktree(agent.name);
  const to = org.branch; // where a release goes

  // for the card of a release: whether anybody has opened the page as it is now
  const lookedAt = async (sha: string, words: ReturnType<typeof wordsFor>): Promise<string[]> => {
    const key = `a${agent.id}`;
    if (!(await previews?.standing(project, key))) return [];
    const last = await previews!.checkedAs(project, (await git(p.repo, 'rev-parse', `${sha}^{tree}`)).trim());
    const title = words('**Page:** ', '**页面**：');
    if (!last) return [`⚠️ ${title}${words('not opened since the last change', '最后一次改动后没有打开检查过')}`];
    return [last.payload.ok ? `${title}${words('opened at computer and phone width, no errors', '已按电脑和手机宽度打开，没有错误')}` : `⚠️ ${title}${words('opened with errors', '打开时有错误')}`];
  };

  tool(
    'push_branch',
    `把你的分支 ${branch} 推送到项目的远程仓库，不会上线。推送前先提交。`,
    {},
    async () => {
      const s = await summarizeBranch(p.repo, worktree, branch, liveRef(org));
      if (s.dirty.length) return fail(`还有未提交的改动：\n${s.dirty.join('\n')}`);
      const out = await pushBranch(worktree, branch);
      return ok(`已推送 ${branch}（${s.commits.length} 个提交领先 ${to}）到${await whereTo(worktree)}\n${out}`);
    },
  );

  // One way out per branch of the tree: everybody further down goes live with their superior's code.
  const superior = managerOf(org, agent.name);
  if (superior !== null && superior !== DIRECTOR) {
    tool(
      'sync_branch',
      `把你自己的提交接到上级 ${superior} 的分支的最新位置后面。开始新任务前、交审前各调用一次。先提交你的改动。`,
      {},
      async () => {
        const dirty = (await git(worktree, 'status', '--porcelain')).trim();
        if (dirty) return fail(`先提交你的改动，再同步：\n${dirty}`);
        if ((await git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD')) !== branch) return fail('上一次 rebase 还没做完：先做完，再调用 sync_branch');
        const r = await syncBranch(project, org, agent.name);
        if ('conflict' in r)
          return fail(
            `和 ${superior} 的最新改动有冲突，你的分支没有动：${r.conflict.join('、')}。请自己解决：\n` +
              `1. git rebase --onto ${r.onto.slice(0, 12)} ${r.base.slice(0, 12)}\n2. 改好冲突的文件，git add，再 git rebase --continue\n3. 跑测试，然后再调用一次 sync_branch`,
          );
        return ok(`${r.moved ? `已接到 ${superior} 的最新位置后面` : `已经在 ${superior} 的最新位置上`}，你有 ${r.own} 个还没被收下的提交。${r.moved && r.own ? '跑一遍测试再继续。' : ''}`);
      },
    );
    return;
  }

  tool(
    'request_deploy',
    `申请把你的分支部署到 ${to}${to === 'main' ? '（= 生产部署）' : ''}。${loadOrg(project).permissions.release === 'auto' ? '交叉审查没有必须修的问题就自动上线。' : `会生成部署卡交给${isDirector ? '' : '总监，最终由 '}CEO 批准。`}分支必须已提交、已推送、能快进 ${to}。`,
    {
      summary: z.string().min(1).max(1500).describe('这次部署包含什么、为什么现在部署'),
      test_result: z.string().min(1).max(800).describe('你本地跑的测试/检查及结果'),
      rollback: z.string().min(1).max(500).describe('出问题时怎么回滚'),
      adr_path: z.string().optional(),
      task_id: z.number().int().optional(),
    },
    async ({ summary, test_result, rollback, adr_path, task_id }) => {
      const org = loadOrg(project);
      const s = await summarizeBranch(p.repo, worktree, branch, liveRef(org));
      if (s.dirty.length) return fail(`还有未提交的改动：\n${s.dirty.join('\n')}`);
      if (!s.commits.length) return fail(`分支没有领先 ${to} 的提交，没什么可部署的`);
      const others = await borrowed(project, org, agent.name);
      if (others.length) return fail(`你的分支还接在原来上级的代码后面，这些提交不是你的，不能跟着上线：\n${others.join('\n')}\n先结束本轮：下一轮开始前，协调器会把你自己的提交接到 ${to} 上。`);
      if (!s.fastForward && isDirector) return fail(`${to} 有你分支里没有的提交。先结束本轮：下一轮开始前，协调器会把你的分支接到 ${to} 后面，然后重新跑一遍测试再申请`);
      if (!s.fastForward) return fail(`${to} 有你分支里没有的提交：先 git fetch && git rebase ${liveRef(org)}，测试通过后 push_branch 再申请`);
      const remote = await git(p.repo, 'rev-parse', `origin/${branch}`).catch(() => '');
      if (remote !== s.sha) return fail('远程仓库里的分支和本地不一致：先 push_branch，有 CI 的等它通过，再申请');
      const hits = matching(s.files, org.protected_paths);
      const words = wordsFor(org.language);
      const base = await git(p.repo, 'rev-parse', liveRef(org));
      const found = await privateIn(p.repo, base, s.sha);
      const risky = found.items.some((x) => x.kind === 'key' || x.kind === 'id');
      const repo = await repoOf(p.repo);
      const context = [
        summary,
        `${words('**Goes to:** ', '**上线到**：')}${repo === null ? words('the folder of the project on this computer. It is not put on the internet, nor on GitHub.', '这台电脑上的项目文件夹。不会发布到网上，也不会出现在 GitHub 上。') : words(`${repo}, branch ${to}. Whoever can open that repository sees it; a site that is published from ${to} changes with it.`, `${repo} 的 ${to} 分支。能打开这个仓库的人都能看到；从 ${to} 自动发布的网站会一起更新。`)}`,
        ...privateLines(found, words),
        `${words('**Tests:** ', '**测试**：')}${test_result}`,
        ...(await lookedAt(s.sha, words)),
        `${words('**Going back:** ', '**回滚**：')}${rollback}`,
        `${words(`**Commits (${s.commits.length}):**`, `**提交（${s.commits.length}）**：`)}\n${s.commits.map((c) => `- ${c}`).join('\n')}`,
        `${words(`**Files changed (${s.files.length}):** `, `**改动文件（${s.files.length}）**：`)}${s.files.slice(0, 40).join(words(', ', '、'))}${s.files.length > 40 ? ' …' : ''}`,
        hits.length ? `⚠️ ${words('**Protected paths changed:** ', '**涉及受保护路径**：')}${hits.join(words(', ', '、'))}` : words('No protected paths changed.', '未涉及受保护路径。'),
      ].join('\n\n');
      const d = await insertDecision(db, {
        projectId: project,
        raisedBy: agent.id,
        level: 'ceo',
        kind: 'deploy',
        title: `${words('Release', '部署')} ${branch} → ${to}${adr_path ? words(` (${adr_path})`, `（${adr_path}）`) : ''}`,
        context,
        taskId: task_id,
        card: {
          adr_path,
          questions: [
            {
              id: 'deploy',
              question: repo === null ? words(`Put this version (${s.sha.slice(0, 8)}) into the folder of the project?`, `把这一版（${s.sha.slice(0, 8)}）放进项目文件夹？`) : words(`Move ${to} to ${s.sha.slice(0, 8)}?`, `把这一版（${s.sha.slice(0, 8)}）推送到 ${to} 并上线？`),
              options: [
                { id: 'go', label: words('Approve', '批准部署'), pros: [words('The next step can start', '按计划推进下一步')], cons: [repo === null ? words('The files there change at once', '那里的文件会马上换成这一版') : words(`Live at once if the project deploys from ${to}`, '上线即生效')], cost: '—', reversible: true },
                { id: 'hold', label: words('Not yet', '暂不部署'), pros: [words('Time to look at the branch', '可以先看看分支')], cons: [words('The steps after it wait', '后续步骤等待')], cost: '—', reversible: true },
              ],
              recommendation: risky ? 'hold' : 'go',
              confidence: hits.length || found.items.length ? 'medium' : 'high',
            },
          ],
          protected_hits: hits,
        },
        action: { type: 'deploy', branch, into: to, sha: s.sha, base, ...(found.items.length && { asks: true }) },
      });
      const reviewed = await reviewRelease(db, agent, d.id, s.sha, branch, adr_path);
      if (reviewed.text) await appendDecisionContext(db, d.id, reviewed.text);
      await replaceCards(db, hands, d, branch);
      const auto = org.permissions.release === 'auto';
      const gone = reviewed.clear ? await releaseByItself(db, d.id) : null;
      const director = await getDirector(db, project);
      if (!isDirector) await sendMessage(db, {
        projectId: project,
        from: agent.id,
        to: director.id,
        kind: 'note',
        taskId: task_id,
        body: words(`${agent.name} asks for a release (card #${d.id}, ${auto ? 'automatic by the settings' : 'handed to the CEO directly'}). If you see it differently, tell the CEO.`, `${agent.name} 申请部署（部署卡 #${d.id}，${auto ? '按设置自动上线' : '已直接交给 CEO'}）。有不同意见可以给 CEO 留言。`),
      });
      if (gone) return gone.error ? fail(`推送失败：${gone.error}`) : ok(`已上线：${to} → ${s.sha.slice(0, 8)}（项目设置为自动上线）。确认上线后再开始下一步。`);
      const told = found.items.length ? `\n这次上线会公开：${found.items.slice(0, 8).map((x) => `${x.path}:${x.line}（${x.shown}）`).join('、')}。CEO 没有明确同意公开的，去掉后重新申请${auto ? '；这张卡由 CEO 决定，不会自动上线' : ''}。` : '';
      if (auto && !told) return ok(reviewed.clear === false ? `部署卡 #${d.id} 还有必须修的问题，已交给 CEO 决定。` : `已生成部署卡 #${d.id}，正在交叉审查：没有必须修的问题就自动上线，结果会通知你。这之前不要再往 ${branch} 提交与本次部署无关的改动。`);
      return ok(`已生成部署卡 #${d.id}，直接交给 CEO 审批。审批前不要再往 ${branch} 提交与本次部署无关的改动。${told}`);
    },
  );
}

function registerArchivistTools(db: Db, agent: Agent, tool: ToolFn, ask?: Ask): void {
  const project = agent.project_id;

  tool('list_submissions', '列出等你审阅的小本子条目（来自各个 Agent），以及核心记忆现在占了多少预算、这次要不要压缩。', {}, async () => {
    const items = await pendingSubmissions(db, project);
    const m = await loadMemory(project);
    const open = m ? uncoveredCards(m.ceo, m.decisions) : [];
    return ok(
      (items.length ? JSON.stringify(items) : '没有待审的提交。') +
        (open.length ? `\n\nCEO 的这些新决定还没整理进 CEO.md（原文在 DECISIONS.md）：${open.map((c) => `#${c}`).join('、')}` : '') +
        `\n\n${await sizeReport(db, loadOrg(project))}`,
    );
  });

  tool(
    'review_submission',
    '记下对一条提交的审阅结论（提交人会收到回执）。accepted = 写进了共同记忆；merged = 并入了已有条目；rejected = 不采纳（写清理由）。',
    {
      entry_id: z.number().int(),
      decision: z.enum(['accepted', 'merged', 'rejected']),
      note: z.string().min(1).max(500),
    },
    async ({ entry_id, decision, note }) => {
      await reviewNote(db, project, entry_id, decision, note);
      return ok('已记录。');
    },
  );

  tool(
    'set_memory_budget',
    `调整核心记忆的预算。预算由协调器按项目大小算出来；只有它明显不合适时才调，最多上下 ${MAX_ADJUST}%，0 = 恢复。理由 CEO 会在看板上看到。先压缩，压不动了再考虑加预算。`,
    { percent: z.number().int().min(-MAX_ADJUST).max(MAX_ADJUST), reason: z.string().min(10).max(300) },
    async ({ percent, reason }) => {
      await logEvent(db, project, agent.id, 'memory.budget', { adjust: percent, reason });
      const o = await occupancy(db, loadOrg(project));
      return ok(`已调整。${o ? occupancyLine(o) : ''}`);
    },
  );

  tool(
    'publish_memory',
    '改完工作目录里的文件后调用：协调器检查通过后，AGENTS.md、topics/ 和 ARCHIVE.md 马上生效；CEO.md 的改动先交总监对照原文核对，通过后才生效。',
    {
      summary: z.string().min(1).max(200).describe('这次改了什么，一句话'),
      outdated: z
        .array(z.object({ question: z.number().int(), reason: z.string().min(5).max(200) }))
        .max(5)
        .default([])
        .describe('只在全局整理时用：上次发布被考题挡下，而那道题的答案已经过时、是有意删掉的，写题号和理由'),
    },
    async ({ summary, outdated }) => {
      const org = loadOrg(project);
      const review = await openReview(db, project);
      const gate = await publishGate(db, org, review);
      let quiz: Checked | null = null;
      if (review) {
        const draft = await readDraft(project, gate);
        if ('error' in draft) return fail(draft.error);
        quiz = await checkReview(project, review.rev, draft, outdated, ask);
        if ('refused' in quiz) {
          await logEvent(db, project, agent.id, 'memory.quiz', { level: review.level, missed: quiz.missed });
          return fail(`没有发布，你的改动都还在。${quiz.refused}`);
        }
        if ('failed' in quiz) {
          await logEvent(db, project, agent.id, 'memory.quiz', { level: review.level, failed: quiz.failed });
          if (review.level === 'T4') return fail(`没有发布：考题这次没跑成（${quiz.failed}），全局压缩不能不检查就生效。你的改动都还在，直接结束本轮，协调器过一会儿会再叫你。`);
          gate!.mayShrink = false; // unchecked: the limit of an ordinary publish holds
        }
      }
      const r = await publishMemory(project, summary, gate);
      if ('error' in r) return fail(r.error);
      const size = await occupancy(db, org);
      await logEvent(db, project, agent.id, 'memory.published', {
        rev: r.rev, share: size?.share, tokens: size?.tokens, budget: size?.budget, whole: review !== null,
        ...(review && { level: review.level, decision: review.decision, quiz }),
      });
      const passed = quiz && 'asked' in quiz ? `${quiz.asked} 道考题都答得上来${quiz.outdated ? `（另有 ${quiz.outdated} 道你标了过时）` : ''}` : '';
      if (review?.level === 'T4' && size) {
        const director = await getDirector(db, project);
        await sendMessage(db, {
          projectId: project,
          from: null,
          to: director.id,
          kind: 'system',
          priority: 'info',
          body: wordsIn(project)(
            `The full compression (T4) that decision card #${review.decision} approved is in force: the core now takes ${percent(size.share)} of its budget${quiz && 'asked' in quiz ? `, and the questions put to it (${quiz.asked}) can all be answered` : ''}. Details went into topic files, the originals are in the archive. Tell the CEO in your next report.`,
            `决策卡 #${review.decision} 批准的全局压缩（T4）已生效：核心记忆现在占预算的 ${percent(size.share)}，${passed}。细节搬进了主题文件，原文在存档里。请在下次汇报里告诉 CEO。`,
          ),
        });
      }
      if (r.rules === 'sent') {
        const director = await getDirector(db, project);
        await sendMessage(db, {
          projectId: project,
          from: agent.id,
          to: director.id,
          kind: 'report',
          body: wordsIn(project)('I changed the rules in CEO.md. They count once you have checked them: read_ceo_rules_draft shows each change and the words it rests on, review_ceo_rules takes your verdict.', '我改了 CEO.md 里的规则，等你核对后才生效：用 read_ceo_rules_draft 看每条改动和它引用的原文，再用 review_ceo_rules 给结论。'),
        });
      }
      const rules = {
        unchanged: '',
        sent: '\nCEO.md 的改动已交总监核对，通过后生效；这期间大家读到的还是旧规则。',
        waiting: '\nCEO.md 的改动还在等总监核对。',
        rejected: '\nCEO.md 还是总监退回的那一版，没有再送审：按退回意见改好后再发布。',
      }[r.rules];
      const open = r.uncovered.length ? `\n还没整理进 CEO.md 的决定：${r.uncovered.map((c) => `#${c}`).join('、')}。` : '';
      return ok(`已发布共同记忆 ${r.rev}，其他 Agent 下次被唤醒时会读到。${size ? `\n${occupancyLine(size)}。` : ''}${passed && `\n${passed}。`}${rules}${open}`);
    },
  );
}

// ---- one-shot workers ------------------------------------------------------

function registerWorkerTools(db: Db, agent: Agent, tool: ToolFn, hands: Hands | null): void {
  const project = agent.project_id;
  const p = paths(project);
  const branch = leadBranch(agent.name);
  const worktree = p.worktree(agent.name);
  const mine = async (id: number) => {
    const w = await getWorker(db, id);
    return w && w.lead_id === agent.id ? w : undefined;
  };

  tool(
    'spawn_worker',
    '派一个一次性 Worker，它跑完就消失。用哪个订阅由协调器按任务类型（kind）和 CEO 排的订阅顺序来选。省 token 的关键：' +
      '① context 里只放它需要的文件和行范围、共同记忆的主题（memory）、你已经知道的要点（snippets），别让它自己满仓库找；' +
      '② return 里只问你真正需要知道的问题，摘要字数给小一点。结果会发到你的收件箱，你可以先结束本轮。',
    spawnShape,
    async (args) => {
      const org = loadOrg(project);
      const cfg = org.leads.find((l) => l.name === agent.name);
      const kind = args.kind ?? (args.write ? 'code' : 'research');
      const branches = kind === 'code' || kind === 'image'; // what it makes is on a branch of its own
      if (args.write !== undefined && args.write !== (kind === 'code') && kind !== 'image') return fail(`kind: ${kind} ${kind === 'code' ? '要改代码，write 不能是 false' : '不改代码，write 不能是 true'}`);
      if (args.base && !branches) return fail('base 只用于 write: true。只读 Worker 在你的工作目录里工作：要看别的提交，在 brief 里写清用 git show / git diff 看哪个提交');
      if (kind === 'search' && (args.context.files.length || args.context.memory.length)) return fail('联网搜索的 Worker 看不到项目，也不能带项目文件和共同记忆：把它需要知道的写进 brief 或 snippets');
      if ((kind === 'image') !== (args.save_as !== undefined)) return fail(kind === 'image' ? '生图要写 save_as：图片放在项目里的哪个路径' : 'save_as 只用于 kind: image');
      if (kind === 'search' && args.pictures?.length) return fail('联网搜索的 Worker 看不了图片：把图上要用的写进 brief');
      const pictures: string[] = [];
      for (const path of args.pictures ?? []) {
        // what came with a message of the CEO, or a file of the project
        const sent = !relative(attachmentsDir(project), path).startsWith('..') && isAbsolute(path);
        const at = sent ? null : projectPath(worktree, path, org.denied_paths);
        if (at && 'error' in at) return fail(at.error);
        const file = sent ? resolve(path) : join(worktree, (at as { rel: string }).rel);
        if (!PICTURE.test(file) || !existsSync(file)) return fail(`${path} 不是现有的图片`);
        pictures.push(file);
      }
      let saveAs: string | undefined;
      if (args.save_as) {
        const at = projectPath(worktree, args.save_as, org.denied_paths);
        if ('error' in at) return fail(at.error);
        if (!PICTURE.test(at.rel) || at.rel.split('/').includes('.git')) return fail('save_as 要以 .png、.jpg 或 .webp 结尾');
        saveAs = at.rel;
      }

      const round = kind === 'review' && args.task_id ? await nextRound(db, agent, args.task_id, worktree) : undefined;
      if (round && 'spent' in round) return fail(`任务 #${args.task_id} 已经审查过，也复查过了（Worker #${round.spent}），不再审查。剩下的自己逐条核对，改完跑测试；上线前还有一次交叉审查。新开的一大块工作，另建一个任务`);

      let way: Route;
      if (args.runtime) {
        // the CEO has named a vendor
        const vendors = [...new Set(listSubscriptions().map((s) => s.vendor))];
        if (!vendors.includes(args.runtime)) return fail(`没有 ${args.runtime} 这种运行环境，可选：${vendors.join('、')}`);
        const runtime = accountFor(org, args.runtime, 'work', agent.runtime);
        const why = { off: 'off', review: 'reviews-only', full: null }[runtimeUse(org, runtime)] ?? (canDo(runtime, kind, org.permissions.access) === false ? 'cannot' : null);
        if (why === 'cannot') return fail(`${args.runtime} 做不了「${KIND[kind]}」。去掉 runtime，由协调器来选`);
        if (why) return fail(`${args.runtime} ${why === 'off' ? '目前停用了' : '只留给部署前的交叉审查'}（CEO 的设置）。去掉 runtime，由协调器来选`);
        if (brokenWhy(runtime)) return fail(`${nameOf(runtime)} 现在无法启动：${brokenWhy(runtime)!.slice(0, 300)}。去掉 runtime，由协调器来选`);
        way = { kind, runtime, skipped: [], asked: true, ...(canDo(runtime, kind, org.permissions.access) === undefined && { trial: true }) };
      } else {
        way = await route(db, org, kind, { ...(kind === 'review' && { author: agent.runtime }), sees: pictures.length > 0 });
      }
      const { runtime } = way;
      if (!runtime) {
        // the CEO reads it where they talk to the main agent; once is enough while nothing has changed
        const told = await lastEvent(db, project, 'kind.nobody', { kind });
        if (!told || Date.now() - told.ts.getTime() > NOBODY_AGAIN_MS) {
          await logEvent(db, project, agent.id, 'kind.nobody', { kind });
          await say(db, project, { who: 'system', payload: { what: 'nobody', kind } });
        }
        return fail(`现在没有能做「${KIND[kind]}」的订阅：${whyNot(way.skipped)}。不要换别的办法凑合，先做不依赖它的工作，${agent.role === 'director' ? '对话里已经告诉 CEO' : '并用 send_message 告诉上级'}：需要 CEO 在 设置 → 订阅 里添加或启用一个能做这类任务的订阅`);
      }

      const from = args.base ? await git(worktree, 'rev-parse', '--verify', '--quiet', `${args.base}^{commit}`).catch(() => '') : '';
      if (args.base && !from) return fail(`找不到提交 ${args.base}`);
      const topics = args.context.memory.length ? ((await loadMemory(project))?.topics ?? []) : [];
      const pack = await buildContextPack(worktree, args.context, org.denied_paths, topics, from ? (path) => fileAt(worktree, from, path) : undefined);
      if ('error' in pack) return fail(from ? `${pack.error}（在提交 ${from.slice(0, 8)} 里）` : pack.error);
      const dirty = (await git(worktree, 'status', '--porcelain').catch(() => '')).trim();
      const start = `分支从${from ? `提交 ${from.slice(0, 8)}` : `上级的 ${branch} 当前提交`}开出`;
      const workspaceNote = {
        code: `你在一个独立的工作区里，${start}，要改的代码都在里面，不用再从别处搬。改完用 git add + git commit 提交（提交信息按项目规则），不要 push。`,
        image:
          `你在一个独立的工作区里，${start}。用你自带的生图工具画出这一张图；要参考项目里的图片就先看它。画完就可以交付：协调器会取走图片、放到 ${saveAs} 并提交，你不用保存、复制或提交，也不要用代码或 SVG 来代替画图。` +
          `如果你的工具只能把图片写成文件，就写到 $TMPDIR 这个目录里。你没有生图工具时，只回答 ${NO_TOOL}，别的都不要写。`,
        search: '没有工作区：你只能搜索网页和读网页。',
        review: '只读任务：不要修改任何文件。',
        research: '只读任务：不要修改任何文件。',
      }[kind];
      if (args.context.memory.length) await logEvent(db, project, agent.id, 'memory.read', { names: args.context.memory, for: 'worker' });
      const look = pictures.length ? `\n\n要看的图片（已经附上；没看到就用读文件的工具打开）：\n${pictures.map((f) => `- ${f}`).join('\n')}` : '';
      const id = await createWorker(db, {
        projectId: project,
        leadId: agent.id,
        purpose: 'task',
        runtime,
        ...runSettings(runtime, { ...args, asked: way.asked }, cfg),
        title: args.title,
        short: shortName(args.short),
        // base_branch: what its changes are compared with, too
        spec: { ...args, kind, write: kind === 'code', save_as: saveAs, pictures, route: way, ...(kind === 'review' && { author: agent.runtime }), base_branch: from || branch, ...(round && { round: round.round, recheck: round.recheck, seen: await git(worktree, 'rev-parse', 'HEAD') }), prompt: renderWorkerPrompt({ ...args, kind, brief: [round?.note, args.brief].filter(Boolean).join('\n\n') }, pack.text, workspaceNote) + look },
        taskId: args.task_id,
        ...(branches && { branchOf: agent.name }),
      });
      const warn = branches && !from && dirty ? '\n注意：你的工作区有未提交的改动，Worker 看不到它们（它从你最后一次提交开始）。' : '';
      const why = way.skipped.length ? `；${whyNot(way.skipped)}` : '';
      return ok(`已派出 Worker #${id}（${vendorOf(runtime)}，${round?.recheck ? '复查' : KIND[kind]}，上下文 ${pack.text.length} 字${pack.named.length ? `，放不下、由它自己读的：${pack.named.join('、')}` : ''}${from ? `，从 ${from.slice(0, 8)} 开始` : ''}${why}），${way.waits ? '等额度恢复后开始' : '排队中'}。结果会发到你的收件箱。${warn}`);
    },
  );

  tool(
    'worker_detail',
    '按需取某个 Worker 的细节（只在摘要不够时用）：final_message = 它的最后一条消息；log_tail = 过程日志的结尾；diff = 它分支上的改动。',
    {
      worker_id: z.number().int(),
      part: z.enum(['final_message', 'log_tail', 'diff']),
      max_chars: z.number().int().min(200).max(8000).default(2000),
    },
    async ({ worker_id, part, max_chars }) => {
      const w = await mine(worker_id);
      if (!w) return fail('没有这个 Worker（或者不是你派的）');
      let text = '';
      if (part === 'final_message') {
        const file = join(p.runs, `w-${w.id}.final.txt`);
        text = existsSync(file) ? readFileSync(file, 'utf8') : '（还没有最后一条消息）';
      } else if (part === 'log_tail') {
        text = condenseLog(w.log_path).join('\n');
        text = text.slice(-max_chars);
      } else {
        if (!w.branch) return fail('这是只读 Worker，没有改动');
        text = await git(p.repo, 'diff', `${w.spec.base_branch}...${w.branch}`);
      }
      return ok(text.length > max_chars ? `${text.slice(0, max_chars)}\n…（还有 ${text.length - max_chars} 字，需要就调大 max_chars）` : text || '（空）');
    },
  );

  tool(
    'merge_worker',
    '把一个已完成的写代码 Worker 的分支合并进你的分支，并清理它的工作区。合并前先看它的结果，必要时用 worker_detail 看 diff。',
    { worker_id: z.number().int() },
    async ({ worker_id }) => {
      const w = await mine(worker_id);
      if (!w || !w.branch) return fail('没有这个写代码的 Worker（或者不是你派的）');
      if (w.status !== 'done') return fail(`Worker #${w.id} 还没完成（${w.status}）`);
      if (w.result?.uncommitted?.length) return fail('它还有未提交的改动，没法合并：用 discard_worker 丢掉，或者重新派一个');
      const dirty = (await git(worktree, 'status', '--porcelain')).trim();
      if (dirty) return fail('你的工作区有未提交的改动：先提交或收好再合并');
      // Started from a commit this branch does not have: merging would drag that commit's history in, so only what the
      // worker itself has committed is taken over.
      const from = w.spec.base ? w.spec.base_branch! : null;
      const apart = from !== null && !(await git(worktree, 'merge-base', '--is-ancestor', from, 'HEAD').then(() => true, () => false));
      const own = apart ? (await git(worktree, 'rev-list', '--reverse', '--no-merges', `${from}..${w.branch}`)).split('\n').filter(Boolean) : [];
      try {
        if (!apart) await git(worktree, 'merge', '--no-edit', w.branch);
        else if (own.length) await git(worktree, 'cherry-pick', '--keep-redundant-commits', ...own);
      } catch (e: any) {
        await git(worktree, apart ? 'cherry-pick' : 'merge', '--abort').catch(() => undefined);
        if (!apart) return fail(`合并冲突，已放弃合并：${String(e?.message ?? e).slice(0, 500)}`);
        const extra = (await git(worktree, 'log', '--format=%h', `HEAD..${from}`)).split('\n').length;
        return fail(
          `没有合并，你的分支没有动。Worker #${w.id} 是从 ${from.slice(0, 8)} 开始的，你的分支里没有它；只拿 Worker 自己的 ${own.length} 个提交过来有冲突，它们用到了 ${from.slice(0, 8)} 之前的 ${extra} 个提交里的内容。` +
            `要那些提交的话，先用 git rebase ${from.slice(0, 8)} 把你的分支接到它后面，再合并；不要的话，从你的分支重新派一个。`,
        );
      }
      await removeWorktree(p.repo, w.worktree, w.branch);
      await updateWorker(db, w.id, { result: { ...w.result, merged: true } });
      return ok(`已合并 Worker #${w.id} 到 ${branch}，它的工作区已清理。${apart ? `它是从 ${from.slice(0, 8)} 开始的：只收了它自己的 ${own.length} 个提交，没有带进 ${from.slice(0, 8)} 和之前的。` : ''}`);
    },
  );

  tool(
    'discard_worker',
    '丢掉一个 Worker 的分支和工作区（不要它的改动时用）。还在跑的会马上停下。',
    { worker_id: z.number().int() },
    async ({ worker_id }) => {
      const w = await mine(worker_id);
      if (!w) return fail('没有这个 Worker（或者不是你派的）');
      if (w.status === 'running' && !hands) return fail('它还在跑，等它结束');
      if (w.status === 'running') await hands!.endWorker(w.id);
      if (w.status === 'queued') await updateWorker(db, w.id, { status: 'killed', finished_at: new Date() });
      if (w.branch) await removeWorktree(p.repo, w.worktree, w.branch);
      return ok(`已丢弃 Worker #${w.id}。`);
    },
  );

  tool('list_workers', '列出你最近派出的 Worker 和状态。', {}, async () => {
    const all = (await listWorkers(db, project, 50)).filter((w) => w.lead_id === agent.id).slice(0, 15);
    return ok(all.length ? all.map((w) => ({ id: w.id, title: w.title, runtime: w.runtime, status: w.status, result: w.result_status, branch: w.branch })) : '还没有派过 Worker。');
  });
}

// The picture an option names: a file in the agent's worktree, or what one of its one-shot agents has drawn, which is on
// that one's branch until it is merged. A text says what is wrong.
async function optionPicture(db: Db, agent: Agent, org: Org, picture: string): Promise<Buffer | string> {
  const p = paths(agent.project_id);
  const id = /^#(\d+)$/.exec(picture)?.[1];
  if (id) {
    const w = await getWorker(db, Number(id));
    const file = w?.lead_id === agent.id && w.status === 'done' && w.result?.changed_files?.find((f: string) => PICTURE.test(f));
    if (!file) return '这个 Worker 没有画好的图片';
    return (await bytesAt(p.repo, w!.branch!, file)) ?? `已经合并或丢弃了：写图片的路径 ${file}`;
  }
  const root = p.worktree(agent.name);
  const at = projectPath(root, picture, org.denied_paths);
  return 'error' in at ? at.error : pictureIn(root, join(root, at.rel));
}

// What the main agent puts into the conversation: named like the picture of an option, but of any kind that can be shown or
// downloaded. A text says what is wrong.
async function fileToSend(db: Db, agent: Agent, org: Org, path: string): Promise<Upload | string> {
  if (/^#\d+$/.test(path)) {
    const drawn = await optionPicture(db, agent, org, path);
    return typeof drawn === 'string' ? drawn : { name: `${path.slice(1)}${shownType(drawn) ?? '.png'}`, data: drawn.toString('base64') };
  }
  if (!SENDABLE[extname(path).toLowerCase()]) return `这种文件发不了，可以发：${Object.keys(SENDABLE).join(' ')}`;
  const root = paths(agent.project_id).worktree(agent.name);
  const at = projectPath(root, path, org.denied_paths);
  const data = 'error' in at ? at.error : fileIn(root, join(root, at.rel), MAX_FILE_BYTES);
  return typeof data === 'string' ? data : { name: basename(path), data: data.toString('base64') };
}
