import type { Db } from './db/pool.ts';
import { COMPRESS, type Answer } from './decisions.ts';
import { loadMemory, rulesDraft, shelveEdits } from './memory.ts';
import { wordsFor } from './language.ts';
import { occupancy, occupancyLine, percent, type Occupancy } from './memory-budget.ts';
import { loadOrg, wordsIn, type Org } from './project.ts';
import { archivistRanSince, getAgentByName, getDirector, insertDecision, lastEvent, listDecisions, logEvent, requestWake, sendMessage, type Agent, type Decision } from './store.ts';

// The last of the four ways to compress the memory (T4): the core keeps the backbone of the project and everything else moves to topics.
// It is the one level that needs the CEO's yes. The coordinator raises the card when the memory is over
// its budget even after a whole review; the director may raise it at the end of a big phase.

const QUIET_DAYS = 14; // after a "not now"
const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MINUTES = 30;

const age = (ts: Date) => Date.now() - new Date(ts).getTime();

export async function offerFullCompression(db: Db, org: Org, by: Agent, why: string): Promise<{ id: number } | { error: string }> {
  const size = await occupancy(db, org);
  if (!size) return { error: '还没有共同记忆' };
  const cards = (await listDecisions(db, org.id, { level: 'ceo' })).filter((d) => d.action?.type === COMPRESS);
  const open = cards.find((d) => d.status === 'open');
  if (open) return { error: `已经有一张全局压缩的决策卡在等 CEO：#${open.id}` };
  const recent = cards.find((d) => d.answered_at && age(d.answered_at) < QUIET_DAYS * 86_400_000);
  if (recent) return { error: `CEO 最近答复过全局压缩的决策卡 #${recent.id}，${QUIET_DAYS} 天内不要再提` };
  const over = size.share > 1;
  const words = wordsFor(org.language);
  const d = await insertDecision(db, {
    projectId: org.id,
    raisedBy: by.id,
    level: 'ceo',
    kind: 'choice',
    title: words('Should the shared memory be compressed throughout?', '共同记忆要不要做一次全局压缩（T4）'),
    context: [
      why,
      words(
        `**Now:** the core takes ${percent(size.share)} of its budget. Every agent carries it along in every turn: the longer it is, the more it costs and the easier the important things get lost.`,
        `**现在**：${occupancyLine(size)}。每个 Agent 每次开工都带着核心记忆：越长越贵，重点也越容易被淹没。`,
      ),
      words(
        '**What it does:** the core keeps the backbone of the project (structure and duties, firm rules, your decisions, the worst pitfalls). Everything else moves to topic files, which are read when they are needed.',
        '**会做什么**：核心只留项目的骨架（架构和分工、铁律、你的决定、最容易出大错的坑），其余的搬进主题文件，做到相关的事时才读。',
      ),
      words(
        '**Why nothing is lost:** the originals are archived, can be searched and brought back. The same 20 questions or so are asked before and after, and the change only counts if they can still be answered (except where an answer is out of date). How your decisions are merged is still checked against the originals by the director.',
        '**怎么保证不丢东西**：原文自动存档，随时能搜到、能退回；压缩前后用同一套约 20 道题检查，有答不上来的就不生效（答案已经过时的除外）；你的决定怎么合并，仍由总监对照原文核对。',
      ),
    ].join('\n\n'),
    card: {
      questions: [
        {
          id: 'Q1',
          question: words('Compress it now?', '现在做一次全局压缩吗？'),
          options: [
            { id: 'A', label: words('Compress now', '现在压缩'), pros: [words('Much less to carry in every turn: cheaper and clearer', '以后每次开工带的内容少很多，更省钱，重点更清楚')], cons: [words('Some details take reading one more file', '有些细节要多读一个主题文件才看得到')], cost: words('one turn of the archivist, about 5 minutes', '档案员跑一次，约 5 分钟'), reversible: true },
            { id: 'B', label: words('Not now', '先不压'), pros: [words('All details stay at hand', '细节都留在手边')], cons: [words(`${over ? 'The core stays over its budget; ' : ''}you will not be asked again for ${QUIET_DAYS} days`, `${over ? '核心记忆继续超预算；' : ''}${QUIET_DAYS} 天内不会再问`)], cost: '—', reversible: true },
          ],
          recommendation: 'A',
          confidence: 'medium',
        },
      ],
    },
    action: { type: COMPRESS },
  });
  return { id: d.id };
}

