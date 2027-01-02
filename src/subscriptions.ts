import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readAccounts, writeAccounts } from './accounts-file.ts';
import { config } from './config.ts';
import { EVERYBODY, type Can, type Kind } from './kinds.ts';
import { isRuntime, removeRuntime, runtimes, specOf } from './runtimes/catalog.ts';
import { homeEnv, makeHome } from './runtimes/home.ts';
import type { Access } from './project.ts';
import type { Account, Model } from './runtimes/types.ts';

// A subscription is one account at one vendor. A vendor's first one has the vendor's own id ('claude')
// and is whatever its CLI is signed in to; every further one is numbered ('claude-2') and signs in to a
// directory of its own, which the CLI is pointed at. Tools that are spoken to over ACP have such a directory
// from their first account on. Org files, agents, workers and quota rows all name subscriptions by id.
//
// The accounts belong to this machine, not to a project, so the list (with the CEO's names for them and the
// order they are used in) and the sign-in directories are kept outside the repository, in config.accountsDir.

export type Subscription = { id: string; vendor: string; name: string; named: boolean; home: string | null };

export const MAX_NAME = 24;
const ID = /^([a-z][a-z0-9]*)(?:-([2-9]|[1-9]\d+))?$/;

// Whether it can be an id at all: a project may still name an account that is no longer on this machine.
export const looksLikeId = (id: string): boolean => ID.test(id);
export const isSubscriptionId = (id: string): boolean => looksLikeId(id) && isRuntime(vendorOf(id));

export function vendorOf(id: string): string {
  const m = ID.exec(id);
  if (!m) throw new Error(`unknown runtime ${id}`);
  return m[1];
}
const numberOf = (id: string): number => Number(ID.exec(id)?.[2] ?? 1);
const idOf = (vendor: string, n: number): string => (n > 1 ? `${vendor}-${n}` : vendor);

// Where an account keeps its sign-in; null: wherever the CLI itself keeps it.
export const homeOf = (id: string): string | null =>
  numberOf(id) > 1 || (isSubscriptionId(id) && specOf(vendorOf(id)).acp) ? join(config.accountsDir, id) : null;

type Entry = { name?: string };
const added = (): string[] => Object.keys(readAccounts()).filter(isSubscriptionId);

// As the user has put them. Without that the usual tools come first and the others as they were added, each
// with all of its accounts.
export function listSubscriptions(): Subscription[] {
  const all = readAccounts();
  const usual = Object.entries(runtimes()).filter(([, r]) => r.usual).map(([id]) => id);
  const known = [...new Set([...usual, ...added()])];
  const there = [...new Set(known.map(vendorOf))].flatMap((v) => known.filter((id) => vendorOf(id) === v).sort((a, b) => numberOf(a) - numberOf(b)));
  const ids = [...new Set([...(all.order ?? []).filter((id) => there.includes(id)), ...there])];
  return ids.map((id) => {
    const vendor = vendorOf(id);
    const n = numberOf(id);
    const own = (all[id] as Entry | undefined)?.name;
    return { id, vendor, name: own ?? `${specOf(vendor).label}${n > 1 ? ` ${n}` : ''}`, named: Boolean(own), home: homeOf(id) };
  });
}

export const nameOf = (id: string): string => listSubscriptions().find((s) => s.id === id)?.name ?? id;

// Puts the subscriptions in this order. Any that is not named keeps its place after the ones that are.
export function orderSubscriptions(ids: unknown): void {
  const there = listSubscriptions().map((s) => s.id);
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some((id) => !there.includes(id))) throw new Error('订阅的顺序不对，刷新后再试');
  writeAccounts({ ...readAccounts(), order: [...ids, ...there.filter((id) => !ids.includes(id))] });
}

function checkedName(name: unknown, own?: string): string {
  const text = String(name ?? '').trim().replace(/\s+/g, ' ');
  if ([...text].length > MAX_NAME) throw new Error(`名字最多 ${MAX_NAME} 个字`);
  if (text && listSubscriptions().some((s) => s.id !== own && s.name === text)) throw new Error(`已经有一个订阅叫 ${text} 了`);
  return text;
}

// An account at a vendor. It still has to be signed in, by the user, with loginCommand().
export function addSubscription(vendor: string, name: unknown): string {
  if (!isRuntime(vendor)) throw new Error(`unknown runtime ${vendor}`);
  const text = checkedName(name);
  // the first account of a tool that is not on every list; its directory may be there from an earlier time
  const first = !listSubscriptions().some((s) => s.vendor === vendor);
  // else a number is not used twice: the directory of a removed account still holds its sign-in
  const taken = [...added(), ...(existsSync(config.accountsDir) ? readdirSync(config.accountsDir) : [])];
  const n = first ? 1 : Math.max(1, ...taken.filter((id) => looksLikeId(id) && vendorOf(id) === vendor).map(numberOf)) + 1;
  const id = idOf(vendor, n);
  makeHome(homeOf(id)!);
  writeAccounts({ ...readAccounts(), [id]: text ? { name: text } : {} });
  return id;
}

// An empty name brings the default one back.
export function renameSubscription(id: string, name: unknown): void {
  if (!listSubscriptions().some((s) => s.id === id)) throw new Error('没有这个订阅');
  const text = checkedName(name, id);
  writeAccounts({ ...readAccounts(), [id]: text ? { name: text } : {} });
}

// Takes an account off the list; its directory stays, signed in as it is. A tool that the user added goes with
// its last account.
export function removeSubscription(id: string): void {
  if (!added().includes(id) || !homeOf(id)) throw new Error('没有这个订阅');
  const { [id]: _, ...rest } = readAccounts();
  writeAccounts(rest);
  const vendor = vendorOf(id);
  if (specOf(vendor).own && !added().some((x) => vendorOf(x) === vendor)) removeRuntime(vendor);
}

