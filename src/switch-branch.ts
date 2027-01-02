import { existsSync } from 'node:fs';
import type { Db } from './db/pool.ts';
import { workerRange } from './changes.ts';
import { git, isBranch, leadBranch, liveRef } from './git.ts';
import { Trouble, wordsFor } from './language.ts';
import { commitRest, heading, isDirect, mark, oneAtATime, shaOf, trunkOf } from './org-code.ts';
import { DIRECTOR, superiorsOf, titleOf } from './org-tree.ts';
import { currentOrg, editOrgFile, loadOrg, paths, type Org } from './project.ts';
import { getAgentByName, logEvent, sendMessage } from './store.ts';
import { say } from './talk.ts';

// The branch of the repository that the team starts from and releases to, and how the user changes it. Every agent of the
// team has a worktree and a branch of its own on top of it. Those move along: what somebody has made and what is not live
// yet is put aside for the branch it was made on, with whatever is not committed, and is there again once the user comes
// back to that branch. Nothing is merged, and nothing in the repository on the server changes.

const LOOK_MS = 8000; // for the server to say which branches there are; after that, as they were last known

// For a branch and somebody of the team: where their own branch stood (`head`), the two refs of org-code.ts, and `rest`
// if the last commit there only holds what was not committed.
const KEPT = ['head', 'mark', 'heading', 'rest'] as const;
const aside = (branch: string) => `refs/coord/aside/${encodeURIComponent(branch)}`;
type Stand = Record<(typeof KEPT)[number], string | null> & { head: string };

