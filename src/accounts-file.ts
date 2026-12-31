import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';

// What Castores keeps about the subscriptions of this machine, in one file outside the repository. An entry per
// account goes by the account's id ({ "claude-2": { "name": "Work" } }); besides those there are
//   order    the ids as the user has put them, the first one is used first
//   clis     command line tools that the user added by the command that starts them (runtimes/catalog.ts)
//   learned  what an account turned out to be able to do, or not (subscriptions.ts)
export type AccountsFile = {
  order?: string[];
  clis?: Record<string, { label: string; command: string[] }>;
  learned?: Record<string, Record<string, { yes: boolean; plan: string | null; at: string }>>;
  [id: string]: unknown;
};

const file = () => join(config.accountsDir, 'subscriptions.json');

export function readAccounts(): AccountsFile {
  if (!existsSync(file())) return {};
  try {
    return JSON.parse(readFileSync(file(), 'utf8'));
  } catch (e: any) {
    throw new Error(`${file()} does not load: ${e?.message ?? e}`);
  }
}

export function writeAccounts(all: AccountsFile): void {
  mkdirSync(config.accountsDir, { recursive: true, mode: 0o700 });
  writeFileSync(`${file()}.new`, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
  renameSync(`${file()}.new`, file());
}
