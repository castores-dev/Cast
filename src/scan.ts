import { basename } from 'node:path';
import { git } from './git.ts';

// What a project looks like from outside: its folders, how big they are, what they are written in, how
// often each changes and which change together. Names and numbers only, never what is in a file.

export type Part = { id: string; globs: string[]; files: number; kb: number; commits: number };
export type Scan = { files: number; commits: number; languages: string[]; parts: Part[]; together: { parts: [string, string]; commits: number }[]; kits: string[] };

const DAYS = 90;
const MAX_COMMITS = 3000;
const MAX_PARTS = 40; // more than anybody wants to read
const BIG = 0.15; // a folder with more of the project than this is looked into
const AT_THE_TOP = '*'; // the files that are in no folder

const LANGUAGES: Record<string, string> = {
  ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', vue: 'Vue', svelte: 'Svelte',
  py: 'Python', ipynb: 'Python', go: 'Go', rs: 'Rust', java: 'Java', kt: 'Kotlin', swift: 'Swift', m: 'Objective-C', c: 'C', h: 'C', cc: 'C++', cpp: 'C++', hpp: 'C++', cs: 'C#',
  rb: 'Ruby', php: 'PHP', dart: 'Dart', scala: 'Scala', ex: 'Elixir', exs: 'Elixir', lua: 'Lua', r: 'R', jl: 'Julia', sh: 'Shell', ps1: 'PowerShell', sql: 'SQL', html: 'HTML', css: 'CSS', scss: 'CSS',
};

// What agents may run without asking, by what a project is built with. The CEO sees and approves the
// list; a model has no say in it. `also` gives way when a more exact one was found.
export const KITS: { id: string; label: string; file: RegExp; commands: string[]; also?: true }[] = [
  { id: 'npm', label: 'npm', file: /^package-lock\.json$/, commands: ['npm ci:*', 'npm test:*', 'npm run:*'] },
  { id: 'pnpm', label: 'pnpm', file: /^pnpm-lock\.yaml$/, commands: ['pnpm install:*', 'pnpm test:*', 'pnpm run:*'] },
  { id: 'yarn', label: 'Yarn', file: /^yarn\.lock$/, commands: ['yarn install:*', 'yarn test:*', 'yarn run:*'] },
  { id: 'bun', label: 'Bun', file: /^bun\.lockb?$/, commands: ['bun install:*', 'bun test:*', 'bun run:*'] },
  { id: 'node', label: 'Node.js', file: /^package\.json$/, commands: ['npm install:*', 'npm test:*', 'npm run:*'], also: true },
  { id: 'uv', label: 'Python (uv)', file: /^uv\.lock$/, commands: ['uv sync:*', 'uv run pytest:*', 'uv run ruff:*'] },
  { id: 'python', label: 'Python', file: /^(requirements.*\.txt|pyproject\.toml|setup\.py)$/, commands: ['pytest:*', 'python -m pytest:*'] },
  { id: 'go', label: 'Go', file: /^go\.mod$/, commands: ['go build:*', 'go test:*', 'go vet:*'] },
  { id: 'rust', label: 'Rust', file: /^Cargo\.toml$/, commands: ['cargo build:*', 'cargo test:*', 'cargo clippy:*'] },
  { id: 'gradle', label: 'Gradle', file: /^gradlew$/, commands: ['./gradlew build:*', './gradlew test:*'] },
  { id: 'maven', label: 'Maven', file: /^pom\.xml$/, commands: ['mvn test:*', 'mvn verify:*'] },
  { id: 'swift', label: 'Swift', file: /^Package\.swift$/, commands: ['swift build:*', 'swift test:*'] },
  { id: 'dotnet', label: '.NET', file: /\.(sln|slnx|csproj)$/, commands: ['dotnet build:*', 'dotnet test:*'] },
  { id: 'ruby', label: 'Ruby', file: /^Gemfile\.lock$/, commands: ['bundle install:*', 'bundle exec rspec:*', 'bundle exec rake test:*'] },
  { id: 'php', label: 'PHP', file: /^composer\.lock$/, commands: ['composer install:*', 'vendor/bin/phpunit:*'] },
  { id: 'make', label: 'make', file: /^Makefile$/, commands: ['make test:*'] },
];
// `files`: paths; what counts is at the top or one folder down.
export function kitsFor(files: string[]): string[] {
  const names = files.filter((f) => f.split('/').length <= 2).map((f) => basename(f));
  const found = KITS.filter((k) => names.some((n) => k.file.test(n)));
  const exact = found.some((k) => ['npm', 'pnpm', 'yarn', 'bun'].includes(k.id));
  return found.filter((k) => !k.also || !exact).map((k) => k.id);
}
export const commandsOf = (kits: string[]): string[] => [...new Set(KITS.filter((k) => kits.includes(k.id)).flatMap((k) => k.commands))];

type File = { path: string; kb: number };
type Folder = { path: string; files: File[]; own: File[]; folders: Map<string, Folder> };

