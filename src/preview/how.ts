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

const inDir = (dir: string) => (file: string) => (dir ? `${dir}/${file}` : file);
async function packIn(tree: Tree, dir: string): Promise<any> {
  try {
    return JSON.parse((await tree.read(inDir(dir)('package.json'))) ?? 'null');
  } catch {
    return null; // half written: an agent is at it
  }
}
const managerIn = (tree: Tree, dir: string): { name: string; install: string } => {
  const own = MANAGERS.find(([lock]) => tree.has(inDir(dir)(lock)));
  const [, name, install] = own ?? MANAGERS.find(([lock]) => tree.has(lock)) ?? ['', 'npm', 'npm install'];
  // the lock of a workspace is at the top, where "npm ci" would not look for it from in here
  return { name, install: !own && name === 'npm' ? 'npm install' : install };
};
// What a project written for Node has to fetch first, as long as it is not there.
export async function installFor(tree: Tree, dir: string): Promise<string | undefined> {
  const pack = await packIn(tree, dir);
  const needs = Object.keys({ ...pack?.dependencies, ...pack?.devDependencies }).length > 0;
  return needs && !tree.has(inDir(dir)('node_modules')) && !tree.has('node_modules') ? managerIn(tree, dir).install : undefined;
}

async function nodeCommand(tree: Tree, dir: string): Promise<Omit<How, 'dir'> | null> {
  const pack = await packIn(tree, dir);
  const script = SCRIPTS.find((s) => typeof pack?.scripts?.[s] === 'string');
  if (!script) return null;
  const install = await installFor(tree, dir);
  return { command: `${managerIn(tree, dir).name} run ${script}`, ...(install && { install }) };
}

export async function findHow(tree: Tree): Promise<How | null> {
  for (const dir of PLACES) {
    const at = inDir(dir);
    const node = tree.has(at('package.json')) && (await nodeCommand(tree, dir));
    if (node) return { ...node, dir };
    const python = tree.has(at('uv.lock')) || tree.has('uv.lock') ? 'uv run python' : process.platform === 'win32' ? 'python' : 'python3';
    if (tree.has(at('preview/__main__.py'))) return { command: `${python} -m preview`, dir };
    if (tree.has(at('manage.py'))) return { command: `${python} manage.py runserver ${PORT}`, dir };
    if (tree.has(at('index.html'))) return { command: null, dir };
  }
  return null;
}
