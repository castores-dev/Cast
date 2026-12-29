import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { config } from './config.ts';
import { ensureClone, git } from './git.ts';
import { say } from './language.ts';
import { orgTemplates } from './org-edit.ts';
import { loadOrg, paths, type Org } from './project.ts';

// What agents may run without asking, by the files at the root of the project.
const COMMANDS: [file: RegExp, commands: string[]][] = [
  [/^package-lock\.json$/, ['npm ci:*', 'npm test:*', 'npm run:*']],
  [/^pnpm-lock\.yaml$/, ['pnpm install:*', 'pnpm test:*', 'pnpm run:*']],
  [/^yarn\.lock$/, ['yarn install:*', 'yarn test:*', 'yarn run:*']],
  [/^uv\.lock$/, ['uv sync:*', 'uv run pytest:*', 'uv run ruff:*']],
  [/^(requirements.*\.txt|pyproject\.toml|setup\.py)$/, ['pytest:*', 'python -m pytest:*']],
  [/^go\.mod$/, ['go build:*', 'go test:*', 'go vet:*']],
  [/^Cargo\.toml$/, ['cargo build:*', 'cargo test:*', 'cargo clippy:*']],
  [/^Makefile$/, ['make test:*']],
];
export function commandsFor(files: string[]): string[] {
  const found = COMMANDS.filter(([file]) => files.some((f) => file.test(f))).flatMap(([, commands]) => commands);
  if (!found.length && files.includes('package.json')) return ['npm install:*', 'npm test:*', 'npm run:*'];
  return found;
}

export const languages = ['en', 'zh'] as const;
export type NewProject = { id: string; repo: string; team: string; language: (typeof languages)[number] };

// The project's file. Titles and duties are written in the language of the agents.
export function projectFile({ id, repo, team, language }: NewProject, commands: string[]): string {
  const template = orgTemplates().find((t) => t.id === team);
  if (!template) throw new Error(`${say('no such team', '没有这样的团队')}: ${team} (${orgTemplates().map((t) => t.id).join(', ')})`);
  const english = language === 'en';
  const leads = template.leads.map((l) => ({
    name: l.name,
    title: english ? l.en!.title : l.title,
    ...(l.reports_to === 'director' ? {} : { reports_to: l.reports_to }),
    intro: english ? l.en!.intro : l.intro,
    duties: english ? l.en!.duties : l.duties,
    ...(english ? {} : { en: l.en }),
    worker: { runtime: 'claude', model: 'sonnet' },
  }));
  const people = english ? { director: { title: 'Director' }, archivist: { title: 'Archivist', model: 'claude-opus-5-6' }, leads } : { director: { title: '总监' }, leads };
  const note = (en: string, zh: string) => `# ${english ? en : zh}`;
  return `${note('The team and its rules. Saved changes count from the next turn on; most of this can be changed on the dashboard too.', '团队和它的规则。改完保存，下一轮就生效；大部分也能在看板上改。')}
id: ${id}
name: ${id}
repo: ${JSON.stringify(repo)}
language: ${language} ${note('what the agents write in: en or zh', 'Agent 用什么语言写：en 或 zh')}

${note('What the project is for, in a few sentences.', '用几句话写清楚这个项目要做什么。')}
goal: ""

${note('What everybody has to keep to, on top of the CLAUDE.md or AGENTS.md of the repository.', '仓库里的 CLAUDE.md / AGENTS.md 之外，大家都要遵守的规则。')}
rules: ""

limits:
  max_concurrent_runs: 2 ${note('agents at work at the same time', '同时最多几个人在干活')}
  pause_at_utilization: 0.8 ${note('of the 5-hour window; the rest is left to you', '5 小时额度用到这里就停，剩下的留给你')}
  pause_at_weekly_utilization: 0.8 ${note('the same for the 7-day window', '7 天额度也一样')}

${note('Changes to these files are marked on the card that asks you to approve a release.', '改动了这些文件，会在请你批准上线的卡片上标出来。')}
protected_paths: [".github/**"]

${note('Commands the agents may run without asking, besides reading files and git. They run as you, on this computer.', 'Agent 不用问就能运行的命令（看文件和 git 之外）。它们用你的身份在这台电脑上运行。')}
${stringify({ allowed_bash: commands })}
${stringify(people, { lineWidth: 0 })}`;
}

// Clones the project, looks at what it is made of and writes its file.
export async function createProject(p: NewProject): Promise<{ org: Org; commands: string[] }> {
  if (!/^[A-Za-z0-9_-]+$/.test(p.id)) throw new Error(say('The name may have letters, digits, - and _ only.', '名字只能用英文字母、数字、- 和 _。'));
  const [file, { base, repo }] = [join(config.projectsDir, `${p.id}.yaml`), paths(p.id)];
  if (existsSync(file) || existsSync(base)) throw new Error(say(`There is a project called ${p.id} already.`, `已经有叫 ${p.id} 的项目了。`));
  if (existsSync(p.repo) && (await git(p.repo, 'rev-parse', '--is-bare-repository')) !== 'true')
    throw new Error(say('That is a folder on this computer. Git does not let anybody push into a folder somebody works in, so please give the address of its repository, for example on GitHub.', '这是电脑上的一个文件夹。git 不允许往正在用的文件夹里推送，请改用它的仓库地址，例如 GitHub 上的。'));
  projectFile(p, []); // a team that does not exist shows before anything is downloaded
  try {
    await ensureClone(p.repo, repo);
    const files = await git(repo, 'ls-tree', '--name-only', 'origin/main').catch(() => {
      throw new Error(say('The repository needs a branch called main with at least one commit.', '仓库里要有一个叫 main 的分支，至少有一次提交。'));
    });
    const commands = commandsFor(files.split('\n'));
    writeFileSync(file, projectFile(p, commands), 'utf8');
    return { org: loadOrg(p.id), commands };
  } catch (e) {
    for (const made of [file, base]) rmSync(made, { recursive: true, force: true });
    throw e;
  }
}
