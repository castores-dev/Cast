import { spawnSync } from 'node:child_process';
import { say } from '../../src/language.ts';
import { codexHome } from '../../src/runtimes/codex.ts';
import { setupIn } from '../../src/runtimes/codex-windows.ts';
import { onWindows, programOf } from '../../src/runtimes/start.ts';

// Sets up Codex's own sandbox on a Windows that has none for it (before Windows 11 24H2). Once; Windows asks for an
// administrator.
//   npm run codex:sandbox

if (!onWindows) {
  console.log(say('Only needed on Windows.', '只有 Windows 需要。'));
  process.exit();
}
const home = codexHome();
const [program, ...before] = programOf(process.env.CODEX_BIN ?? 'codex');
const args = [...before, 'sandbox', 'setup', '--elevated', '--user', `${process.env.USERDOMAIN}\\${process.env.USERNAME}`, '--codex-home', home];
console.log(say('Windows asks for an administrator now.', 'Windows 现在会要求管理员确认。'));
spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:CAST_PROGRAM -ArgumentList $env:CAST_ARGS -Verb RunAs -WindowStyle Hidden -Wait'], {
  env: { ...process.env, CAST_PROGRAM: program, CAST_ARGS: args.map((a) => `"${a}"`).join(' ') },
  stdio: 'inherit',
  windowsHide: true,
});
if (!setupIn(home)) {
  console.error(say('It was not set up. Look at the newest file in ', '没有设置成功。看看这里最新的文件：') + `${home}\\.sandbox`);
  process.exit(1);
}
console.log(say('Done: Cast can use Codex. Reload the settings page.', '好了：Cast 可以用 Codex 了。刷新一下设置页。'));
