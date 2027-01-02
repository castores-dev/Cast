import { applyCeoAnswer } from './actions.ts';
import type { Db } from './db/pool.ts';
import { emitChange } from './bus.ts';
import type { Hands } from './change-task.ts';
import { git, liveRef } from './git.ts';
import { reviewUnderWay, wordsFor } from './language.ts';
import { currentOrg, accountFor, loadOrg, mayStart, paths, wordsIn, type Org } from './project.ts';
import { getQuota } from './quota.ts';
import { reviewSettings, route, whyNot, type Route } from './routing.ts';
import { appendDecisionContext, closeDecision, getDecision, getDirector, sendMessage, type Agent, type Decision } from './store.ts';
import { brokenWhy, isSignedIn, nameOf, sameMaker } from './subscriptions.ts';
import { keepForLater } from './talk.ts';
import { createWorker, MAX_CONTEXT_CHARS, renderWorkerPrompt, updateWorker, type Finding, type Worker, type WorkerResult, type WorkerSpec } from './workers.ts';

// Reviews. A finding counts if it has to be fixed before the release and there are steps that set it off (workers.ts);
// the rest is kept for later. What was found is looked at once more when it has been fixed, and only that: a reviewer
// who is asked again and again always finds something.

type Past = { id: number; decision_id: number | null; runtime: string; spec: Worker['spec']; result: WorkerResult };
const listed = (found: Finding[]) => found.map((f, i) => `${i + 1}. ${f.problem}（触发：${f.steps}）`).join('\n');

// ---- before a release ------------------------------------------------------------------

// The last review of this branch, unless what it looked at is live by now.
async function lastReview(db: Db, repo: string, org: Org, branch: string): Promise<Past | undefined> {
  const { rows } = await db.query(
    `SELECT w.id, w.decision_id, w.runtime, w.spec, w.result FROM workers w JOIN decisions d ON d.id = w.decision_id
      WHERE w.project_id = $1 AND w.purpose = 'review' AND w.status = 'done' AND w.result ? 'must_fix' AND d.action->>'branch' = $2 AND COALESCE(d.action->>'into', 'main') = $3 ORDER BY w.id DESC LIMIT 1`,
    [org.id, branch, org.branch],
  );
  const sha = rows[0]?.spec.base_sha;
  if (!sha) return undefined;
  const yes = (...args: string[]) => git(repo, ...args).then(() => true, () => false);
  return (await yes('cat-file', '-e', `${sha}^{commit}`)) && !(await yes('merge-base', '--is-ancestor', sha, liveRef(org))) ? rows[0] : undefined;
}

const lines = (s: string) => s.split('\n').filter(Boolean);
const filesOf = async (repo: string, ...range: string[]) => lines(await git(repo, '-c', 'core.quotepath=false', 'diff', '--name-only', ...range).catch(() => ''));

