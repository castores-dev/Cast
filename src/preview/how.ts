import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// How the page of a project is started, read from its files: the usual scripts of a web project, a page that needs no
// program at all, and a few things that everybody starts in the same way. What is found is only a proposal: it is
// shown, and runs once the CEO has pressed the button.

// `command`: null when the files are shown as they are. `dir`: the folder it is started in, '' for the top.
// `install`: what has to run before it the first time.
export type How = { command: string | null; install?: string; dir: string };
export const MAX_COMMAND = 500;
// The files of one version, on disk or in a commit.
export type Tree = { has: (path: string) => boolean; read: (path: string) => Promise<string | null> };

export const folderTree = (root: string): Tree => ({
  has: (path) => existsSync(join(root, path)),
  read: async (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null),
});

const PLACES = ['', 'web', 'frontend', 'client', 'app', 'site', 'ui', 'www', 'dashboard', 'apps/web', 'packages/web'];
const SCRIPTS = ['dev', 'start', 'serve', 'preview'];
const MANAGERS: [lock: string, name: string, install: string][] = [
  ['pnpm-lock.yaml', 'pnpm', 'pnpm install'],
  ['yarn.lock', 'yarn', 'yarn install'],
  ['bun.lock', 'bun', 'bun install'],
  ['bun.lockb', 'bun', 'bun install'],
  ['package-lock.json', 'npm', 'npm ci'],
];
const PORT = process.platform === 'win32' ? '%PORT%' : '$PORT';

async function nodeCommand(tree: Tree, at: (file: string) => string): Promise<Omit<How, 'dir'> | null> {
  let pack: any;
  try {
    pack = JSON.parse((await tree.read(at('package.json'))) ?? 'null');
  } catch {
    return null; // half written: an agent is at it
  }
  const script = SCRIPTS.find((s) => typeof pack?.scripts?.[s] === 'string');
  if (!script) return null;
  const own = MANAGERS.find(([lock]) => tree.has(at(lock)));
  const [, name, install] = own ?? MANAGERS.find(([lock]) => tree.has(lock)) ?? ['', 'npm', 'npm install'];
  const needs = Object.keys({ ...pack.dependencies, ...pack.devDependencies }).length > 0;
  const there = tree.has(at('node_modules')) || tree.has('node_modules');
  // the lock of a workspace is at the top, where "npm ci" would not look for it from in here
  return { command: `${name} run ${script}`, ...(needs && !there && { install: !own && name === 'npm' ? 'npm install' : install }) };
}

export async function findHow(tree: Tree): Promise<How | null> {
  for (const dir of PLACES) {
    const at = (file: string) => (dir ? `${dir}/${file}` : file);
    const node = tree.has(at('package.json')) && (await nodeCommand(tree, at));
    if (node) return { ...node, dir };
    const python = tree.has(at('uv.lock')) || tree.has('uv.lock') ? 'uv run python' : process.platform === 'win32' ? 'python' : 'python3';
    if (tree.has(at('preview/__main__.py'))) return { command: `${python} -m preview`, dir };
    if (tree.has(at('manage.py'))) return { command: `${python} manage.py runserver ${PORT}`, dir };
    if (tree.has(at('index.html'))) return { command: null, dir };
  }
  return null;
}