export async function branchesOf(projectId: string): Promise<{ current: string; list: string[] }> {
  const { branch: current } = currentOrg(projectId);
  const { repo } = paths(projectId);
  const asked = git(repo, 'fetch', 'origin', '--prune').catch(() => undefined);
  await Promise.race([asked, new Promise((r) => setTimeout(r, LOOK_MS).unref())]);
  const all = (await git(repo, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:lstrip=3)', 'refs/remotes/origin')).split('\n');
  return { current, list: [current, ...all.filter((b) => b !== current && b !== 'HEAD' && isBranch(b))] };
}

// Throws what stands against it, as far as that can be said while somebody is still at work.
export async function mayChange(db: Db, projectId: string, to: string): Promise<void> {
  const { repo } = paths(projectId);
  if (typeof to !== 'string' || !isBranch(to) || !(await shaOf(repo, `refs/remotes/origin/${to}`))) throw new Trouble('There is no such branch any more', '没有这个分支了');
  const { rows } = await db.query(`SELECT id FROM decisions WHERE project_id = $1 AND kind = 'deploy' AND status = 'open' ORDER BY id`, [projectId]);
  if (rows.length) {
    const cards = rows.map((r) => `#${r.id}`);
    throw new Trouble(`A release is still waiting for your answer (${cards.join(', ')}). Answer it first, then change the branch`, `还有上线决策卡没有处理（${cards.join('、')}），请先处理再换分支`);
  }
}

const teamOf = (org: Org): string[] => {
  const depth = (name: string) => superiorsOf(org, name).length;
  return [DIRECTOR, ...org.leads.map((l) => l.name).sort((a, b) => depth(a) - depth(b))].filter((name) => existsSync(paths(org.id).worktree(name)));
};

// Nobody of the project may be at work meanwhile: the scheduler sees to that.
export const changeBranch = (db: Db, projectId: string, to: string): Promise<void> =>
  oneAtATime(`org:${projectId}`, () => oneAtATime(paths(projectId).repo, async () => {
    const org = loadOrg(projectId);
    const [from, next] = [org.branch, { ...org, branch: to }];
    if (from === to) return;
    await mayChange(db, projectId, to);
    const { repo, worktree } = paths(projectId);
    const ref = (name: string, value: string | null) => (value ? git(repo, 'update-ref', name, value) : git(repo, 'update-ref', '-d', name));
    const team = teamOf(org);
    for (const who of team)
      if ((await git(worktree(who), 'rev-parse', '--abbrev-ref', 'HEAD')) !== leadBranch(who))
        throw new Trouble(`${titleOf(org, who)} is in the middle of a merge. Let them finish it first, then change the branch`, `${titleOf(org, who)}正在处理合并，等它做完再换分支`);

    const put = async (who: string, s: Stand): Promise<void> => {
      // what Git ignores may be somebody's keys: the change fails rather than writing over them
      await git(worktree(who), 'checkout', '-q', '--no-overwrite-ignore', '-B', leadBranch(who), s.head);
      if (s.rest) await git(worktree(who), 'reset', '-q', 'HEAD^');
      await ref(mark(who), s.mark);
      await ref(heading(who), s.heading);
    };
    const own = async (s: Stand): Promise<string> => (s.rest ? git(repo, 'rev-parse', `${s.head}^`) : s.head); // without what was not committed
    // commits of theirs that are not live, or not taken over yet
    const ahead = async (on: Org, who: string, s: Stand): Promise<number> =>
      Number(await git(repo, 'rev-list', '--count', `${isDirect(on, who) ? liveRef(on) : s.mark}..${await own(s)}`).catch(() => 0));
    const before = new Map<string, Stand>();
    const after = new Map<string, Stand>();
    const again = new Set<string>(); // who has been on that branch before
    try {
      for (const who of team) {
        const rest = await commitRest(org, worktree(who), `wip: put aside by Cast, ${from}`);
        const head = (await shaOf(repo, leadBranch(who)))!;
        before.set(who, { head, mark: await shaOf(repo, mark(who)), heading: await shaOf(repo, heading(who)), rest: rest ? head : null });
      }
      for (const [who, s] of before) for (const k of KEPT) await ref(`${aside(from)}/${who}/${k}`, s[k]);
      for (const who of team) {
        const [head, its, onto, rest] = await Promise.all(KEPT.map((k) => shaOf(repo, `${aside(to)}/${who}/${k}`)));
        if (head) {
          after.set(who, { head, mark: its, heading: onto, rest });
          again.add(who);
        } else {
          // superiors come first, so theirs is known
          const start = isDirect(next, who) ? (await shaOf(repo, liveRef(next)))! : await own(after.get(trunkOf(next, who).replace(/^coord\//, ''))!);
          after.set(who, { head: start, mark: isDirect(next, who) ? null : start, heading: null, rest: null });
        }
      }
      for (const [who, s] of after) await put(who, s);
      editOrgFile(projectId, (doc) => void (to === 'main' ? doc.delete('branch') : doc.set('branch', to)));
    } catch (e) {
      for (const [who, s] of before) await put(who, s).catch((more) => console.error(`[branch] ${who} could not be put back on ${from} (${s.head}):`, more?.message ?? more));
      for (const who of before.keys()) for (const k of KEPT) await ref(`${aside(from)}/${who}/${k}`, null).catch(() => undefined);
      throw e;
    }
    for (const who of team) for (const k of KEPT) await ref(`${aside(to)}/${who}/${k}`, null).catch(() => undefined);

    // One-off agents have begun on top of somebody's branch as it was: from now on only what they have made themselves is theirs.
    const { rows } = await db.query(
      `SELECT w.id, w.title, w.status, w.branch, w.spec, a.name AS lead FROM workers w JOIN agents a ON a.id = w.lead_id
        WHERE w.project_id = $1 AND w.branch IS NOT NULL AND w.result->>'merged' IS NULL AND (w.status = 'queued' OR (w.status = 'done' AND w.finished_at > now() - interval '3 days')) ORDER BY w.id`,
      [projectId],
    );
    const left = new Map<string, string[]>();
    for (const w of rows) {
      const stood = before.get(w.lead);
      const began = w.spec.base ? w.spec.base_branch : ((await workerRange(repo, { branch: w.branch, from: w.spec.base_branch ?? null }))?.base ?? (w.status === 'queued' && stood ? await own(stood) : null));
      if (!began) continue;
      await db.query(`UPDATE workers SET spec = spec || $2 WHERE id = $1`, [w.id, { base: began, base_branch: began }]);
      left.set(w.lead, [...(left.get(w.lead) ?? []), `#${w.id} ${w.title}`]);
    }

    await logEvent(db, projectId, null, 'branch.changed', { from, to });
    const words = wordsFor(org.language);
    for (const who of team) {
      const agent = await getAgentByName(db, projectId, who);
      if (!agent) continue;
      const [was, is] = [before.get(who)!, after.get(who)!];
      const [n, back] = await Promise.all([ahead(org, who, was), again.has(who) ? ahead(next, who, is) : 0]);
      const waiting = left.get(who) ?? [];
      await sendMessage(db, {
        projectId, from: null, to: agent.id, kind: 'system',
        body: words(
          [
            `The CEO has changed the branch of this project from ${from} to ${to}. From now on work starts from ${liveRef(next)} and goes live on ${to}. Your worktree is on it already.`,
            n || was.rest ? `What you have on ${from} and is not live (${n} commits${was.rest ? ' and files that were not committed' : ''}) is kept as it is and comes back when the CEO returns to ${from}. Do not bring it over unless the CEO asks for it.` : '',
            back || is.rest ? `What you had left on ${to} the last time is back.` : '',
            waiting.length ? `Sub agents that began on ${from} and are not merged: ${waiting.join(', ')}. merge_worker brings over only what they have made themselves. Merge them here only if it belongs on ${to}.` : '',
            `The files and the dependencies may differ: look at them afresh and install again before you run tests. Tasks that are under way were meant for ${from}. Ask the CEO if it is not clear which of them go on here.`,
          ].filter(Boolean).join('\n'),
          [
            `CEO 把这个项目的分支从 ${from} 换成了 ${to}。以后的工作从 ${liveRef(next)} 开始，上线也到 ${to}。你的工作区已经换好。`,
            n || was.rest ? `你在 ${from} 上还没上线的工作（${n} 个提交${was.rest ? '，和没提交的改动' : ''}）原样存着，CEO 换回 ${from} 时会恢复。CEO 没有要求，就不要搬过来。` : '',
            back || is.rest ? `你上次留在 ${to} 上的工作已经恢复。` : '',
            waiting.length ? `在 ${from} 上开始、还没合并的子 agent：${waiting.join('、')}。merge_worker 只会带它们自己的改动过来，属于 ${to} 的才在这里合并。` : '',
            `文件和依赖可能不一样：重新看，跑测试之前重新安装依赖。进行中的任务原来是为 ${from} 派的，分不清哪些在这里继续，就问 CEO。`,
          ].filter(Boolean).join('\n'),
        ),
      });
    }
    await say(db, projectId, { who: 'system', payload: { what: 'branch', from, to } });
  }));