// The CEO's answer to the card. Only an explicit yes starts anything.
export async function answeredCompression(db: Db, d: Decision, a: Answer): Promise<void> {
  const answer = d.action?.type === COMPRESS ? a.answers?.Q1 : undefined;
  if (answer?.option !== 'A') return;
  const note = answer.other?.trim();
  await start(db, d.project_id, d.id, 1, wordsIn(d.project_id)(`the CEO approved decision card #${d.id}${note ? ` and added: ${note}` : ''}`, `CEO 批准了决策卡 #${d.id}${note ? `，并补充：${note}` : ''}`));
}

async function start(db: Db, projectId: string, decision: number, attempt: number, why: string): Promise<void> {
  const [archivist, m, size] = [await getAgentByName(db, projectId, 'archivist'), await loadMemory(projectId), await occupancy(db, loadOrg(projectId))];
  if (!archivist || !m || !size) return;
  await logEvent(db, projectId, archivist.id, 'memory.consolidation', { level: 'T4', decision, attempt, rev: m.rev, why, share: size.share, tokens: size.tokens, budget: size.budget });
  const words = wordsIn(projectId);
  await requestWake(db, archivist.id, words(`Compress the whole shared memory (T4): ${why}. ${occupancyLine(size, words)}. Do it by the section 「T4 全局压缩」 of your role`, `全局压缩共同记忆（T4）：${why}。${occupancyLine(size)}。按你的角色说明里「T4 全局压缩」一节做`));
}

// Called by the scheduler while the archivist is idle. An approved compression that was not published is
// tried again, then given up; a memory that is still over budget after a whole review becomes a card.
// Returns true when it woke the archivist.
export async function tendFullCompression(db: Db, org: Org, archivist: Agent, size: Occupancy): Promise<boolean> {
  const last = await lastEvent(db, org.id, 'memory.consolidation');
  if (!last || !(await archivistRanSince(db, org.id, last.ts))) return false;
  const { level, decision, attempt } = last.payload;
  const settled = async () =>
    (await lastEvent(db, org.id, 'memory.published', { decision })) ?? (await lastEvent(db, org.id, 'memory.compression.failed', { decision }));
  if (level === 'T4' && !(await settled())) {
    if (age(last.ts) < RETRY_AFTER_MINUTES * 60_000) return false;
    if (attempt < MAX_ATTEMPTS) {
      await start(db, org.id, decision, attempt + 1, wordsFor(org.language)(`the compression approved by decision card #${decision} was not published last time, this is attempt ${attempt + 1}: the changes in your working folder are all there, go on with them`, `决策卡 #${decision} 批准的压缩上次没有发布成功，这是第 ${attempt + 1} 次：工作目录里的改动都还在，接着做`));
      return true;
    }
    const shelved = await shelveEdits(org.id, `unpublished T4 (decision ${decision})`);
    await logEvent(db, org.id, archivist.id, 'memory.compression.failed', { decision, attempts: attempt, shelved });
    const director = await getDirector(db, org.id);
    await sendMessage(db, {
      projectId: org.id,
      from: null,
      to: director.id,
      kind: 'system',
      priority: 'normal',
      body: wordsFor(org.language)(`The full compression (decision card #${decision}) has not passed the checks in ${attempt} attempts and was given up. The shared memory that everybody reads is as it was; what was not published is in the git stash of memory-repo. Tell the CEO in your next report.`, `全局压缩（决策卡 #${decision}）试了 ${attempt} 次都没有通过检查，已经放弃：大家读到的共同记忆没有变，没发布的改动收在 memory-repo 的 git stash 里。请在下次汇报里告诉 CEO。`),
    });
    return false;
  }
  // the director may still be checking shorter CEO rules: wait for the result
  if (size.share > 1 && !(await rulesDraft(org.id))) await offerFullCompression(db, org, archivist, wordsFor(org.language)(`The archivist has just gone through all of it, and the core still takes ${percent(size.share)} of its budget.`, `档案员刚做过全局整理，核心记忆仍然占预算的 ${percent(size.share)}。`));
  return false;
}
