import { existsSync, readFileSync } from 'node:fs';
import { homedir, version } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// The number of the release, as it is on the disk now; VERSION: of what is running.
export const versionNow = (): string => {
  try {
    return String(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version);
  } catch {
    return ''; // it is being updated
  }
};
export const VERSION = versionNow();
// The system in words; on Windows its own name for itself tells 10 from 11.
export const systemName = (): string => ({ darwin: 'macOS', win32: version() }[process.platform as string] ?? 'Linux');

// Exit code that tells the supervisor (src/supervisor.ts) to start a fresh process on the new code.
export const RESTART_EXIT_CODE = 75;

// Every name in our .env: these belong to the coordinator and are kept from the agents (runtimes/env.ts).
export const DOTENV_KEYS = new Set<string>();

// Minimal .env loader: real environment variables win over the file.
function loadDotEnv(): void {
  const file = join(ROOT, '.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    DOTENV_KEYS.add(m[1]);
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
loadDotEnv();

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (see .env.example)`);
  return v;
}

export const config = {
  get databaseUrl() {
    return required('DATABASE_URL');
  },
  get testDatabaseUrl() {
    return required('TEST_DATABASE_URL');
  },
  port: Number(process.env.PORT ?? 7788),
  host: '127.0.0.1',
  // 'tailscale': also serve the dashboard (never /mcp) on this machine's Tailscale address.
  remoteAccess: process.env.REMOTE_ACCESS ?? '',
  claudeBin: process.env.CLAUDE_BIN ?? 'claude',
  codexBin: process.env.CODEX_BIN ?? 'codex',
  // how long a "normal" message may wait so messages arriving together wake their reader once
  normalWakeDelayMinutes: Number(process.env.NORMAL_WAKE_DELAY_MINUTES ?? 3),
  workspacesDir: process.env.WORKSPACES_DIR ?? join(ROOT, 'workspaces'),
  projectsDir: process.env.PROJECTS_DIR ?? join(ROOT, 'projects'),
  // further accounts at a vendor sign in here (subscriptions.ts); the second name is from before the rename
  accountsDir: process.env.ACCOUNTS_DIR ?? [join(homedir(), '.castores'), join(homedir(), '.node-coordinator')].find(existsSync) ?? join(homedir(), '.castores'),
  // projects that start from nothing get an ordinary folder here
  newProjectsDir: process.env.NEW_PROJECTS_DIR ?? join(homedir(), 'Castores'),
  promptsDir: join(ROOT, 'templates', 'prompts'),
  orgTemplatesDir: join(ROOT, 'templates', 'orgs'),
};
