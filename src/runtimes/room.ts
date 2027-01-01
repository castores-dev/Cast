import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// What commands need besides the project, where a run is kept to it: the tools that were installed into the home
// directory, to read, and another place for what package managers fetch, which usually goes there, too.

const IN_HOME = [
  '.local/bin', '.local/share/uv/python', '.local/share/uv/tools', '.local/share/mise', '.local/share/fnm', '.local/share/pnpm', '.nvm', '.volta', '.asdf', '.pyenv', '.rbenv',
  '.rustup', '.cargo/bin', '.bun', '.deno', '.sdkman', 'go/bin', 'Library/pnpm', 'Library/Caches/ms-playwright', '.cache/ms-playwright',
];
export const toolsInHome = (): string[] => IN_HOME.map((d) => join(homedir(), d)).filter((d) => existsSync(d));

// The settings that stand around a worktree so that the project does not go by those of Cast (keepApart in project.ts).
export const settingsAround = (cwd: string): string[] => ['package.json', 'tsconfig.json'].map((f) => join(dirname(cwd), f)).filter((f) => existsSync(f));

// npm gives up on settings it may not read. What counts of them is where the packages come from: many use a mirror.
function registry(): Record<string, string> {
  try {
    const from = readFileSync(join(homedir(), '.npmrc'), 'utf8').match(/^\s*registry\s*=\s*(https?:\/\/[^\s@]+)\s*$/m)?.[1];
    return from ? { npm_config_registry: from } : {};
  } catch {
    return {};
  }
}

export const cacheEnv = (dir: string): Record<string, string> => ({
  XDG_CACHE_HOME: dir, npm_config_cache: join(dir, 'npm'), npm_config_userconfig: '/dev/null', ...registry(), PIP_CACHE_DIR: join(dir, 'pip'), UV_CACHE_DIR: join(dir, 'uv'),
  GOCACHE: join(dir, 'go-build'), GOMODCACHE: join(dir, 'go-mod'), CARGO_HOME: join(dir, 'cargo'),
});
