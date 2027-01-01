import { spawn, type ChildProcess } from 'node:child_process';
import { SANDBOX_EXEC } from '../runtimes/seatbelt.ts';
import { onWindows } from '../runtimes/start.ts';

// The first process of the group waits on a pipe that nobody writes to. It ends when the coordinator does, even when
// that was killed and could not clean up; a program left behind would keep its port, and the next preview from starting.
const GUARD = `(read x <&3; trap '' TERM; kill -TERM 0; sleep 10; kill -KILL 0) >/dev/null 2>&1 & w=$!
(eval "$1") 3<&-; c=$?; kill $w 2>/dev/null; exit $c`;

// In a process group of its own. Its input stays open: some programs stop when it ends. `fence`: the profile of a macOS
// sandbox that it runs in.
export function runCommand(command: string, { cwd, env, fence }: { cwd: string; env: NodeJS.ProcessEnv; fence?: string }): ChildProcess {
  if (onWindows) return spawn(command, { cwd, env, shell: true, stdio: 'pipe', windowsHide: true });
  const sh = ['/bin/sh', '-c', GUARD, 'sh', command];
  const [bin, ...args] = fence ? [SANDBOX_EXEC, '-p', fence, ...sh] : sh;
  return spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], detached: true });
}
