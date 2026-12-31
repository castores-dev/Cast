import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';

// The skills a command line tool brings along: made by its vendor, come with the account, or put into its own folder by
// the user. The vendor has a reason for them, so an agent has them all, unless its project does without one
// (../own-skills.ts).
export type OwnSkill = {
  name: string; // as the tool itself calls it
  description: string;
  origin: 'vendor' | 'account' | 'user';
  path: string | null; // of its SKILL.md; null: the tool keeps it to itself
  tokens?: number; // what naming it to an agent takes, if the tool says so
};

// Those that the log of a turn says the tool had. Undefined: this tool does not write that down.
export function hadIn(log: string): string[] | undefined {
  const at = log.search(/^\{[^\n]*"subtype":"init"/m);
  if (at < 0) return;
  try {
    const { skills } = JSON.parse(log.slice(at, log.indexOf('\n', at) + 1 || undefined));
    return Array.isArray(skills) ? skills.map(String) : undefined;
  } catch {
    return; // cut off
  }
}

const MAIN = 'SKILL.md';
const front = (text: string): any => {
  try {
    return parse(/^\ufeff?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '');
  } catch {
    return null;
  }
};
const line = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');

// The skills in the folders of `dir`. Not those that only a person can call up: an agent is never told of them.
export async function skillsIn(dir: string, origin: OwnSkill['origin'], prefix = ''): Promise<OwnSkill[]> {
  const all = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(all.filter((e) => !e.name.startsWith('.')).map(async (e): Promise<OwnSkill[]> => {
    const path = join(dir, e.name, MAIN);
    const text = await readFile(path, 'utf8').catch(() => null);
    if (text === null) return [];
    const policy = await readFile(join(dir, e.name, 'agents', 'openai.yaml'), 'utf8').catch(() => '');
    if (/^\s*allow_implicit_invocation:\s*false\b/m.test(policy)) return [];
    const head = front(text);
    if (head?.['disable-model-invocation'] === true) return [];
    return [{ name: prefix + (line(head?.name) || e.name), description: line(head?.description), origin, path }];
  }));
  return found.flat().sort((a, b) => a.name.localeCompare(b.name));
}

// Whatever lies in a home directory that only this tool uses: .tool/skills, .config/tool/skills, and what is below them
// in a folder with a dot, where vendors keep their own.
export async function skillsOfHome(home: string): Promise<OwnSkill[]> {
  const below = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => join(dir, e.name));
  const tools = [...(await below(home)).filter((d) => /[\\/]\.[^\\/]+$/.test(d)), ...(await below(join(home, '.config')))];
  const places = await Promise.all(tools.map(async (d) => [join(d, 'skills'), ...(await below(join(d, 'skills'))).filter((x) => /[\\/]\.[^\\/]+$/.test(x))]));
  const all = (await Promise.all(places.flat().map((d) => skillsIn(d, 'vendor')))).flat();
  return all.filter((s, i) => all.findIndex((x) => x.name === s.name) === i);
}
