import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Must run before any src/ module is imported: config reads these at import time.
export function setupEnv(): string {
  const dir = mkdtempSync(join(tmpdir(), 'coord-test-'));
  process.env.WORKSPACES_DIR = join(dir, 'workspaces');
  process.env.PROJECTS_DIR = join(dir, 'projects');
  process.env.ACCOUNTS_DIR = join(dir, 'accounts');
  process.env.NEW_PROJECTS_DIR = join(dir, 'new');
  process.env.NORMAL_WAKE_DELAY_MINUTES = '0'; // tests do not wait for batching
  mkdirSync(process.env.PROJECTS_DIR, { recursive: true });
  return dir;
}

// What a file says; Git for Windows gives it other line ends when it checks it out.
export const textIn = (file: string): string => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

export const gitIdentity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

// A bare "GitHub" repo with one commit on main.
export function makeRemote(dir: string): string {
  const remote = join(dir, 'origin.git');
  const seed = join(dir, 'seed');
  execFileSync('git', ['init', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['init', '-b', 'main', seed]);
  writeFileSync(join(seed, 'README.md'), '# demo\n');
  mkdirSync(join(seed, 'src', 'risk'), { recursive: true });
  writeFileSync(join(seed, 'src', 'risk', 'engine.py'), 'LIMIT = 1\n');
  sh(seed, 'add', '.');
  sh(seed, ...gitIdentity, 'commit', '-m', 'init');
  sh(seed, 'remote', 'add', 'origin', remote);
  sh(seed, 'push', 'origin', 'main');
  return remote;
}

export function writeOrg(id: string, repo: string): void {
  writeFileSync(
    join(process.env.PROJECTS_DIR!, `${id}.yaml`),
    `id: ${id}
name: ${id}
repo: ${JSON.stringify(repo)}
goal: demo
limits: { max_concurrent_runs: 2, run_timeout_minutes: 1, max_turns_per_run: 5 }
protected_paths: ["src/risk/**"]
director: { title: 总监 }
leads:
  - name: web
    title: 看板主任
    owns: ["src/web/**"]
`,
  );
}

// Until a run is stopped. It may have been already, before its stand-in came to look: then no event follows.
export const stopped = (signal: AbortSignal): Promise<void> =>
  new Promise((r) => (signal.aborted ? r() : signal.addEventListener('abort', () => r(), { once: true })));

export async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, what: string, ms = 15000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

export const sampleCard = {
  title: '导出格式',
  context: '需要决定导出格式。',
  questions: [
    {
      id: 'Q1',
      question: 'CSV 还是 Excel？',
      options: [
        { id: 'A', label: '只做 CSV', pros: ['快'], cons: ['不支持多表'], cost: '0.5 天', reversible: true },
        { id: 'B', label: 'CSV + xlsx', pros: ['全'], cons: ['慢'], cost: '1.5 天', reversible: true },
      ],
      recommendation: 'A',
      confidence: 'high',
      default_option: 'A',
    },
  ],
};
