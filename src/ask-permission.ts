import { emitChange } from './bus.ts';
import type { Db } from './db/pool.ts';
import { ALLOW, type Answer } from './decisions.ts';
import { wordsFor } from './language.ts';
import { loadOrg, savePermissions } from './project.ts';
import { insertDecision, logEvent, type Agent, type Decision } from './store.ts';

// In a project that lists its commands, an agent that needs another one asks for it: a card for the CEO, who allows it
// once and for all with one press. Until then the command stays refused, and the agent goes on with something else.

const OWN_WAY: [RegExp, string][] = [
  [/^git\s+push\b/, '推送用 push_branch，上线用 request_deploy，不用申请'],
  [/^git\s+(checkout|switch|reset)\b/, '你的分支由协调器管理，这条命令不开放；要撤销改动用 git restore 或 git revert'],
];
// What runs any program that it is given: allowing it is allowing everything. By itself, or with nothing but options after it.
const ANYTHING = /^((node|deno|bun|python[\d.]*|py|ruby|perl|php|sh|bash|zsh|npx|pnpx|bunx|uvx|docker|make|(uv|npm|pnpm|yarn|poetry) (run|exec|dlx|x))(\.exe)?(\s+-.*)?|(env|sudo|doas|xargs|eval|exec|cmd|powershell|pwsh|wsl|nohup|time)(\.exe)?\b.*)$/i;
// What deletes, sends or changes things outside of the project just as well
const BEYOND = /^(rm|rmdir|del|dd|mv|ln|curl|wget|ssh|scp|sftp|rsync|nc|kill|pkill|killall|taskkill|chmod|chown|crontab|launchctl|systemctl|schtasks|reg|osascript|open|start|security|gh|aws|gcloud|az|git\s+(remote|config|clean|filter-branch))(\.exe)?(\s|$)/i;
// The warning for a card that does not recommend it; null: an ordinary command of a project.
export function riskOf(command: string): [en: string, zh: string] | null {
  const name = command.replace(/^\S*[\\/](?=\S)/, '');
  if (ANYTHING.test(name)) return ['This command can run any program.', '这条命令可以运行任何程序。'];
  return BEYOND.test(name) ? ['This command can also delete, send or change things outside of the project.', '这条命令也能删除、发送或改动项目以外的东西。'] : null;
}

// Why this cannot be asked for, in words for the agent; null: it can.
export function notToAsk(command: string): string | null {
  for (const [what, why] of OWN_WAY) if (what.test(command)) return why;
  if (/[|;&<>`$()\n*:]/.test(command)) return '一次申请一条命令，写开头不变的部分，不带 | ; && > $ ( ) * 这些符号。例如 npm test、uv run pytest';
  return null;
}

const ruleOf = (command: string) => `${command}:*`;

export async function askPermission(db: Db, agent: Agent, command: string, why: string, taskId?: number): Promise<{ card: Decision | null; text: string }> {
  const org = loadOrg(agent.project_id);
  const own = org.leads.find((l) => l.name === agent.name)?.allowed_bash ?? [];
  const has = [...org.allowed_bash, ...own].find((r) => r === command || (r.endsWith(':*') && (command === r.slice(0, -2) || command.startsWith(`${r.slice(0, -2)} `))));
  if (has) return { card: null, text: `这条命令已经允许了（${has}）。照这个开头直接运行，不要接管道或 &&；刚允许的从你的下一轮开始生效。` };
  const { rows } = await db.query(
    `SELECT id, status, answer FROM decisions WHERE project_id = $1 AND action->>'type' = $2 AND action->>'command' = $3 AND (status = 'open' OR created_at > now() - interval '7 days') ORDER BY id DESC LIMIT 1`,
    [agent.project_id, ALLOW, command],
  );
  if (rows[0]?.status === 'open') return { card: null, text: `已经在等 CEO 批准（#${rows[0].id}）。先做不需要它的工作。` };
  if (rows[0]?.answer?.answers?.Q1?.option === 'B') return { card: null, text: `CEO 没有同意这条命令（#${rows[0].id}）。换个做法，不要再申请。` };
  const words = wordsFor(org.language);
  const risk = riskOf(command);
  const card = await insertDecision(db, {
    projectId: agent.project_id,
    raisedBy: agent.id,
    level: 'ceo',
    kind: 'choice',
    title: words(`Allow ${command}?`, `允许运行 ${command} 吗？`),
    context: `${why}${risk ? `\n\n⚠️ ${words(...risk)}` : ''}`,
    taskId,
    action: { type: ALLOW, command },
    card: {
      questions: [{
        id: 'Q1',
        question: words(`Every command of this project that begins with \`${command}\``, `这个项目里以 \`${command}\` 开头的命令`),
        options: [
          { id: 'A', label: words('Allow and remember', '允许并记住'), pros: [words('Not asked again', '以后不再询问')], cons: [words('Counts for every agent of this project', '对这个项目的所有 Agent 生效')], cost: '—', reversible: true },
          { id: 'B', label: words('Do not allow', '不允许'), pros: [words('Nothing changes', '保持现在的限制')], cons: [words('The agent has to do without it', 'Agent 要换一种做法')], cost: '—', reversible: true },
          { id: 'C', label: words('Allow every command in this project', '项目里的命令都允许'), pros: [words('No more questions about commands', '不再询问任何命令')], cons: [words('Changes the permissions of the project to “This project only”', '项目权限改为“只限本项目”')], cost: '—', reversible: true },
        ],
        recommendation: risk ? 'B' : 'A',
      }],
    },
  });
  await logEvent(db, agent.project_id, agent.id, 'permission.asked', { command, decision: card.id });
  return { card, text: `已向 CEO 申请（#${card.id}），他点一下就能批准，答复后会叫醒你。这之前先做不需要它的工作，不要反复重试，也不要让他去别处放行。` };
}

export async function answeredPermission(db: Db, d: Decision, a: Answer): Promise<void> {
  if (d.action?.type !== ALLOW) return;
  const option = a.answers?.Q1?.option;
  const { command } = d.action as { command: string };
  if (option === 'A') savePermissions(d.project_id, { commands: [...loadOrg(d.project_id).allowed_bash, ruleOf(command)] });
  else if (option === 'C') savePermissions(d.project_id, { access: 'project' });
  else return;
  await logEvent(db, d.project_id, null, 'permissions.changed', { ...(option === 'A' ? { command } : { access: 'project' }), decision: d.id });
  emitChange({ projectId: d.project_id, type: 'settings' });
}