// Another vendor's agent looks at the exact commit of a release card. Returns what the card says about it for now.
// `clear`: nothing stands against the release as far as reviews go; false: an earlier one found something that is still
// there; null: one is under way.
type Reviewed = { text: string; clear: boolean | null };
export async function reviewRelease(db: Db, agent: Agent, decisionId: number, sha: string, branch: string, adrPath?: string): Promise<Reviewed> {
  const project = agent.project_id;
  const org = loadOrg(project);
  if (!org.review.enabled) return { text: '', clear: true };
  const words = wordsFor(org.language);
  const { repo } = paths(project);
  const last = await lastReview(db, repo, org, branch);
  const live = liveRef(org);
  const from = last?.spec.base_sha;
  // a branch that was put onto a newer main has other people's changes in it as well: only its own files count
  const own = await filesOf(repo, `${live}...${sha}`);
  let diff = await git(repo, 'diff', ...(from ? [from, sha, '--', ...own] : [`${live}...${sha}`])).catch(() => '');
  const mustFix = last?.result.must_fix ?? [];
  if (last && !diff.trim()) return { text: said(words, last.runtime, last.result, words(` (of card #${last.decision_id}, nothing has changed since)`, `（沿用部署卡 #${last.decision_id} 的，之后没有改动）`)), clear: !mustFix.length };
  if (last?.spec.recheck && mustFix.length) {
    const since = (await filesOf(repo, from!, sha, '--', ...own)).length;
    const text = words(
      `\n\n**Review by ${nameOf(last.runtime)}:** checked once more for card #${last.decision_id}, not again. Not looked at since then: ${since} files. What was left then:\n`,
      `\n\n**交叉审查（${nameOf(last.runtime)}）**：部署卡 #${last.decision_id} 时已复查过，不再审查。之后又改了 ${since} 个文件，没有审查过。复查时还有的问题：\n`,
    ) + pointsOf(words, mustFix);
    return { text, clear: false };
  }

  // the subscription named in the org file if it can, else the first one that is with another vendor
  const named = org.review.runtime ? accountFor(org, org.review.runtime, 'review') : null;
  const way: Route = named && isSignedIn(named, org.permissions.access) !== false && !brokenWhy(named) && mayStart(org, named, await getQuota(db, named), 'review')
    ? { kind: 'review', runtime: named, skipped: [], asked: true }
    : await route(db, org, 'review', { author: agent.runtime, onlyOthers: true });
  const { runtime } = way;
  if (!runtime || way.waits) {
    const others = way.skipped.filter((s) => !sameMaker(s.id, agent.runtime));
    const text = others.length
      ? words(`\n\n**Review by another vendor:** none this time (${whyNot(others, 'en')}).`, `\n\n**交叉审查**：这次没有做（${whyNot(others)}）。`)
      : words('\n\n**Review by another vendor:** none this time (there is no subscription with another vendor).', '\n\n**交叉审查**：这次没有做（没有另一家的订阅）。');
    return { text, clear: true };
  }

  if (diff.length > MAX_CONTEXT_CHARS - 5000) diff = `${diff.slice(0, MAX_CONTEXT_CHARS - 5000)}\n…（diff 太长，后面截断了；需要时自己用 git diff 看）`;
  const range = from ? `${from.slice(0, 8)} ${sha.slice(0, 8)}` : `${live}...${sha.slice(0, 8)}`;
  const what = !last
    ? '审查下面这次将要部署到生产的改动。重点找：bug、安全问题、违反项目铁律（见 AGENTS.md 或 CLAUDE.md）。'
    : mustFix.length
      ? `这是**复查**，只做这一次。上一次审查提了下面几条上线前必须修的问题，作者已经改过。只看两件事：每一条是否修好；从那次到现在的改动有没有带来新的必须修的问题。没有改过的代码不用再看。\n${listed(mustFix)}\n`
      : '这个分支之前审查过，没有上线前必须修的问题。只看下面这些之后的改动。';
  const before = (await db.query(`SELECT result->'later' AS later FROM workers WHERE project_id = $1 AND purpose = 'review' AND status = 'done' AND result ? 'later' ORDER BY id DESC LIMIT 5`, [project])).rows.flatMap((r) => r.later);
  const spec = {
    title: `${mustFix.length ? '复查' : '审查'}部署卡 #${decisionId}`,
    brief: `你是交叉审查员，来自和作者不同的厂商。工作区就是要上线的提交 ${sha.slice(0, 8)}。只读，不要改文件。${what}${adrPath ? ` 对应的 ADR：${adrPath}` : ''}${before.length ? `\n以前记到「以后再修」的，不用再提：\n${before.map((x) => `- ${x}`).join('\n')}` : ''}`,
    acceptance: mustFix.length ? '上面每一条都说明修好没有；没修好的和新带来的，写进 must_fix。' : '给出结论：可以部署，或者有哪些上线前必须修的问题。',
    context: { files: [], memory: [], snippets: [] },
    return: { questions: mustFix.length ? ['每一条都修好了吗？'] : ['可以部署吗？'], summary_chars: 400, include_changed_files: false },
    write: false,
    level: 'normal' as const,
    kind: 'review' as const,
  } satisfies WorkerSpec;
  const prompt = renderWorkerPrompt(spec, `### 改动（git diff ${range}）\n\`\`\`diff\n${diff}\n\`\`\``, '只读：工作区是被审查的那个提交。');
  await createWorker(db, {
    projectId: project,
    leadId: null,
    purpose: 'review',
    runtime,
    ...reviewSettings(org, runtime),
    title: spec.title,
    spec: { ...spec, base_sha: sha, recheck: mustFix.length > 0, prompt, route: way, author: agent.runtime },
    decisionId,
  });
  return { text: reviewUnderWay(words, nameOf(runtime)), clear: null };
}

type Words = ReturnType<typeof wordsFor>;
const pointsOf = (words: Words, found: Finding[]) => found.map((f) => `- ${f.problem} ${words('**Steps:**', '**触发**：')}${words(' ', '')}${f.steps}`).join('\n');
// What a card says of a finished review.
function said(words: Words, runtime: string, r: WorkerResult, note = ''): string {
  const head = `\n\n${words(`**Review by ${nameOf(runtime)}:** `, `**交叉审查（${nameOf(runtime)}）**：`)}${r.summary}${note}`;
  if (!r.must_fix) return head; // it did not keep to the form
  return head
    + (r.must_fix.length ? `\n\n${words(`**To fix before the release (${r.must_fix.length}):**`, `**上线前必须修（${r.must_fix.length}）**：`)}\n${pointsOf(words, r.must_fix)}` : `\n\n${words('**To fix before the release:** nothing', '**上线前必须修**：没有')}`)
    + (r.later?.length ? `\n\n${words(`**Can wait (${r.later.length}), kept under “For later”:**`, `**以后再修（${r.later.length}）**，已加入“以后再做”：`)}\n${r.later.map((x) => `- ${x}`).join('\n')}` : '');
}

