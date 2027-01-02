import type { Db } from './db/pool.ts';
import { answerDecision, type Answer } from './decisions.ts';
import { answeredPermission } from './ask-permission.ts';
import { answeredCompression } from './full-compression.ts';
import { deployCommit } from './git.ts';
import { answeredAboutOwn } from './own-skills.ts';
import { wordsFor } from './language.ts';
import { currentOrg, paths } from './project.ts';
import { answeredAboutSkill } from './skill-care.ts';
import { getDirector, logEvent, sendMessage, type Decision } from './store.ts';

// Applies a CEO answer from the dashboard. Cards with an action run it only on an explicit yes.
// `byItself`: nobody was asked, by the project's settings.
export async function applyCeoAnswer(db: Db, d: Decision, a: Answer, byItself = false): Promise<{ deployed?: string; error?: string }> {
  const closed = await answerDecision(db, d, a, 'ceo', byItself ? 'settings' : undefined);
  if (!closed) return { error: '这张卡已经被处理过了' };
  await answeredPermission(db, d, a); // first: whoever asked is already being woken
  await answeredCompression(db, d, a);
  await answeredAboutSkill(db, d, a);
  await answeredAboutOwn(db, d, a);
  if (d.kind !== 'deploy' || a.answers?.deploy?.option !== 'go') return {};

  const { sha, into = 'main' } = d.action as { branch: string; sha: string; into?: string };
  const director = await getDirector(db, d.project_id);
  const words = wordsFor(currentOrg(d.project_id).language);
  const notify = async (body: string) => {
    for (const to of new Set([director.id, d.raised_by])) {
      const priority = to === d.raised_by ? 'urgent' : 'info';
      await sendMessage(db, { projectId: d.project_id, from: null, to, kind: 'system', taskId: d.task_id, body, priority });
    }
  };
  try {
    const out = await deployCommit(paths(d.project_id).repo, sha, into);
    await logEvent(db, d.project_id, null, 'deploy', { decision: d.id, sha });
    await notify(words(
      `Release card #${d.id} is done: ${into} → ${sha.slice(0, 8)}. CI now tests and deploys it: make sure that it is live before the next step. Without CI in the repository, the push is the release.\n${out}`,
      `部署卡 #${d.id} 已执行：${into} → ${sha.slice(0, 8)}。CI 会跑测试并部署，确认上线后再开始下一步；仓库没有 CI 的，推送成功就算上线。\n${out}`,
    ));
    return { deployed: sha };
  } catch (e: any) {
    const error = String(e?.message ?? e);
    await logEvent(db, d.project_id, null, 'deploy.failed', { decision: d.id, sha, error });
    await notify(words(`Release card #${d.id} was ${byItself ? 'released by the settings' : 'approved'}, but the push failed: ${error}`, `部署卡 #${d.id} ${byItself ? '按设置自动上线' : '已批准'}，但推送失败：${error}`));
    return { error };
  }
}
