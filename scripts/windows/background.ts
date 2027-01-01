import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, realpathSync, renameSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { delimiter, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { config, ROOT } from '../../src/config.ts';
import { say } from '../../src/language.ts';
import { STOP_PIPE } from '../../src/supervisor.ts';

// Runs the coordinator on Windows without a window, and at every logon if wanted.
//   node scripts/windows/background.ts start | stop | install | remove
// Output goes to logs\coordinator.log (10 MB, one old copy). Nothing here needs an administrator.

const SUPERVISOR = join(ROOT, 'src', 'supervisor.ts');
const MAIN = join(ROOT, 'src', 'main.ts');
const MAX_LOG = 10 * 1024 * 1024;

// What Windows starts when this user logs on; listed under Startup apps in the Task Manager.
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const NAME = 'Castores';
const MAX_RUN = 260; // Windows leaves out what is longer
// conhost --headless: a console program of its own would show an empty window for a moment.
export const runValue = (node: string, root: string): string => `conhost.exe --headless "${node}" "${root}\\scripts\\windows\\background.ts" start`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const answers = (): Promise<boolean> => fetch(`http://${config.host}:${config.port}/api/system`).then(() => true, () => false);

// The processes of this installation by the script they run: a number that was written down may belong to another program by now.
function running(script: string): number[] {
  const find = `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($env:CAST_SCRIPT, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { $_.ProcessId }`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', find], { env: { ...process.env, CAST_SCRIPT: script }, encoding: 'utf8', windowsHide: true });
  return (r.stdout ?? '').split(/\s+/).filter(Boolean).map(Number);
}

function start(): void {
  const logs = join(ROOT, 'logs');
  mkdirSync(logs, { recursive: true });
  const file = join(logs, 'coordinator.log');
  if (existsSync(file) && statSync(file).size > MAX_LOG) renameSync(file, join(logs, 'coordinator.1.log'));
  const log = openSync(file, 'a');
  // the coordinator itself waits for the database
  if (spawnSync('docker', ['info'], { stdio: 'ignore', windowsHide: true }).status === 1) spawn('docker', ['desktop', 'start'], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => undefined).unref();
  // what npm has installed next to Node is not always on the PATH that a logon gives
  const env = { ...process.env, PATH: [process.env.PATH, dirname(process.execPath)].filter(Boolean).join(delimiter) };
  spawn(process.execPath, [SUPERVISOR], { cwd: ROOT, env, detached: true, stdio: ['ignore', log, log], windowsHide: true }).unref();
}

async function ready(): Promise<void> {
  for (let i = 0; i < 120; i++) {
    if (await answers()) return console.log(say(`Ready: http://${config.host}:${config.port}/desk/`, `好了：http://${config.host}:${config.port}/desk/`));
    await sleep(1000);
  }
  fail(say('Not ready after 2 minutes. Look at the end of logs\\coordinator.log (Docker is slow the first time)', '2 分钟还没启动好。看看 logs\\coordinator.log 最后几行（Docker 第一次打开会慢一些）'));
}

const call = (): Promise<boolean> => new Promise((r) => { const c = connect(STOP_PIPE, () => (c.end(), r(true))).on('error', () => r(false)); });

// It is asked to, and only ended if nobody answers: then it can still stop its agents and put them back in the queue.
async function stop(): Promise<boolean> {
  const found = running(SUPERVISOR);
  if (found.length && !(await call())) for (const pid of found) process.kill(pid);
  for (let i = 0; i < 40; i++) {
    if (!running(MAIN).length) return found.length > 0;
    await sleep(1000); // it stops its agents first
  }
  return fail(say('It has not stopped after 40 seconds; wait a little and run this again', '40 秒还没停下，稍等再运行一次'));
}

function unregister(): void {
  spawnSync('reg', ['delete', RUN, '/v', NAME, '/f'], { stdio: 'ignore', windowsHide: true });
  // up to 0.2 it was a scheduled task
  spawnSync('schtasks', ['/Delete', '/TN', NAME, '/F'], { stdio: 'ignore', windowsHide: true });
}

async function main(command: string | undefined): Promise<void> {
  if (process.platform !== 'win32') fail(say('This script is for Windows only', '这个脚本只用于 Windows'));
  if (!['start', 'stop', 'install', 'remove'].includes(command ?? '')) fail(say('Usage: node scripts/windows/background.ts start | stop | install | remove', '用法：node scripts/windows/background.ts start | stop | install | remove'));

  if (command === 'stop' || command === 'remove') {
    if (command === 'remove') unregister();
    const was = await stop();
    console.log(command === 'remove' ? say('It no longer starts by itself and is not running in the background.', '已取消开机自启，后台也没有在运行。') : was ? say('Stopped.', '已停止。') : say('It was not running in the background.', '后台没有在运行。'));
    return;
  }

  if (!existsSync(join(ROOT, '.env')) && !process.env.DATABASE_URL) fail(say('There is no .env yet: run npm run setup', '还没有 .env，先运行 npm run setup'));
  if (command === 'install') {
    // version managers put a link on the PATH that is gone after a restart
    const value = runValue(realpathSync.native(process.execPath), ROOT.replace(/\\$/, ''));
    if (value.length > MAX_RUN) fail(say('The path of this folder is too long for a start at logon: move it closer to the top of the disk', '这个文件夹的路径太长，不能设成开机启动。把它移到离磁盘根目录近一点的地方'));
    unregister();
    const r = spawnSync('reg', ['add', RUN, '/v', NAME, '/t', 'REG_SZ', '/d', value, '/f'], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) fail(say(`Windows refused: ${r.stderr.trim()}`, `Windows 没有接受：${r.stderr.trim()}`));
    console.log(say('Done: it starts in the background whenever you log on.', '已设置：登录 Windows 后自动在后台启动。'));
  }
  if (await answers()) return console.log(say(`It is running already: http://${config.host}:${config.port}/desk/`, `已经在运行：http://${config.host}:${config.port}/desk/`));
  if (!running(SUPERVISOR).length) start();
  await ready();
}

if (import.meta.main) await main(process.argv[2]);
