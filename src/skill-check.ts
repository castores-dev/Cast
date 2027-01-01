import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { clear } from './files.ts';
import { shortPath } from './new-project.ts';
import { Trouble } from './language.ts';

// A skill is a folder with a SKILL.md, the way all vendors have agreed on. It is written by anybody, and agents do what
// it says: before it is taken in, the user sees every file of it, what of it can run and which addresses it names.

export type SkillFile = { path: string; data: Buffer };
export type Package = { name: string; description: string; files: SkillFile[]; source: string };
export type Report = {
  hash: string;
  name: string;
  description: string;
  source: string;
  files: { path: string; size: number }[];
  scripts: string[]; // files that can run
  hosts: string[]; // that its files name
  hidden: number; // characters that nobody can see
};

export const MAX_FILES = 300;
export const MAX_BYTES = 8 * 1024 * 1024;
const MAIN = 'SKILL.md';
const CLONE_MS = 90_000;

const noMain = () => new Trouble('No SKILL.md found. Choose the folder that holds it', '没有找到 SKILL.md，请选择包含它的文件夹');
const tooBig = () => new Trouble(`Too big: at most ${MAX_FILES} files and ${MAX_BYTES / 1024 / 1024} MB`, `太大：最多 ${MAX_FILES} 个文件、${MAX_BYTES / 1024 / 1024} MB`);

export function hashOf(files: SkillFile[]): string {
  const h = createHash('sha256');
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) h.update(`${f.path}\0${f.data.length}\0`).update(f.data);
  return h.digest('hex').slice(0, 24);
}

