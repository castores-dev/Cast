import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { config, ROOT } from '../../src/config.ts';
import { say } from '../../src/language.ts';
import { installedTools } from '../../src/runtimes/here.ts';

// Starts the coordinator in the background whenever this user logs on to the Mac (a launchd agent,
// so it can use the login keychain, where some of the tools keep their login). Run again to update it.
//   node scripts/mac/autostart.ts install | remove
const agentFile = (label: string) => join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
// the first name is from before the rename: a Mac that has it keeps it, so that it never starts two
const LABEL = ['local.node-coordinator'].find((l) => existsSync(agentFile(l))) ?? 'local.castores';

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// launchd starts programs with a bare PATH: keep the one of the terminal that installs it, without
// the entries npm adds for the script it is running.
export function cleanPath(path: string, sep = delimiter): string {
  return [...new Set(path.split(sep))].filter((p) => p && !/node_modules/.test(p)).join(sep);
}

export function launchAgentPlist(root: string, path: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>${xml(root)}/scripts/mac/start.sh</string></array>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(path)}</string>
    <key>LANG</key><string>en_US.UTF-8</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>ExitTimeOut</key><integer>30</integer>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`;
}

const launchctl = (...args: string[]) => spawnSync('launchctl', args, { encoding: 'utf8' });

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function answers(): Promise<boolean> {
  return fetch(`http://${config.host}:${config.port}/api/system`).then(() => true, () => false);
}

async function main(command: string | undefined): Promise<void> {
  if (process.platform !== 'darwin') fail(say('This script is for the Mac only; on Windows use npm run autostart:install', '这个脚本只用于 Mac；Windows 用 npm run autostart:install'));
  if (command !== 'install' && command !== 'remove') fail(say('Usage: node scripts/mac/autostart.ts install | remove', '用法：node scripts/mac/autostart.ts install | remove'));
  const domain = `gui/${process.getuid!()}`;
  const service = `${domain}/${LABEL}`;
  const plist = agentFile(LABEL);
  const loaded = () => launchctl('print', service).status === 0;
  const unload = async () => {
    if (!loaded()) return;
    launchctl('bootout', service);
    for (let i = 0; i < 40 && loaded(); i++) await sleep(1000); // it stops its agents first
    if (loaded()) fail(say('The one in the background has not stopped after 40 seconds; wait a little and run this again', '旧的后台协调器 40 秒还没停下，稍等再运行一次'));
  };

  if (command === 'remove') {
    await unload();
    rmSync(plist, { force: true });
    console.log(say('It no longer starts by itself, and the one in the background has stopped. To start it by hand: npm start', '已取消开机自启，后台的协调器也停了。要手动启动：npm start'));
    return;
  }

  const path = cleanPath(process.env.PATH ?? '');
  for (const bin of ['node', 'git', 'docker']) {
    const found = spawnSync('/usr/bin/which', [bin], { env: { ...process.env, PATH: path } }).status === 0;
    if (!found) fail(say(`${bin} was not found. Make it work in this terminal first`, `找不到 ${bin}。先在这个终端里让它能运行，再装自启`));
  }
  if (!installedTools(path).length) fail(say('No coding agent was found, such as Claude Code, Codex or OpenCode. Make one work in this terminal first', '没有找到编程 Agent，例如 Claude Code、Codex 或 OpenCode。先让其中一个能在这个终端里运行，再装自启'));
  if (!existsSync(join(ROOT, '.env'))) fail(say('There is no .env yet: run npm run setup', '还没有 .env，先运行 npm run setup'));
  if (!loaded() && (await answers())) fail(say('It is running in another terminal. Stop it there with Ctrl+C, then run this again', '协调器已经在另一个终端里运行。先在那里按 Ctrl+C 停掉，再运行一次'));

  await unload();
  mkdirSync(dirname(plist), { recursive: true });
  writeFileSync(plist, launchAgentPlist(ROOT.replace(/\/$/, ''), path));
  launchctl('enable', service);
  const r = launchctl('bootstrap', domain, plist);
  if (r.status !== 0) fail(say(`launchd refused: ${r.stderr.trim()}`, `launchd 没有接受：${r.stderr.trim()}`));
  console.log(say('Done: it starts in the background whenever you log on. Starting it now…', '已设置：登录 Mac 后自动在后台启动。现在正在启动…'));
  for (let i = 0; i < 60; i++) {
    if (await answers()) return console.log(say(`Ready: http://${config.host}:${config.port}`, `好了：http://${config.host}:${config.port}`));
    await sleep(2000);
  }
  fail(say('Not ready after 2 minutes. Look at the end of logs/coordinator.log (Docker is slow the first time)', '2 分钟还没启动好。看看 logs/coordinator.log 最后几行（Docker 第一次打开会慢一些）'));
}

if (import.meta.main) await main(process.argv[2]);
