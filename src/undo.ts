import { releaseRange } from './changes.ts';
import type { Db } from './db/pool.ts';
import { deployCommit, ensureName, git } from './git.ts';
import { Trouble } from './language.ts';
import { paths, wordsIn } from './project.ts';
import { getDirector, logEvent, sendMessage } from './store.ts';

// Takes back what a release brought: the branch gets one more commit, in which the files are as they were before it. What came
// after it stays, and nothing is taken out of the history.

const under = new Set<string>(); // the projects in which this is going on

export async function undoRelease(db: Db, projectId: string, card: number): Promise<{ sha: string }> {
  const { rows: [d] } = await db.query(
    `SELECT d.*, EXISTS (SELECT FROM events WHERE project_id = $2 AND type = 'deploy' AND (payload->>'decision')::bigint = d.id) AS live,
            EXISTS (SELECT FROM events WHERE project_id = $2 AND type = 'deploy.undone' AND (payload->>'decision')::bigint = d.id) AS undone
     FROM decisions d WHERE d.id = $1 AND d.project_id = $2 AND d.kind = 'deploy'`,
    [card, projectId],
  );
  const { repo } = paths(projectId);
  const into: string = d?.action?.into ?? 'main'; // where it went live, whatever branch the team is on now
  const range = d?.live ? await releaseRange(repo, d) : null;
  if (!range) throw new Trouble('There is no such release any more', '没有这次上线的记录');
  if (d.undone) throw new Trouble('This release has been undone already', '这次上线已经撤回过了');
  if (under.has(projectId)) throw new Trouble('Another release is being undone at this moment', '正在撤回，请稍候');
  under.add(projectId);
  try {
    await git(repo, 'fetch', 'origin', '--prune');
    const main = await git(repo, 'rev-parse', `origin/${into}`);
    if (!(await git(repo, 'merge-base', '--is-ancestor', range.sha, main).then(() => true, () => false)))
      throw new Trouble(`${into} does not hold this release any more`, `${into} 里已经没有这次上线的内容`);
    const tree = (await git(repo, 'merge-tree', '--write-tree', `--merge-base=${range.sha}`, main, range.base).catch((e) => {
      if (e.code === 1) throw new Trouble('Later changes touch the same places. Ask the main agent to undo it', '后来的改动涉及相同的位置，无法自动撤回。请让主 agent 处理');
      if (/unknown option|usage:/.test(e.stderr)) throw new Trouble('Undoing needs Git 2.40 or newer on this computer', '撤回需要本机的 Git 2.40 或更新的版本');
      throw e;
    })).split('\n')[0];
    if (tree === (await git(repo, 'rev-parse', `${main}^{tree}`))) throw new Trouble('Nothing of this release is left to undo', '这次上线的内容已经不在了，无需撤回');
    await ensureName(repo);
    const words = wordsIn(projectId);
    const first = String(d.context).split('\n')[0].replace(/[*#`]/g, '').trim().slice(0, 60);
    const sha = await git(repo, 'commit-tree', tree, '-p', main, '-m', `${words(`Undo release #${card}`, `撤回上线 #${card}`)}: ${first}`, '-m', `${range.base.slice(0, 12)}..${range.sha.slice(0, 12)}`);
    await deployCommit(repo, sha, into);
    await logEvent(db, projectId, null, 'deploy.undone', { decision: card, sha });
    const director = await getDirector(db, projectId);
    const short = sha.slice(0, 8);
    const body = words(
      `The CEO undid release card #${card} (${first}): ${into} → ${short}, its files are as they were before. Do not put it live again unasked; find out what was wrong first. To go on with that work, run git revert ${short} on your branch once it is based on the new ${into}: that brings the code back. Then fix it and ask for a release again.`,
      `CEO 撤回了部署卡 #${card} 的上线（${first}）：${into} → ${short}，文件已恢复到上线前的样子。没有 CEO 的要求不要重新上线，先弄清哪里不对。要接着做的话，等你的分支接到新的 ${into} 之后执行 git revert ${short}，代码就回来了；改好再重新申请上线。`,
    );
    for (const to of new Set<number>([director.id, d.raised_by])) await sendMessage(db, { projectId, from: null, to, kind: 'system', taskId: d.task_id, body, priority: 'normal' });
    return { sha };
  } finally {
    under.delete(projectId);
  }
}
