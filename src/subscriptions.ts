import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { config } from './config.ts';
import { RUNTIMES, RUNTIME_IDS, type RuntimeId } from './runtimes/catalog.ts';

// A subscription is one account at one vendor. A vendor's first one has the vendor's own id ('claude')
// and is whatever its CLI is signed in to; every further one is numbered ('claude-2') and signs in to a
// directory of its own, which the CLI is pointed at. Org files, agents, workers and quota rows all name
// subscriptions by id. Agents themselves only ever name a vendor: which account does the work is the CEO's choice.
//
// The accounts belong to this machine, not to a project, so the list (with the CEO's names for them) and
// the sign-in directories are kept outside the repository, in config.accountsDir.

export type Subscription = { id: string; vendor: RuntimeId; name: string; named: boolean; home: string | null };

export const MAX_NAME = 24;
const ID = new RegExp(`^(${RUNTIME_IDS.join('|')})(?:-([2-9]|[1-9]\\d+))?$`);
const file = () => join(config.accountsDir, 'subscriptions.json');

export const isSubscriptionId = (id: string): boolean => ID.test(id);

export function vendorOf(id: string): RuntimeId {
  const m = ID.exec(id);
  if (!m) throw new Error(`unknown runtime ${id}`);
  return m[1] as RuntimeId;
}
const numberOf = (id: string): number => Number(ID.exec(id)?.[2] ?? 1);

// Where a further account keeps its sign-in; null: wherever the CLI itself keeps it.
export const homeOf = (id: string): string | null => (numberOf(id) > 1 ? join(config.accountsDir, id) : null);

type Entry = { name?: string };
function read(): Record<string, Entry> {
  if (!existsSync(file())) return {};
  try {
    return JSON.parse(readFileSync(file(), 'utf8'));
  } catch (e: any) {
    throw new Error(`${file()} does not load: ${e?.message ?? e}`);
  }
}

function write(entries: Record<string, Entry>): void {
  mkdirSync(config.accountsDir, { recursive: true, mode: 0o700 });
  writeFileSync(`${file()}.new`, JSON.stringify(entries, null, 2) + '\n', { mode: 0o600 });
  renameSync(`${file()}.new`, file());
}

// Vendor by vendor, the first account first.
export function listSubscriptions(): Subscription[] {
  const entries = read();
  const ids = [...new Set([...RUNTIME_IDS, ...Object.keys(entries).filter(isSubscriptionId)])];
  const order = (id: string) => RUNTIME_IDS.indexOf(vendorOf(id)) * 1e6 + numberOf(id);
  return ids.sort((a, b) => order(a) - order(b)).map((id) => {
    const vendor = vendorOf(id);
    const n = numberOf(id);
    return { id, vendor, name: entries[id]?.name ?? `${RUNTIMES[vendor].label}${n > 1 ? ` ${n}` : ''}`, named: Boolean(entries[id]?.name), home: homeOf(id) };
  });
}

export const nameOf = (id: string): string => listSubscriptions().find((s) => s.id === id)?.name ?? id;

function checkedName(name: unknown, own?: string): string {
  const text = String(name ?? '').trim().replace(/\s+/g, ' ');
  if ([...text].length > MAX_NAME) throw new Error(`名字最多 ${MAX_NAME} 个字`);
  if (text && listSubscriptions().some((s) => s.id !== own && s.name === text)) throw new Error(`已经有一个订阅叫 ${text} 了`);
  return text;
}

// A further account at a vendor. It still has to be signed in, by the user, with loginCommand().
export function addSubscription(vendor: string, name: unknown): string {
  if (!(RUNTIME_IDS as string[]).includes(vendor)) throw new Error(`unknown runtime ${vendor}`);
  const text = checkedName(name);
  const entries = read();
  // a number is not used twice: the directory of a removed account still holds its sign-in
  const taken = [...Object.keys(entries), ...(existsSync(config.accountsDir) ? readdirSync(config.accountsDir) : [])];
  const n = Math.max(1, ...taken.filter((id) => isSubscriptionId(id) && vendorOf(id) === vendor).map(numberOf)) + 1;
  const id = `${vendor}-${n}`;
  mkdirSync(homeOf(id)!, { recursive: true, mode: 0o700 });
  write({ ...entries, [id]: text ? { name: text } : {} });
  return id;
}

// An empty name brings the default one back.
export function renameSubscription(id: string, name: unknown): void {
  if (!listSubscriptions().some((s) => s.id === id)) throw new Error('没有这个订阅');
  const text = checkedName(name, id);
  write({ ...read(), [id]: text ? { name: text } : {} });
}

// Takes a further account off the list; its directory stays, signed in as it is.
export function removeSubscription(id: string): void {
  const { [id]: gone, ...rest } = read();
  if (!gone || !homeOf(id)) throw new Error('没有这个订阅');
  write(rest);
}

// The variable that points the vendor's CLI at this account; nothing for the first one.
export function accountEnv(id: string): Record<string, string> {
  const home = homeOf(id);
  return home ? { [RUNTIMES[vendorOf(id)].homeVar]: home } : {};
}

// What the user types in a terminal to sign this account in.
export function loginCommand(id: string, platform: NodeJS.Platform = process.platform): string {
  const { login, homeVar } = RUNTIMES[vendorOf(id)];
  const home = homeOf(id);
  if (!home) return login;
  if (platform === 'win32') return `$env:${homeVar}='${home.replaceAll("'", "''")}'; ${login}`;
  const short = home.startsWith(`${homedir()}/`) ? `~/${home.slice(homedir().length + 1)}` : home;
  return `${homeVar}=${/^[\w~./-]+$/.test(short) ? short : `'${home.replaceAll("'", `'\\''`)}'`} ${login}`;
}