// Where the CEO wants no say in releases (the project's `permissions`), a card that nothing stands against is carried out
// at once. null: it waits for the CEO.
export async function releaseByItself(db: Db, decisionId: number): Promise<{ deployed?: string; error?: string } | null> {
  const d = await getDecision(db, decisionId);
  if (d?.status !== 'open' || currentOrg(d.project_id).permissions.release !== 'auto' || d.action?.asks) return null; // `asks`: it would make something private public
  return applyCeoAnswer(db, d, { answers: { deploy: { option: 'go' } } }, true);
}

// The result goes onto the card, and to whoever asked for the release if there is something to fix.
export async function releaseReviewed(db: Db, w: Worker, result: WorkerResult | null, error: string | null): Promise<void> {
  const org = currentOrg(w.project_id);
  const words = wordsFor(org.language);
  const id = w.decision_id!;
  if ((await getDecision(db, id))?.status === 'withdrawn') return;
  const found = result?.must_fix ?? [];
  const text = result ? said(words, w.runtime, result) : `\n\n${words(`**The review was not finished** (${nameOf(w.runtime)}): `, `**交叉审查没有完成**（${nameOf(w.runtime)}）：`)}${(error ?? '').slice(0, 300)}`;
  if (found.length) await adviseAgainst(db, id, words(`${found.length} to fix first`, `有 ${found.length} 条上线前必须修的问题`), found.map((f) => f.problem));
  await appendDecisionContext(db, id, text, reviewUnderWay(words, nameOf(w.runtime)));
  if (result?.later?.length) await keepForLater(db, w.project_id, `${words(`Small things from the review of release card #${id}:`, `修掉部署卡 #${id} 的交叉审查提到的小问题：`)}\n${result.later.map((x) => `- ${x}`).join('\n')}`);

  const d = (await getDecision(db, id))!;
  const director = await getDirector(db, w.project_id);
  const tell = (to: number, body: string, priority: 'urgent' | 'info') => sendMessage(db, { projectId: w.project_id, from: null, to, kind: 'system', taskId: d.task_id, body, priority });
  if (result && !found.length && (await releaseByItself(db, id))) return; // whoever asked for it hears of the release
  if (!found.length) return void (await tell(director.id, words(`The review of release card #${id} ${result ? 'is done: nothing that must be fixed first' : 'was not finished'}.`, `部署卡 #${id} 的交叉审查${result ? '已完成，没有上线前必须修的问题' : '没有完成'}。`), 'info'));
  const live = d.answer?.answers?.deploy?.option === 'go';
  const next = live
    ? words('The card was approved before the review was done. Check each point; fix what is right at once, and ask for a release again.', '这张卡在审查完成前已经批准了。先逐条核对，属实就马上修好，再申请上线。')
    : words(`Check each point first. What is right: fix it, run the tests, push_branch, and hand in a new card with request_deploy${w.spec.recheck ? ' (it has been checked again once and will not be reviewed any more: go over it yourself)' : '; it is checked once more, only where it was fixed'}. What is wrong, or can wait: hand in a new card too, with the reason in the summary, and the CEO decides.`, `先逐条核对。属实：修好、跑测试、push_branch，再用 request_deploy 交一张新卡${w.spec.recheck ? '（已经复查过一次，不会再审查，改完自己核对）' : '，会复查一次，只看修过的地方'}。不属实或决定先不修：同样交一张新卡，在 summary 里写明理由，由 CEO 决定。`);
  await tell(d.raised_by, `${words(`The review of release card #${id} found ${found.length} to fix first:`, `部署卡 #${id} 的交叉审查提了 ${found.length} 条上线前必须修的问题：`)}\n${listed(found)}\n\n${next}`, 'urgent');
  if (director.id !== d.raised_by) await tell(director.id, words(`The review of release card #${id} found ${found.length} to fix first. Whoever asked for the release has them.`, `部署卡 #${id} 的交叉审查提了 ${found.length} 条上线前必须修的问题，已经交给申请上线的主任处理。`), 'info');
}

// The card recommends to wait, and says why where the choice is made.
async function adviseAgainst(db: Db, id: number, why: string, problems: string[]): Promise<void> {
  const d = await getDecision(db, id);
  if (d?.status !== 'open') return;
  const questions = d.card.questions.map((q: any) => ({ ...q, recommendation: 'hold', confidence: 'medium', options: q.options.map((o: any) => (o.id === 'hold' ? { ...o, cost: why, pros: problems } : o)) }));
  await db.query(`UPDATE decisions SET card = $2 WHERE id = $1 AND status = 'open'`, [id, { ...d.card, questions }]);
  emitChange({ projectId: d.project_id, type: 'decision' });
}

// A card that is taken back needs no review any more.
export async function withdrawCard(db: Db, hands: Hands | null, d: Decision, by: string, why?: string): Promise<boolean> {
  if (!(await closeDecision(db, d.id, 'withdrawn', why ? { text: why } : null, by))) return false;
  const { rows } = await db.query(`SELECT id, status FROM workers WHERE decision_id = $1 AND purpose = 'review' AND status IN ('queued', 'running')`, [d.id]);
  for (const w of rows) {
    if (hands) await hands.endWorker(w.id);
    else if (w.status === 'queued') await updateWorker(db, w.id, { status: 'killed', finished_at: new Date() });
  }
  return true;
}

// A branch has one card at a time: the new one holds everything that the one before it does.
export async function replaceCards(db: Db, hands: Hands | null, d: Decision, branch: string): Promise<void> {
  const { rows } = await db.query(`SELECT * FROM decisions WHERE project_id = $1 AND id < $2 AND kind = 'deploy' AND status = 'open' AND action->>'branch' = $3`, [d.project_id, d.id, branch]);
  for (const old of rows) await withdrawCard(db, hands, old, 'cast', wordsIn(d.project_id)('a newer card took its place', '已有更新的部署卡'));
}

export const underReview = async (db: Db, decisionId: number): Promise<boolean> =>
  Boolean((await db.query(`SELECT 1 FROM workers WHERE decision_id = $1 AND purpose = 'review' AND status IN ('queued', 'running') LIMIT 1`, [decisionId])).rowCount);

// ---- that an agent asks for ------------------------------------------------------------

// What has been committed since a review, without what came from the live branch or is the same change put somewhere else. null: it
// cannot be told any more.
async function since(worktree: string, live: string, sha: string | undefined): Promise<string[] | null> {
  if (!sha) return null;
  const all = await git(worktree, 'log', '--reverse', '--cherry-pick', '--right-only', '--no-merges', '--format=%h %s', `${sha}...HEAD`, `^${live}`).catch(() => null);
  return all === null ? null : lines(all);
}

export type Round = { round: number; recheck: boolean; note: string };
// The reviews of a task come in rounds: what is handed out before anything has come back belongs to the same one. After
// the first the next one only looks at what is new, and once a second look has found something there are no more. What is
// new goes by the commits: code that was written on after the last review has been seen by nobody, whatever it is for.
export async function nextRound(db: Db, agent: Agent, taskId: number, worktree: string): Promise<Round | { spent: number }> {
  const { rows } = await db.query(
    `SELECT id, spec, result FROM workers WHERE project_id = $1 AND task_id = $2 AND purpose = 'task' AND spec->>'kind' = 'review' AND status = 'done' AND result ? 'must_fix'
        AND finished_at < coalesce((SELECT max(started_at) FROM runs WHERE agent_id = $3 AND status = 'running'), now()) ORDER BY id`,
    [agent.project_id, taskId, agent.id],
  );
  if (!rows.length) return { round: 1, recheck: false, note: '' };
  const round = Math.max(...rows.map((r) => r.spec.round ?? 1));
  const last = rows.filter((r) => (r.spec.round ?? 1) === round) as Past[];
  const found = last.flatMap((r) => r.result.must_fix ?? []);
  if (found.length && last.some((r) => r.spec.recheck)) return { spent: last.at(-1)!.id };
  const seen = last.at(-1)!.spec.seen;
  const fresh = await since(worktree, liveRef(currentOrg(agent.project_id)), seen);
  const unseen = fresh === null ? '那之后的改动，和上级的说明里写着还没有审查过的部分' : fresh.length ? `上次审查之后的提交，还没有人看过（\`git diff ${seen!.slice(0, 8)} HEAD\`）` : '上级的说明里写着还没有审查过的部分';
  const list = fresh?.length ? `：\n${fresh.slice(0, 30).map((c) => `- ${c}`).join('\n')}${fresh.length > 30 ? `\n- …共 ${fresh.length} 个` : ''}` : '。';
  const note = found.length
    ? `这是**复查**，只做这一次。看两件事：\n\n**一、上一轮提的必须修的问题**，每一条是否修好（或者上级说明的不修的理由是否成立）：\n${listed(found)}\n\n**二、${unseen}**${list}\n修上面问题的改动，看有没有带来新的必须修的问题；其他新写的代码，按第一次审查完整地看。两样都没有碰到的旧代码不用再看。`
    : `这个任务已经审查过，没有必须修的问题。这次看${unseen}，按第一次审查完整地看；旧代码不用再看${list}`;
  return { round: round + 1, recheck: found.length > 0, note };
}
