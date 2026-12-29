import { config } from './config.ts';
import { migrate } from './db/migrate.ts';
import { createPool, waitForDb, type Db } from './db/pool.ts';
import { say, TERMINAL } from './language.ts';
import { createProject, languages } from './new-project.ts';
import { initProject, loadOrg, type Org } from './project.ts';
import { getDirector, listAgents, requestWake } from './store.ts';

const [command, ...args] = process.argv.slice(2);
const usage = say(
  `Usage:
  npm run new-project -- <name> <repository> [team] [language]
      Sets up a team for a project. Teams: solo (the default), standard, layered. Languages: en, zh.
  npm run init-project -- <name>
      The same from a file you wrote yourself, projects/<name>.yaml
  npm run kickoff -- <name> [what you want]
      Has the director look at the project again and write a first report`,
  `用法：
  npm run new-project -- <名字> <仓库地址> [团队] [语言]
      给一个项目建好团队。团队：solo（默认）、standard、layered。语言：zh、en。
  npm run init-project -- <名字>
      同上，但用你自己写好的 projects/<名字>.yaml
  npm run kickoff -- <名字> [你想要什么]
      让总监重新看一遍项目，写第一份汇报`,
);

async function kickoff(db: Db, project: string, note = ''): Promise<void> {
  const director = await getDirector(db, project);
  await requestWake(
    db,
    director.id,
    `首次接入：读项目的 README、CLAUDE.md 或 AGENTS.md，以及规格和计划文档（有的话），弄清当前阶段。这一轮不要立项、不要派活，只用 publish_briefing 发出第一份汇报：你理解的当前阶段、建议的下一步（排好优先级）、需要 CEO 确认的问题（做成决策卡）。${note ? `CEO 补充：${note}` : ''}`,
  );
}

async function setUp(db: Db, org: Org): Promise<void> {
  await initProject(db, org);
  console.log(say(`Project ${org.id} is set up:`, `项目 ${org.id} 已就绪：`));
  for (const a of await listAgents(db, org.id)) console.log(`  ${a.title} (${a.name})`);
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
    if (command === 'init') await setUp(db, loadOrg(project));
    if (command === 'new') {
      const language = languages.find((l) => rest.slice(1).includes(l)) ?? TERMINAL;
      const team = rest.slice(1).find((x) => x !== language) ?? 'solo';
      const { org, commands } = await createProject({ id: project, repo: rest[0], team, language });
      await setUp(db, org);
      await kickoff(db, org.id);
      console.log(
        commands.length
          ? say(`The agents may run: ${commands.join(', ')}`, `Agent 可以运行：${commands.join('、')}`)
          : say('No test command was recognised. Add it under allowed_bash.', '没有认出测试命令，请自己写到 allowed_bash 里。'),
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
  console.error(e?.stderr?.trim() || e?.message || e);
  process.exitCode = 1;
});