// The variable that points the vendor's CLI at this account; nothing for one that is where the CLI looks anyway.
export function accountEnv(id: string): Record<string, string> {
  const home = homeOf(id);
  const { acp, homeVar } = specOf(vendorOf(id));
  return !home ? {} : acp ? homeEnv(home) : { [homeVar]: home };
}

// What the user types in a terminal to sign this account in.
export function loginCommand(id: string, platform: NodeJS.Platform = process.platform): string {
  const { login, homeVar, acp } = specOf(vendorOf(id));
  const home = homeOf(id);
  if (!home) return login;
  // the same in the Command Prompt and in PowerShell, and nothing of it stays behind in the window
  if (platform === 'win32') return `cmd /c "${Object.entries(acp ? homeEnv(home, platform) : { [homeVar]: home }).map(([k, v]) => `set ${k}=${v}&& `).join('')}${login}"`;
  const short = home.startsWith(`${homedir()}/`) ? `~/${home.slice(homedir().length + 1)}` : home;
  return `${homeVar}=${/^[\w~./-]+$/.test(short) ? short : `'${home.replaceAll("'", `'\\''`)}'`} ${login}`;
}

// ---- what is known of each account: as its adapter last said (scheduler.ts asks), and as work has shown ----

const said = new Map<string, Pick<Account, 'installed' | 'loggedIn' | 'plan' | 'at' | 'can' | 'standing' | 'sees' | 'held'>>();
export const noteAccount = (id: string, a: Account | null): void =>
  void (a && said.set(id, { installed: a.installed, loggedIn: a.installed && a.loggedIn, plan: a.plan, at: a.at, can: a.can, standing: a.standing, sees: a.sees, held: a.held }));
export const noteSignedOut = (id: string): void => void said.set(id, { installed: true, plan: null, ...said.get(id), loggedIn: false });
// Whether the work of both comes from the same models, so that one looking at the other's would see no more than itself.
export const sameMaker = (a: string, b: string): boolean => vendorOf(a) === vendorOf(b) && said.get(a)?.at === said.get(b)?.at;
// What is different for it in a project with this access
function heldIn(id: string, access: Access): Account['held'] {
  const held = said.get(id)?.held;
  return access === 'full' || (held?.listed && access !== 'listed') ? undefined : held;
}
// Whether work can go to it, in a project with this access; undefined: not asked yet
export const isSignedIn = (id: string, access: Access): boolean | undefined => (heldIn(id, access)?.trouble ? false : said.get(id)?.loggedIn);
// A tool that is not on this computer is no subscription to speak of: the two that are on every list from the start may be missing.
export const isThere = (id: string): boolean => said.get(id)?.installed !== false;
// Whether it can carry an agent of the team. Most tools only say so when they are asked.
export const canLead = (id: string): boolean => specOf(vendorOf(id)).standing || said.get(id)?.standing === true;
// undefined: it has not said
export const canSee = (id: string): boolean | undefined => said.get(id)?.sees;

// A tool that ends before it has begun, as another version or a broken installation does, will do so with the next task,
// too. So it is left alone for a while, and then tried again.
const REST_MINUTES = [10, 20, 30];
const broken = new Map<string, { times: number; until: number; error: string }>();
export function noteStart(id: string, failed: string | null): void {
  if (failed === null) return void broken.delete(id);
  const times = (broken.get(id)?.times ?? 0) + 1;
  broken.set(id, { times, until: Date.now() + REST_MINUTES[Math.min(times, REST_MINUTES.length) - 1] * 60_000, error: failed });
}
// What it said when it did not start, as long as it is left alone for that; null: nothing is wrong
export const brokenWhy = (id: string): string | null => {
  const b = broken.get(id);
  return b && b.until > Date.now() ? b.error : null;
};

// The models that each account was offered when it was last asked (scheduler.ts); before that, nothing.
const offered = new Map<string, Model[]>();
export const noteModels = (id: string, list: Model[]): void => void offered.set(id, list);
export const modelsOf = (id: string): Model[] => offered.get(id) ?? [];
// Whether this vendor's tool can be started with it: as listed here, or as it has said itself.
export const hasModel = (vendor: string, model: string): boolean =>
  specOf(vendor).models.includes(model) || [...offered].some(([id, list]) => vendorOf(id) === vendor && list.some((m) => m.id === model || m.is === model));

// A tool may offer what the plan does not include, and some say nothing at all. So what came of really trying
// counts more, for a while: plans and tools change.
const LEARNED_FOR_MS = 7 * 86400_000;
export function learn(id: string, kind: Kind, yes: boolean): void {
  const all = readAccounts();
  const now = { yes, plan: said.get(id)?.plan ?? null, at: new Date().toISOString() };
  writeAccounts({ ...all, learned: { ...all.learned, [id]: { ...all.learned?.[id], [kind]: now } } });
}

// Whether an account can do this kind of work in a project with this access; undefined: nobody knows until it is tried.
export function canDo(id: string, kind: Kind, access: Access, file = readAccounts()): boolean | undefined {
  if (heldIn(id, access)?.can?.[kind] === false) return false;
  const seen = file.learned?.[id]?.[kind];
  const fresh = seen && Date.now() - Date.parse(seen.at) < LEARNED_FOR_MS && seen.plan === (said.get(id)?.plan ?? seen.plan);
  return fresh ? seen.yes : said.get(id)?.can?.[kind] ?? (EVERYBODY.includes(kind) || undefined);
}
export function abilitiesOf(id: string, kinds: readonly Kind[], access: Access): Can {
  const file = readAccounts();
  return Object.fromEntries(kinds.map((k) => [k, canDo(id, k, access, file)]).filter(([, yes]) => yes !== undefined));
}
