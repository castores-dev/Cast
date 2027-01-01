import { spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, extname, isAbsolute, join } from 'node:path';
import { spawn } from 'cross-spawn';

// Starting a command line tool and stopping it again. On macOS and Linux that is a spawn and a signal; what is special
// about Windows stands here.

export const onWindows = process.platform === 'win32';

// What npm and pnpm put on the PATH on Windows is a .cmd file that calls the program. cmd.exe cuts an argument off at
// the first line break, allows 8,191 characters in all, and does not pass it on when it is stopped. So the program is
// started itself. null: it is no such file.
export function behind(cmdFile: string, text = readFileSync(cmdFile, 'utf8')): string[] | null {
  const [, path] = /"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/.exec(text) ?? [];
  if (!path) return null;
  const file = join(dirname(cmdFile), ...path.split(/[\\/]+/));
  if (/^\.[cm]?js$/i.test(extname(file))) return [process.execPath, file];
  return /\.exe$/i.test(file) ? [file] : null;
}

export const ENDINGS = ['.exe', '.cmd']; // in the order Windows goes by
export function programOf(bin: string, path = process.env.PATH ?? ''): string[] {
  const names = extname(bin) ? [bin] : ENDINGS.map((e) => bin + e);
  const dirs = isAbsolute(bin) || /[\\/]/.test(bin) ? [''] : path.split(delimiter).filter(Boolean).map((d) => d.replace(/^"|"$/g, ''));
  const file = dirs.flatMap((d) => names.map((n) => join(d, n))).find((f) => existsSync(f));
  const program = file && /\.cmd$/i.test(file) ? behind(file) : null;
  return program && existsSync(program.at(-1)!) ? program : [bin];
}

export function start(bin: string, args: string[], options: SpawnOptions): ChildProcess {
  const [program, ...before] = onWindows ? programOf(bin) : [bin];
  const child = spawn(program, [...before, ...args], { windowsHide: true, ...options });
  // One that quits before it has read its task breaks the pipe. Its exit code says so; unheard, this would end Cast.
  child.stdin?.on('error', () => undefined);
  return child;
}

// Windows has no signal to ask with, and stops only the one process it is told to: this takes what that has started, too.
export function stop(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (onWindows) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGTERM');
}
