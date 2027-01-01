import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.ts';
import { git } from '../git.ts';
import { paths, type Org } from '../project.ts';
import { cacheEnv, settingsAround, toolsInHome } from '../runtimes/room.ts';
import { seatbelt } from '../runtimes/seatbelt.ts';
import { which } from '../runtimes/program.ts';

// An agent has its page opened before it asks the CEO to look at it. Nobody presses a button for that, so the program
// is held as the agent's own commands are, and does not run where that is not possible.

export type Hold =
  | { how: 'plain' } // as the agent could run it itself
  | { how: 'fence' } // inside the macOS sandbox
  | { how: 'ask' } // the project lists its commands, and this one is not on the list
  | { how: 'never' }; // the agent's commands are held by its own tool here, which Cast cannot do

const CHAINED = /[|;&<>`$()\n\\]/;
// Whether the rules of a project let an agent run it; each command of a chain by itself.
export function isListed(rules: string[], command: string): boolean {
  return command.split('&&').map((c) => c.trim().replace(/\$PORT\b|%PORT%/g, 'PORT')).every((c) => c !== '' && !CHAINED.test(c) && rules.some((rule) => {
    const start = rule.replace(/:\*$/, '');
    if (start === rule) return new RegExp(`^${rule.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(c);
    return c === start || c.startsWith(`${start} `);
  }));
}

export function holdOf(org: Org, command: string | null, { approved, lead }: { approved: boolean; lead?: string | null }, platform: NodeJS.Platform = process.platform): Hold {
  const { access } = org.permissions;
  if (command === null || access === 'full') return { how: 'plain' };
  if (access === 'listed') {
    if (isListed([...org.allowed_bash, ...(org.leads.find((l) => l.name === lead)?.allowed_bash ?? [])], command)) return { how: 'plain' };
    return { how: approved && platform === 'darwin' ? 'fence' : 'ask' };
  }
  if (platform === 'darwin') return { how: 'fence' };
  return { how: platform === 'linux' && which('bwrap') && which('socat') ? 'never' : 'plain' };
}

export function fenceFor(org: Org, cwd: string, scratch: string): { profile: string; env: Record<string, string> } {
  const { cache } = paths(org.id);
  return {
    profile: seatbelt({
      bin: null, pack: null, cwd, write: true, online: true, cache, git: null, scratch, own: { read: [], write: [] },
      readable: [paths(org.id).worktree(''), ...settingsAround(cwd), ...toolsInHome()], denied: org.denied_paths, port: config.port,
    }),
    env: { ...cacheEnv(cache), TMPDIR: scratch },
  };
}

// What a version is, in one word: the same files give the same one, in whichever branch they are.
export async function stateOf(dir: string): Promise<string> {
  const [tree, changed] = await Promise.all([git(dir, 'rev-parse', 'HEAD^{tree}'), git(dir, 'status', '--porcelain=v1', '-uall')]);
  if (!changed.trim()) return tree.trim();
  const hash = createHash('sha256').update(tree).update(changed).update(await git(dir, 'diff', 'HEAD'));
  for (const line of changed.split('\n')) {
    if (!line.startsWith('??')) continue;
    const s = statSync(join(dir, line.slice(3).replace(/^"|"$/g, '')), { throwIfNoEntry: false });
    hash.update(`${s?.size} ${s?.mtimeMs}`);
  }
  return hash.digest('hex').slice(0, 40);
}
