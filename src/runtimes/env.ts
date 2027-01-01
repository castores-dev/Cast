import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DOTENV_KEYS } from '../config.ts';
import { onWindows, start, stop } from './start.ts';

// Variables a Claude app session sets for its own children. If the coordinator was started from
// inside such a session, passing them on would make the agents try to use that session's sign-in.
// Where Git Bash is on Windows is nothing of a session: the user has set it.
const SESSION_VARS = /^(CLAUDECODE|CLAUDE_CODE_(?!GIT_BASH_PATH$).*|CLAUDE_AGENT_SDK_.*|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_PREVIEW_.*)$/;

// How long a call to one of the coordinator's tools may take. The command line tools give up after a minute by
// themselves; publishing a whole review of the memory takes longer.
export const TOOL_CALL_MS = 10 * 60_000;

// The environment of an agent process. The coordinator's own .env stays out of it: the agents run
// the project's code, which would otherwise pick up our DATABASE_URL, TEST_DATABASE_URL or bot token.
// What a project's agents do need comes from `agent_env` in its org file.
export function agentEnv(extra: Record<string, string> = {}, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const inherited = env.CLAUDE_CODE_ENTRYPOINT !== undefined;
  return {
    ...Object.fromEntries(
      Object.entries(env).filter(
        ([k]) => !SESSION_VARS.test(k) && !DOTENV_KEYS.has(k) && !(inherited && k === 'ANTHROPIC_BASE_URL'),
      ),
    ),
    // In its short form (ADMINI~1) Claude Code refuses every file in it, whatever the rules say.
    ...(onWindows && { TEMP: realpathSync.native(tmpdir()), TMP: realpathSync.native(tmpdir()) }),
    ...extra,
    // Agents keep no memory of their own: shared knowledge goes through the coordinator.
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    // What an agent may run is written down as Bash commands (scheduler.ts). The PowerShell tool, which Claude Code
    // prefers on Windows, does not go by those: everything would be refused. Git for Windows brings Bash along.
    ...(onWindows && { CLAUDE_CODE_USE_POWERSHELL_TOOL: '0' }),
  };
}

// One short question to a vendor's CLI, like whether it is signed in.
export function runCli(bin: string, args: string[], env: Record<string, string> = {}): Promise<{ installed: boolean; ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const child = start(bin, args, { cwd: tmpdir(), env: agentEnv(env), stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => stop(child), 15_000);
    let out = '';
    child.stdout!.on('data', (d) => (out += d));
    child.on('error', () => (clearTimeout(timer), resolve({ installed: false, ok: false, out: '' })));
    child.on('close', (code) => (clearTimeout(timer), resolve({ installed: true, ok: code === 0, out })));
  });
}
