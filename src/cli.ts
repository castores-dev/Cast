import { config } from './config.ts';
import { migrate } from './db/migrate.ts';
import { createPool, waitForDb, type Db } from './db/pool.ts';
import { say, TERMINAL, Trouble } from './language.ts';
import { someoneLeads } from './main-agent.ts';
import { createProject, kickoff, languages } from './new-project.ts';
import { initProject, loadOrg, type Org } from './project.ts';
import { runtimeFor } from './runtimes/index.ts';
import { listAgents } from './store.ts';
import { listSubscriptions, noteAccount } from './subscriptions.ts';

const [command, ...args] = process.argv.slice(2);
const usage = say(
  `Usage:
  npm run new-project -- <name> <project> [team] [language]
      Sets up a team for a project: the address of its repository, or its folder on this computer. Teams: solo (the default), standard, layered. Languages: en, zh.
  npm run init-project -- <name>
      The same from a file you wrote yourself, projects/<name>.yaml
  npm run kickoff -- <name> [what you want]
      Has the director look at the project again and write a first report`,
  `用法：
  npm run new-project -- <名字> <项目> [团队] [语言]
      给一个项目建好团队。项目写仓库地址，或者这台电脑上的文件夹。团队：solo（默认）、standard、layered。语言：zh、en。
  npm run init-project -- <名字>
      同上，但用你自己写好的 projects/<名字>.yaml
  npm run kickoff -- <名字> [你想要什么]
      让总监重新看一遍项目，写第一份汇报`,
);

async function report(db: Db, org: Org): Promise<void> {
  console.log(say(`Project ${org.id} is set up:`, `项目 ${org.id} 已就绪：`));
  for (const a of await listAgents(db, org.id)) console.log(`  ${a.title} (${a.name})`);
}

// A new team starts on the first subscription that is signed in, so somebody has to ask them.
async function askAccounts(): Promise<void> {
  const all = await Promise.all(listSubscriptions().map(async ({ id }) => ({ id, account: (await runtimeFor(id).account?.().catch(() => null)) ?? null })));
  for (const { id, account } of all) noteAccount(id, account);
  if (!someoneLeads())
    throw new Trouble(
      'No coding agent that can lead a team is signed in yet. `npm run setup` says what is missing. Tools other than Claude Code and Codex are connected on the dashboard, under Settings → Subscriptions; new projects can be set up there, too.',
      '还没有能带团队的编程 Agent 登录。运行 `npm run setup` 查看缺什么。Claude Code 和 Codex 以外的工具在看板的“设置 → 订阅”里接入，项目也可以直接在看板上新建。',
    );
}

async function main(): Promise<void> {
  const [project, ...rest] = args;
  if (!project || !['init', 'new', 'kickoff'].includes(command) || (command === 'new' && !rest.length)) {
    console.log(usage);
    process.exitCode = 1;
    return;
  }
  const db = createPool(config.databaseUrl);
  try {
    await waitForDb(db, 60_000);
    await migrate(db);
    if (command === 'init') {
      await initProject(db, loadOrg(project));
      await report(db, loadOrg(project));
    }
    if (command === 'new') {
      const language = languages.find((l) => rest.slice(1).includes(l)) ?? TERMINAL;
      const team = rest.slice(1).find((x) => x !== language) ?? 'solo';
      await askAccounts();
      const { org } = await createProject({ id: project, repo: rest[0], team, language }, db);
      await report(db, org);
      await kickoff(db, org.id);
      console.log(
        say(
          'The agents are kept to this project: inside it they may change code, run any command and go online. Releases wait for your yes. Change it under Settings → Permissions.',
          'Agent 只限本项目：在项目里可以改代码、运行任何命令、联网。上线要你批准。可在“设置 → 权限”里修改。',
        ),
      );
      console.log(say(`Look through projects/${org.id}.yaml, then run: npm start`, `看一眼 projects/${org.id}.yaml，然后运行：npm start`));
    }
    if (command === 'kickoff') {
      await kickoff(db, project, rest.join(' '));
      console.log(say('The director starts as soon as the coordinator runs (npm start).', '已唤醒总监。协调器启动后（npm start）它就开始工作。'));
    }
  } finally {
    await db.end();
  }
}

await main().catch((e) => {
  console.error(e instanceof Trouble ? say(e.en, e.message) : e?.stderr?.trim() || e?.message || e);
  process.exitCode = 1;
});