// What tools leave behind is none of it, and nothing of a skill is hidden from the user.
const left = (part: string) => part.startsWith('.') || part === 'node_modules' || part === '__pycache__';
// The parts of a path as somebody sent it; null: it is not taken along.
function partsOf(path: string): string[] | null {
  const parts = path.split(/[\\/]+/).filter((p) => p && p !== '.');
  if (parts.includes('..') || /[\u0000-\u001f:*?"<>|]/.test(path)) throw new Trouble(`Not a usable file name: ${path}`, `文件名不能用：${path}`);
  return parts.length && !parts.some(left) ? parts : null;
}

// What stands at the top of a SKILL.md.
export function headOf(text: string): { name: string; description: string } {
  const [, head] = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---[^\S\n]*(?:\n|\r|$)/.exec(text) ?? [];
  let it: any = null;
  try {
    it = parse(head ?? '');
  } catch {
    // said below
  }
  const [name, description] = [it?.name, it?.description].map((v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : ''));
  if (!name || !description) throw new Trouble('SKILL.md must begin with a name and a description', 'SKILL.md 开头缺少 name 或 description');
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Trouble('The name may only have lowercase letters, digits and hyphens', 'name 只能用小写字母、数字和连字符');
  return { name, description };
}

// Makes one skill of files that lie together, wherever among them its SKILL.md is.
export function packageOf(files: SkillFile[], source = ''): Package {
  const all = files.flatMap((f) => {
    const parts = partsOf(f.path);
    return parts ? [{ parts, data: f.data }] : [];
  });
  const mains = all.filter((f) => f.parts.at(-1)!.toLowerCase() === MAIN.toLowerCase()).sort((a, b) => a.parts.length - b.parts.length);
  if (!mains.length) throw noMain();
  const deep = mains[0].parts.length - 1;
  if (mains[1] && mains[1].parts.length - 1 === deep) throw new Trouble('There are several skills in it. Choose the folder of one', '里面有多个 skill，请选择其中一个的文件夹');
  const root = mains[0].parts.slice(0, deep).join('/');
  const its = all
    .filter((f) => f.parts.length > deep && f.parts.slice(0, deep).join('/') === root)
    .map((f) => ({ path: f === mains[0] ? MAIN : f.parts.slice(deep).join('/'), data: f.data }));
  if (its.length > MAX_FILES || its.reduce((n, f) => n + f.data.length, 0) > MAX_BYTES) throw tooBig();
  const names = its.map((f) => f.path.toLowerCase());
  if (new Set(names).size !== names.length) throw new Trouble('Two of its files have the same name', '有两个文件重名');
  return { ...headOf(mains[0].data.toString('utf8')), files: its.sort((a, b) => Number(b.path === MAIN) - Number(a.path === MAIN) || a.path.localeCompare(b.path)), source };
}

const PROGRAM = /\.(sh|bash|zsh|fish|command|py|js|mjs|cjs|ts|rb|pl|php|lua|ps1|bat|cmd|exe|dll|so|dylib|jar|app|wasm|scpt|applescript)$/i;
export const isText = (data: Buffer): boolean => !data.subarray(0, 8000).includes(0);
export const canRun = (f: SkillFile): boolean => PROGRAM.test(f.path) || f.data.subarray(0, 2).toString('latin1') === '#!' || /^(?:\x7fELF|MZ|\xcf\xfa\xed\xfe|\xca\xfe\xba\xbe)/.test(f.data.subarray(0, 4).toString('latin1'));
// Letters without width, turned directions and tags: a model reads them, a person does not. The joiner is part of emoji.
const UNSEEN = /[\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069]|(?<!^)\ufeff|[\u{e0000}-\u{e007f}]/gu;

export function report(p: Package): Report {
  const hosts = new Set<string>();
  let hidden = 0;
  for (const f of p.files.filter((x) => isText(x.data))) {
    const text = f.data.toString('utf8');
    for (const [, host] of text.matchAll(/\b(?:https?|wss?|ftp|ssh):\/\/(?:[^\s/@"'`]*@)?([^\s/:?#"'`<>()[\]{}\\,;，。）]+)/gi)) hosts.add(host.toLowerCase().replace(/[.*]+$/, ''));
    hidden += text.match(UNSEEN)?.length ?? 0;
  }
  return {
    hash: hashOf(p.files), name: p.name, description: p.description, source: p.source,
    files: p.files.map((f) => ({ path: f.path, size: f.data.length })),
    scripts: p.files.filter(canRun).map((f) => f.path),
    hosts: [...hosts].filter(Boolean).sort(),
    hidden,
  };
}

// ---- where they come from ----

// The files below a folder. Links are not followed: they could lead anywhere.
export async function filesBelow(dir: string): Promise<SkillFile[]> {
  const files: SkillFile[] = [];
  let bytes = 0;
  const walk = async (at: string): Promise<void> => {
    for (const e of await readdir(join(dir, at), { withFileTypes: true })) {
      if (left(e.name)) continue;
      const path = at ? `${at}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path);
      if (!e.isFile()) continue;
      bytes += (await lstat(join(dir, path))).size;
      if (files.length >= MAX_FILES || bytes > MAX_BYTES) throw tooBig();
      files.push({ path, data: await readFile(join(dir, path)) });
    }
  };
  await walk('');
  return files;
}

export type Found = { place: string; name: string; description: string; project: string | null };

// The skills that the command line tools on this computer have in their own folders, and those that a project brings
// along. `projects`: the clones, by the project's id.
export async function foundHere(projects: Record<string, string>, home = homedir()): Promise<(Found & { dir: string })[]> {
  const places = [
    ...['.claude', '.codex', '.agents'].map((d) => ({ at: join(home, d, 'skills'), project: null as string | null, short: '' })),
    ...Object.entries(projects).flatMap(([project, repo]) => ['.claude', '.codex', '.agents'].map((d) => ({ at: join(repo, d, 'skills'), project, short: `${project}/${d}/skills` }))),
  ];
  const out: (Found & { dir: string })[] = [];
  const seen = new Set<string>();
  for (const { at, project, short } of places)
    for (const name of (await readdir(at).catch(() => [] as string[])).sort()) {
      if (left(name)) continue;
      const dir = await realpath(join(at, name)).catch(() => null);
      const text = dir && !seen.has(dir) ? await readFile(join(dir, MAIN), 'utf8').catch(() => null) : null;
      if (!dir || text === null) continue;
      seen.add(dir);
      try {
        out.push({ dir, place: short ? `${short}/${name}` : shortPath(join(at, name)), ...headOf(text), project });
      } catch {
        // not one that could be used
      }
    }
  return out;
}

const exec = promisify(execFile);
const LINK = /^https:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/?#]+)(?:\/([^?#]*))?)?\/?(?:[?#].*)?$/;

// What a link to GitHub leads to: one skill, or the links to several. Only the files of the skill are fetched, and as
// they are there: Git for Windows would change the ends of the lines.
export async function fromGitHub(link: string, host = 'https://github.com'): Promise<Package | { choose: { name: string; link: string }[] }> {
  const [, owner, repo, ref, rest = ''] = LINK.exec(link.trim()) ?? [];
  if (!owner) throw new Trouble('Enter a link to github.com', '请输入 github.com 上的链接');
  const path = decodeURIComponent(rest).replace(/\/+$/, '').replace(/(^|\/)skill\.md$/i, '');
  const dir = mkdtempSync(join(tmpdir(), 'castores-skill-'));
  const git = async (...args: string[]) =>
    (await exec('git', args, { cwd: dir, timeout: CLONE_MS, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' } })).stdout;
  try {
    await git('clone', '-c', 'core.symlinks=false', '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', '--quiet', '--depth', '1', '--filter=blob:none', '--no-checkout', ...(ref && ref !== 'HEAD' ? ['--branch', decodeURIComponent(ref)] : []), '--', `${host}/${owner}/${repo}.git`, '.').catch((e: any) => {
      throw new Trouble(`This could not be read from GitHub: ${String(e?.stderr || e?.message).trim().split('\n').at(-1)}`, `无法从 GitHub 读取：${String(e?.stderr || e?.message).trim().split('\n').at(-1)}`);
    });
    const within = (root: string) => (p: string) => !root || p.startsWith(`${root}/`);
    const all = (await git('ls-tree', '-r', '-z', '--name-only', 'HEAD')).split('\0').filter(Boolean).filter(within(path));
    const roots = all.filter((p) => basename(p).toLowerCase() === MAIN.toLowerCase()).map((p) => p.split('/').slice(0, -1).join('/'));
    if (!roots.length) throw noMain();
    const root = roots.includes(path) ? path : roots[0];
    if (root !== path && roots.length > 1)
      return { choose: roots.sort().map((r) => ({ name: r, link: `https://github.com/${owner}/${repo}/tree/${ref ?? 'HEAD'}/${r.split('/').map(encodeURIComponent).join('/')}` })) };
    if (all.filter(within(root)).length > MAX_FILES * 2) throw tooBig();
    const take = () => git('--literal-pathspecs', '-c', 'core.symlinks=false', '-c', 'core.hooksPath=/dev/null', 'checkout', '--quiet', 'HEAD', '--', root || '.');
    await take().catch(take); // Git for Windows 2.56 fetches the files and then does not see them until it is called again
    return packageOf(await filesBelow(join(dir, root)), link.trim());
  } finally {
    clear(dir);
  }
}