function treeOf(files: File[]): Folder {
  const root: Folder = { path: '', files: [], own: [], folders: new Map() };
  for (const f of files) {
    let at = root;
    at.files.push(f);
    const way = f.path.split('/').slice(0, -1);
    for (const [i, name] of way.entries()) {
      if (!at.folders.has(name)) at.folders.set(name, { path: way.slice(0, i + 1).join('/'), files: [], own: [], folders: new Map() });
      at = at.folders.get(name)!;
      at.files.push(f);
    }
    at.own.push(f);
  }
  return root;
}

// Characters that mean something in a glob stand for "any one character" there.
const literally = (path: string) => path.replace(/[*?[\]{}()!+@\\]/g, '?');

// The parts somebody can be put in charge of: the folders at the top, the big ones of them split further.
function partsOf(root: Folder, weight: (f: Folder) => number): { folder: Folder; own: boolean }[] {
  let parts = [...root.folders.values()].map((folder) => ({ folder, own: false }));
  const top = root.own.length ? [{ folder: root, own: true }] : [];
  for (;;) {
    const big = parts
      .filter((p) => !p.own && p.folder.folders.size && weight(p.folder) > BIG && parts.length + p.folder.folders.size <= MAX_PARTS)
      .sort((a, b) => weight(b.folder) - weight(a.folder))[0];
    if (!big) break;
    parts = parts.flatMap((p) => (p !== big ? [p] : [...(p.folder.own.length ? [{ folder: p.folder, own: true }] : []), ...[...p.folder.folders.values()].map((folder) => ({ folder, own: false }))]));
  }
  return [...top, ...parts];
}

export async function scan(repo: string, ref = 'origin/main'): Promise<Scan> {
  const [tree, log] = await Promise.all([
    git(repo, 'ls-tree', '-r', '-l', '-z', ref),
    git(repo, '-c', 'core.quotepath=off', 'log', '--no-merges', `--since=${DAYS} days ago`, '-n', String(MAX_COMMITS), '--no-renames', '--name-only', '--format=%x01', ref),
  ]);
  const files = tree.split('\0').flatMap((line): File[] => {
    const [meta, path] = [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1)];
    const [, type, , size] = meta.split(/\s+/);
    return type === 'blob' ? [{ path, kb: Number(size) / 1024 }] : [];
  });
  const there = new Set(files.map((f) => f.path));
  const commits = log.split('\x01').map((c) => c.split('\n').filter((f) => there.has(f))).filter((c) => c.length);
  const changes = new Map<string, number>();
  for (const f of commits.flat()) changes.set(f, (changes.get(f) ?? 0) + 1);
  const allChanges = commits.flat().length || 1;
  const weight = (f: Folder) => (f.files.length / files.length + f.files.reduce((n, x) => n + (changes.get(x.path) ?? 0), 0) / allChanges) / 2;

  const found = partsOf(treeOf(files), weight);
  const kept = [...found].sort((a, b) => Number(b.folder.path === '') - Number(a.folder.path === '') || weight(b.folder) - weight(a.folder)).slice(0, MAX_PARTS);
  const partOf = new Map<string, string>();
  const parts = found.filter((p) => kept.includes(p)).map(({ folder, own }): Part => {
    const id = folder.path === '' ? AT_THE_TOP : `${folder.path}/${own ? '*' : '**'}`;
    const mine = own ? folder.own : folder.files;
    for (const f of mine) partOf.set(f.path, id);
    return { id, globs: [folder.path === '' ? id : `${literally(folder.path)}/${own ? '*' : '**'}`], files: mine.length, kb: Math.round(mine.reduce((n, f) => n + f.kb, 0)), commits: 0 };
  });
  // the many small folders of a project with very many: whoever has the files at the top gets them too
  const rest = found.filter((p) => !kept.includes(p));
  const first = parts[0];
  if (rest.length && first) {
    first.globs.push(...rest.map((p) => `${literally(p.folder.path)}/${p.own ? '*' : '**'}`).slice(0, 50));
    for (const p of rest) for (const f of p.own ? p.folder.own : p.folder.files) partOf.set(f.path, first.id);
  }

  const pairs = new Map<string, number>();
  for (const c of commits) {
    const touched = [...new Set(c.map((f) => partOf.get(f)!))].sort();
    for (const id of touched) parts.find((p) => p.id === id)!.commits++;
    if (touched.length <= 8) touched.forEach((a, i) => touched.slice(i + 1).forEach((b) => pairs.set(`${a}\0${b}`, (pairs.get(`${a}\0${b}`) ?? 0) + 1)));
  }
  const size = new Map<string, number>();
  for (const f of files) {
    const language = LANGUAGES[/\.([^./]+)$/.exec(f.path)?.[1].toLowerCase() ?? ''];
    if (language) size.set(language, (size.get(language) ?? 0) + f.kb);
  }
  const most = <T>(m: Map<T, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
  return {
    files: files.length,
    commits: commits.length,
    languages: most(size, 4).map(([l]) => l),
    parts,
    together: most(pairs, 14).filter(([, n]) => n > 1).map(([k, commits]) => ({ parts: k.split('\0') as [string, string], commits })),
    kits: kitsFor(files.map((f) => f.path)),
  };
}
