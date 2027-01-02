// First run: writes .env if there is none and says what this computer still needs. Safe to repeat.
//   npm run setup
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { spawnSync } from 'cross-spawn';
import pg from 'pg';
import { DOTENV_KEYS, ROOT } from '../src/config.ts';
import { say } from '../src/language.ts';
import { agentEnv } from '../src/runtimes/env.ts';
import { installedTools } from '../src/runtimes/here.ts';
import { runtimeFor } from '../src/runtimes/index.ts';
import { listSubscriptions, loginCommand } from '../src/subscriptions.ts';

const free = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer().once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
async function firstFree(from: number): Promise<number> {
  for (let port = from; port < from + 100; port++) if (await free(port)) return port;
  throw new Error(`no free port from ${from} to ${from + 99}`);
}

const envFile = join(ROOT, '.env');
if (existsSync(envFile)) {
  console.log(say('.env is there already, left as it is.', '.env 已经有了，没有改动。'));
} else {
  const [password, dbPort, port] = [randomBytes(18).toString('hex'), await firstFree(5433), await firstFree(7788)];
  const env = readFileSync(join(ROOT, '.env.example'), 'utf8')
    .replaceAll('change-me', password)
    .replaceAll('5433', String(dbPort))
    .replace(/^PORT=.*$/m, `PORT=${port}`);
  writeFileSync(envFile, env, { mode: 0o600 });
  console.log(say(`Wrote .env (dashboard on port ${port}, database on port ${dbPort}).`, `已写好 .env（看板用 ${port} 端口，数据库用 ${dbPort} 端口）。`));
}

// Asked the way the coordinator will: an agent that runs this has a sign-in of its own, which does not count.
const works = (bin: string, ...args: string[]) => spawnSync(bin, args, { stdio: 'ignore', timeout: 30_000, env: agentEnv() }).status === 0;
// Docker is only there for the database: one that answers at the address in .env will do.
const databaseAnswers = async (): Promise<boolean> => {
  if (!DOTENV_KEYS.has('DATABASE_URL')) return false; // .env has just been written
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000 });
  return client.connect().then(() => true, () => false).finally(() => client.end().catch(() => undefined));
};
// Claude Code runs the commands of the agents in Bash, which Git for Windows brings along.
const gitBash = (): boolean => {
  const core = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim();
  return [process.env.CLAUDE_CODE_GIT_BASH_PATH, core && join(core, '../../../bin/bash.exe')].some((f) => f && existsSync(f));
};
// One tool that does the work is enough, whichever vendor it is from. Those that keep their sign-in with Cast are connected
// on the dashboard, so until then there is nothing to ask them.
const tools = await Promise.all(
  installedTools().map(async ({ id, spec }) => {
    const accounts = listSubscriptions().filter((s) => s.vendor === id);
    const asked = await Promise.all(accounts.map((s) => runtimeFor(s.id).account?.().catch(() => null)));
    const fix = accounts.length
      ? say(`not signed in: run \`${loginCommand(accounts[0].id)}\``, `未登录：运行 \`${loginCommand(accounts[0].id)}\``)
      : say('connect it on the dashboard, under Settings → Subscriptions', '启动后在看板的“设置 → 订阅”里接入');
    return { id, label: spec.label, ok: asked.some((a) => a?.loggedIn), later: !accounts.length, fix };
  }),
);
const INSTALL = say(
  'install one, for example `npm install -g @anthropic-ai/claude-code` or `npm install -g @openai/codex`. All that work: README.md, "Supported Agents"',
  '安装其中一个，例如 `npm install -g @anthropic-ai/claude-code` 或 `npm install -g @openai/codex`。全部可用的工具：README.zh-CN.md 的“支持的 Agent”',
);
const needed: [string, boolean, string][] = [
  ['Node 24+', Number(process.versions.node.split('.')[0]) >= 24, say('install it from https://nodejs.org', '到 https://nodejs.org 安装')],
  ['Git', works('git', '--version'), say('install it from https://git-scm.com', '到 https://git-scm.com 安装')],
  ...(process.platform === 'win32' && tools.some((x) => x.id === 'claude') ? [['Git Bash', gitBash(), say('install Git for Windows from https://git-scm.com', '到 https://git-scm.com 安装 Git for Windows')] satisfies [string, boolean, string]] : []),
  ['Docker', works('docker', 'info') || (await databaseAnswers()), say('install Docker Desktop from https://docker.com and open it', '到 https://docker.com 安装 Docker Desktop，并打开它')],
  [say('A coding agent, any one', '编程 Agent，任意一个'), tools.some((x) => x.ok || x.later), tools.length ? say('sign in to one of those below, or connect the models of another vendor: docs/guide.md, "Models of other vendors"', '登录下面的任意一个，或者接入其他厂商的模型：docs/guide.zh-CN.md 的“其他厂商的模型”') : INSTALL],
];
console.log();
for (const [what, ok, fix] of needed) console.log(`${ok ? '✓' : '✗'} ${what}${ok ? '' : `: ${fix}`}`);
for (const x of tools) console.log(`  ${x.ok ? '✓' : '–'} ${x.label}${x.ok ? '' : `: ${x.fix}`}`);

const missing = needed.filter(([, ok]) => !ok).length;
console.log(`\n${missing ? say('Fix what is marked ✗, then run `npm run setup` again.', '先解决打 ✗ 的，再运行一次 `npm run setup`。') : say('Ready. Next: npm run db:up', '都准备好了。下一步：npm run db:up')}`);
process.exitCode = missing ? 1 : 0;
