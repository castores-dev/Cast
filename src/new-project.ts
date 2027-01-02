import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { emitChange } from './bus.ts';
import { config } from './config.ts';
import type { Db } from './db/pool.ts';
import { clear, move } from './files.ts';
import { CLONE_FLAGS, ensureName, git } from './git.ts';
import { Trouble, wordsFor, type Language } from './language.ts';
import { firstFor } from './main-agent.ts';
import { entryOf, firstTeam, orgTemplates, workersFor } from './org-edit.ts';
import { ACCESS, initProject, listOrgIds, loadOrg, parseOrg, paths, wordsIn, type LeadConfig, type Org, type Access } from './project.ts';
import { specOf } from './runtimes/catalog.ts';
import { onWindows } from './runtimes/start.ts';
import { commandsOf, KITS, scan, type Scan } from './scan.ts';
import { getDirector, listProjects, requestWake } from './store.ts';
import { vendorOf } from './subscriptions.ts';
import { MAX_ANSWER, type Pace } from './suggest.ts';

// A new project, from the dashboard or with `npm run new-project`: find it (locate), take a copy and look at
// it (lookAt), and once the CEO has agreed to a team, write its file and set everything up (create).

export const languages = ['en', 'zh'] as const;

// ---- where a project is -----------------------------------------------------------------

// `repo`: what the team clones and releases to. `folder`: it is a folder on this computer itself.
export type Place = { repo: string; name: string; folder?: string; isNew?: boolean; unseen?: { files: number; commits: number } };

export const shortPath = (path: string) => (path === homedir() || path.startsWith(homedir() + sep) ? `~${path.slice(homedir().length)}` : path);
const fromHome = (path: string) => resolve(path.trim().replace(/^~(?=$|[/\\])/, homedir()));
const isEmpty = (folder: string) => !readdirSync(folder).some((f) => f !== '.DS_Store');
const nothingYet = () => new Trouble('There is nothing in this project yet: it needs at least one commit on a branch called main.', '这个项目还是空的：main 分支上至少要有一次提交');
const nameIn = (address: string) => basename(address.replace(/[/\\]+$/, '')).replace(/\.git$/, '').replace(/^.*:/, '');

// The address of a repository, tidied up. Only what Git reaches over https or ssh: other kinds can run commands.
export function addressOf(text: string): string {
  let address = text.trim().replace(/^git clone\s+/, '');
  if (/^(www\.)?(github|gitlab)\.com\//.test(address)) address = `https://${address}`;
  if (/^[\w.-]+@[\w.-]+:[\w~./-][^\s]*$/.test(address)) return address; // git@github.com:you/shop.git
  if (!/^(https?|ssh):\/\/[^\s]+$/.test(address) || !URL.canParse(address))
    throw new Trouble('That is not the address of a repository. It looks like https://github.com/you/your-project.', '这不像仓库的网址。它长这样：https://github.com/你/你的项目');
  const url = new URL(address);
  if (url.password || (url.protocol !== 'ssh:' && url.username))
    throw new Trouble('There is a password or a token in this address, and it would end up in a file. Take it out, and sign git in on this computer instead, for example with: gh auth login', '地址里带着密码或 token，会被写进文件里。请去掉它，改为在这台电脑上给 git 登录一次，例如运行 gh auth login');
  if (!/[^/]/.test(url.pathname)) throw new Trouble('The address stops at the website. It also needs the name of the project.', '地址只到网站为止，后面还要有项目的名字');
  // copied from the browser while looking at a page inside the project
  if (url.protocol !== 'ssh:' && ['github.com', 'www.github.com'].includes(url.hostname)) address = `https://github.com/${url.pathname.split('/').filter(Boolean).slice(0, 2).join('/')}`;
  return address.replace(/[?#].*$/, '').replace(/\/+$/, '');
}
// The same repository can be written in several ways.
const sameAs = (repo: string) => (existsSync(repo) ? realpathSync.native(repo) : repo.replace(/^\w+:\/\//, '').replace(/^[^@/]*@/, '').replace(/:(\d+\/)?/, '/').replace(/^www\./, '').replace(/\.git$/, '').toLowerCase());

async function folderAt(text: string): Promise<Place> {
  const path = fromHome(text);
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new Trouble(`There is no folder ${shortPath(path)}.`, `没有 ${shortPath(path)} 这个文件夹`);
  if (isEmpty(path)) return { repo: path, name: basename(path), folder: path, isNew: true }; // a project that starts here
  const ask = (...args: string[]) => git(path, ...args).catch(() => '');
  if ((await ask('rev-parse', '--is-bare-repository')) === 'true') return { repo: path, name: nameIn(path) };
  const top = await ask('rev-parse', '--show-toplevel').then((t) => t && resolve(t)); // Git writes C:/…
  const and = onWindows ? '; ' : ' && '; // PowerShell 5 does not know the other
  if (!top)
    throw new Trouble(
      `Git does not look after ${shortPath(path)} yet, and the team needs it to. In a terminal, in this folder, run: ${['git init -b main', 'git add -A', 'git commit -m "first version"'].join(and)}. Before that, make sure that no passwords are in it.`,
      `${shortPath(path)} 还没有用 git 管理，团队要靠它才能干活。在终端进到这个文件夹，运行：${['git init -b main', 'git add -A', 'git commit -m "第一版"'].join(and)}。运行之前先确认里面没有密码`,
    );
  const count = async (...args: string[]) => (await ask(...args)).split('\n').filter(Boolean).length;
  const files = await count('status', '--porcelain');
  const origin = await ask('remote', 'get-url', 'origin');
  if (origin) {
    try {
      const repo = addressOf(origin);
      return { repo, name: nameIn(repo), unseen: { files, commits: Number((await ask('rev-list', '--count', 'origin/main..main')) || 0) } };
    } catch (e) {
      if (/^\w+:\/\/[^/]*@/.test(origin)) throw e; // a password in it
      // another folder, for example: then the team works with this one directly
    }
  }
  return { repo: top, name: basename(top), folder: top, unseen: { files, commits: 0 } };
}

const folderName = (name: string) => name.trim().replace(/[/\\:*?"<>|\x00-\x1f]+/g, '-').replace(/^[.\s-]+|[.\s-]+$/g, '').slice(0, 60);
function stillFree(folder: string): void {
  if (existsSync(folder) && !isEmpty(folder)) throw new Trouble(`There is something in ${shortPath(folder)} already. Choose another name, or bring that folder in instead.`, `${shortPath(folder)} 里已经有东西了。换个名字，或者改选“这台电脑上的文件夹”`);
}
function newPlace(name: string): Place {
  const folder = join(config.newProjectsDir, folderName(name));
  if (!folderName(name)) throw new Trouble('Give the project a name first.', '先给项目起个名字');
  stillFree(folder);
  return { repo: folder, name: name.trim().slice(0, 60), folder, isNew: true };
}

export type Kind = 'repo' | 'folder' | 'new';
export async function locate(kind: Kind, where: string): Promise<Place> {
  if (!where.trim()) throw new Trouble('Say where the project is first.', '先告诉我项目在哪');
  const place = kind === 'new' ? newPlace(where) : kind === 'folder' ? await folderAt(where) : { repo: addressOf(where), name: nameIn(addressOf(where)) };
  for (const id of listOrgIds()) {
    const org = loadOrg(id);
    if (sameAs(org.repo) === sameAs(place.repo)) throw new Trouble(`${org.name} already works on this project.`, `这个项目已经有团队了：${org.name}`);
  }
  return place;
}

// Above C:\ and D:\ there is nothing on Windows; here it is the list of them, as in its own windows.
const DRIVES = '/';
const drives = () => [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((d) => `${d}:\\`).filter((d) => existsSync(d));

// The folders at `at`, for choosing one on the dashboard. macOS asks the user before anybody looks into these:
const ASKS_FIRST = ['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures'].map((f) => join(homedir(), f));
export function foldersIn(at = ''): { at: string; shown: string; up: string | null; git: boolean; folders: { name: string; path: string; git: boolean }[] } {
  if (onWindows && at.trim() === DRIVES) return { at: DRIVES, shown: '', up: null, git: false, folders: drives().map((d) => ({ name: d, path: d, git: false })) };
  const path = fromHome(at.trim() || '~');
  let entries;
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch {
    throw new Trouble(`${shortPath(path)} cannot be opened.`, `打不开 ${shortPath(path)}`);
  }
  const isGit = (p: string) => !ASKS_FIRST.includes(p) && existsSync(join(p, '.git'));
  const folders = entries
    .filter((e) => e.isDirectory() && !/^[.$]/.test(e.name) && !['node_modules', 'Library'].includes(e.name))
    .map((e) => ({ name: e.name, path: join(path, e.name), git: isGit(join(path, e.name)) }))
    .sort((a, b) => Number(b.git) - Number(a.git) || a.name.localeCompare(b.name));
  return { at: path, shown: shortPath(path), up: dirname(path) !== path ? dirname(path) : onWindows ? DRIVES : null, git: isGit(path), folders: folders.slice(0, 300) };
}

// A new folder inside `at`, to start a project in.
export function addFolder(at: string, name: string): { path: string; shown: string } {
  if (!folderName(name)) throw new Trouble('Give the folder a name first.', '请先输入文件夹名称');
  if (onWindows && at.trim() === DRIVES) throw new Trouble('Choose a drive first.', '请先选择一个磁盘');
  const path = join(fromHome(at.trim() || '~'), folderName(name));
  if (existsSync(path)) throw new Trouble(`${shortPath(path)} is there already.`, `${shortPath(path)} 已经存在`);
  try {
    mkdirSync(path);
  } catch {
    throw new Trouble(`${shortPath(path)} could not be created.`, `无法创建 ${shortPath(path)}`);
  }
  return { path, shown: shortPath(path) };
}

// Where a project is, for the page: the name of its folder and the address in short. `branch`, where the repository is on
// a server: the one that releases go to; `url`: its page on GitHub.
export type Somewhere = { name: string; shown: string; branch: string | null; url: string | null };
export function placeOf({ repo, branch }: { repo: string; branch: string }): Somewhere {
  if (isAbsolute(repo) || /^[.~]/.test(repo) || repo.startsWith('file:')) return { name: nameIn(repo), shown: shortPath(repo), branch: null, url: null };
  const [, host, path] = /^(?:\w+:\/\/)?(?:[^@/]*@)?([^/:]*)(?::\d+(?=\/))?[/:]*(.*?)(?:\.git)?\/*$/.exec(repo) ?? [, '', repo];
  const onGitHub = /^(www\.)?github\.com$/i.test(host);
  return { name: nameIn(repo), shown: onGitHub ? path : `${host}/${path}`, branch, url: onGitHub ? `https://github.com/${path}/tree/${branch.split('/').map(encodeURIComponent).join('/')}` : null };
}

// ---- a copy to look at -------------------------------------------------------------------

const CLONE_MINUTES = 15;
const exec = promisify(execFile);

// Nobody sits at a terminal to type a password: where Git would ask for one, it fails instead.
async function clone(repo: string, to: string): Promise<void> {
  const ownSsh = process.env.GIT_SSH_COMMAND ?? (await git(homedir(), 'config', 'core.sshCommand').catch(() => ''));
  const quiet = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never', ...(ownSsh ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }) };
  mkdirSync(dirname(to), { recursive: true });
  try {
    await exec('git', ['clone', '-q', ...CLONE_FLAGS, '--', repo, to], { env: { ...process.env, LC_ALL: 'C', ...quiet }, timeout: CLONE_MINUTES * 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  } catch (e: any) {
    const said = String(e?.stderr ?? e?.message ?? e).trim();
    if (e?.killed) throw new Trouble(`The download took more than ${CLONE_MINUTES} minutes, so it was stopped.`, `下载超过 ${CLONE_MINUTES} 分钟还没完，已经停下`);
    if (/authentication failed|could not read (username|password)|permission denied|repository .*not found|access denied|403|terminal prompts disabled/i.test(said))
      throw new Trouble('This repository does not open. Either the address is wrong, or git on this computer may not read it. For a private one, sign in once in a terminal, for example with: gh auth login', '打不开这个仓库：可能是地址写错了，也可能是这台电脑上的 git 没有权限。私有仓库要先在终端登录一次，例如运行 gh auth login');
    if (/host key verification failed/i.test(said)) throw new Trouble('This computer has not been in touch with that server before. Run git clone with this address once in a terminal and confirm the server.', '这台电脑还没有连过那个服务器。先在终端用这个地址运行一次 git clone，确认服务器');
    if (/could not resolve host|unable to access|timed out|connection refused/i.test(said)) throw new Trouble('The server does not answer. Check the address and the network.', '连不上服务器，请检查地址和网络');
    const last = said.split('\n').at(-1)!.slice(0, 300);
    throw new Trouble(`The project could not be copied: ${last}`, `没能把项目拷过来：${last}`);
  }
}

async function needsMain(repo: string, folder?: string): Promise<void> {
  if (await git(repo, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main').catch(() => '')) return;
  const main = (await git(repo, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD').catch(() => '')).replace(/^origin\//, '');
  if (!main || !(await git(repo, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${main}`).catch(() => '')))
    throw nothingYet();
  const how = folder ? [`In this folder, run: git branch -m ${main} main`, `在这个文件夹里运行：git branch -m ${main} main`] : ['On GitHub it can be renamed under Settings → General → Default branch', '在 GitHub 上可以改名：Settings → General → Default branch'];
  throw new Trouble(`The main branch is called ${main}, and the team can only work with main so far. ${how[0]}.`, `主分支叫 ${main}，团队目前只认 main。${how[1]}`);
}

// ---- the project's file -------------------------------------------------------------------

type Rules = Pick<Org, 'disabled_runtimes' | 'review_only_runtimes'> & { limits: Pick<Org['limits'], 'pause_at_utilization' | 'pause_at_weekly_utilization' | 'by_runtime'> };
const FIRST_RULES: Rules = { limits: { pause_at_utilization: 1, pause_at_weekly_utilization: 1, by_runtime: {} }, disabled_runtimes: [], review_only_runtimes: [] };
// How much of which subscription may be used: as in the project the CEO is coming from.
function rulesLike(project: string | undefined): Rules {
  if (!project || !listOrgIds().includes(project)) return FIRST_RULES;
  const { limits, disabled_runtimes, review_only_runtimes } = loadOrg(project);
  return { limits, disabled_runtimes, review_only_runtimes };
}

// Inside the project an agent may do anything; what is outside stays closed until the user opens it, here or later.
const AT_FIRST: Org['permissions'] = { access: 'project', release: 'ask' };

type Content = {
  id: string; name: string; repo: string; language: Language; goal: string; careful: string; atOnce: number; protect: string[]; commands: string[]; rules: Rules; permissions: Org['permissions'];
  people: { director: object; archivist?: object; leads: object[] };
};
const yaml = (o: object) => stringify(o, { lineWidth: 0 }).trimEnd();

function fileOf(c: Content): string {
  const note = (en: string, zh: string) => `# ${wordsFor(c.language)(en, zh)}`;
  const { by_runtime, ...limits } = c.rules.limits;
  const { disabled_runtimes, review_only_runtimes } = c.rules;
  const own = Object.fromEntries(Object.entries({ disabled_runtimes, review_only_runtimes }).filter(([, l]) => l.length));
  const rules = c.careful ? `${wordsFor(c.language)('These must never go wrong. Think before changing them, and prove every change with a test:', '这些地方绝对不能出错。改之前先想清楚，改完要有测试证明：')}\n${c.careful}` : '';
  return `${note('The team and its rules. Saved changes count from the next turn on; most of this can be changed on the dashboard too.', '团队和它的规则。改完保存，下一轮就生效；大部分也能在看板上改。')}
id: ${c.id}
${yaml({ name: c.name })}
repo: ${JSON.stringify(c.repo)}
language: ${c.language} ${note('what the agents write in: en or zh', 'Agent 用什么语言写：en 或 zh')}

${note('What the project is for, in a few sentences.', '用几句话写清楚这个项目要做什么。')}
${yaml({ goal: c.goal })}

${note('What everybody has to keep to, on top of the CLAUDE.md or AGENTS.md of the repository.', '仓库里的 CLAUDE.md / AGENTS.md 之外，大家都要遵守的规则。')}
${yaml({ rules })}

limits:
  max_concurrent_runs: ${c.atOnce} ${note('agents at work at the same time', '同时最多几个人在干活')}
  pause_at_utilization: ${limits.pause_at_utilization} ${note('of the 5-hour window; with less than 1 the rest is left to you', '5 小时额度用到这里就停；小于 1 时，剩下的留给你')}
  pause_at_weekly_utilization: ${limits.pause_at_weekly_utilization} ${note('the same for the 7-day window', '7 天额度也一样')}
${Object.keys(by_runtime).length ? `${yaml({ by_runtime }).replace(/^/gm, '  ')}\n` : ''}${Object.keys(own).length ? `${yaml(own)}\n` : ''}
${note('What the agents may do. access: project = anything inside this project, listed = the same, but only the commands', 'Agent 能做什么。access：project = 项目里的事都能做；listed = 项目里的事，但只能运行下面列出的命令；')}
${note('below, full = all that you can do on this computer. release: ask = every release waits for your yes, auto = it', 'full = 你在这台电脑上能做的都能做。release：ask = 每次上线等你批准；')}
${note('goes out after the review.', 'auto = 审查通过后自动上线。')}
${yaml({ permissions: c.permissions })}

${note('Changes to these files are marked on the card that asks you to approve a release.', '改动了这些文件，会在请你批准上线的卡片上标出来。')}
protected_paths: ${JSON.stringify([...new Set(['.github/**', ...c.protect])])}

${note('With access: listed, the commands the agents may run besides reading files and git. They run as you.', 'access 为 listed 时，看文件和 git 之外能运行的命令。它们用你的身份运行。')}
${yaml({ allowed_bash: c.commands })}

${yaml(c.people)}
`;
}

// Who is always there. The main agent has no subscription of its own to begin with: it takes whichever is on top
// (main-agent.ts). The archivist, who condenses what everybody goes by, gets the strong model where the vendor has one.
const heads = (language: Language, runtime: string) => {
  const model = specOf(vendorOf(runtime)).hard;
  const [director, archivist] = language === 'en' ? ['Director', 'Archivist'] : ['总监', '档案员'];
  return { director: { title: director }, archivist: { title: archivist, runtime, ...(model && { model }) } };
};

// A ready-made team, with titles and duties in the language of the agents.
export type NewProject = { id: string; repo: string; team: string; language: Language };
export function projectFile({ id, repo, team, language }: NewProject, commands: string[]): string {
  const template = orgTemplates().find((t) => t.id === team);
  if (!template) {
    const all = orgTemplates().map((t) => t.id).join(', ');
    throw new Trouble(`There is no team called ${team}. There are: ${all}`, `没有叫 ${team} 的团队。可以选：${all}`);
  }
  const english = language === 'en';
  const runtime = firstFor({ ...FIRST_RULES, permissions: AT_FIRST, director: {} });
  const leads = template.leads.map(({ en, ...l }) => entryOf({ ...l, ...(english ? en : { en }), runtime, model: undefined, effort: undefined, worker: workersFor(runtime) } as unknown as LeadConfig));
  return fileOf({ id, name: id, repo, language, goal: '', careful: '', atOnce: 2, protect: [], commands, rules: FIRST_RULES, permissions: AT_FIRST, people: { ...heads(language, runtime), leads } });
}

// ---- setting it up ------------------------------------------------------------------------

const fileFor = (id: string) => join(config.projectsDir, `${id}.yaml`);
const isTaken = (id: string) => existsSync(fileFor(id)) || existsSync(paths(id).base);

// Everything that belongs to the project `id`, or nothing: a half finished one would stop the others too.
async function settle(id: string, text: string, copy: string, db: Db | null): Promise<Org> {
  try {
    const org = parseOrg(text);
    mkdirSync(paths(id).base, { recursive: true });
    await move(copy, paths(id).repo);
    writeFileSync(fileFor(id), text, 'utf8');
    if (db) await initProject(db, org);
    return org;
  } catch (e) {
    await db?.query('DELETE FROM projects WHERE id = $1', [id]);
    for (const made of [fileFor(id), paths(id).base]) clear(made);
    throw e;
  }
}

const staging = () => join(config.workspacesDir, '.new');
const clearCopy = (copy: string) => clear(dirname(copy));

// With one command and a ready-made team (`npm run new-project`).
export async function createProject(p: NewProject, db: Db | null = null): Promise<{ org: Org; commands: string[] }> {
  if (!/^[A-Za-z0-9_-]+$/.test(p.id)) throw new Trouble('The name may have letters, digits, - and _ only.', '名字只能用英文字母、数字、- 和 _');
  if (isTaken(p.id)) throw new Trouble(`There is a project called ${p.id} already.`, `已经有叫 ${p.id} 的项目了`);
  projectFile(p, []); // a team that does not exist shows before anything is downloaded
  const place = await locate(existsSync(p.repo) || isAbsolute(p.repo) || /^[.~]/.test(p.repo) ? 'folder' : 'repo', p.repo);
  if (place.isNew) throw nothingYet();
  const copy = join(staging(), randomUUID(), 'repo');
  try {
    await clone(place.repo, copy);
    await needsMain(copy, place.folder);
    const commands = commandsOf((await scan(copy)).kits);
    return { org: await settle(p.id, projectFile({ ...p, repo: place.repo }, commands), copy, db), commands };
  } finally {
    clearCopy(copy);
  }
}

// Wakes the director for a first report. `isNew`: there is nothing but a README.
export async function kickoff(db: Db, project: string, note = '', isNew = false): Promise<void> {
  const director = await getDirector(db, project);
  const words = wordsIn(project);
  const task = isNew
    ? words(
        'This project starts from nothing: there is only a README. In this turn create no task and hand out no work, only publish the first report with publish_briefing: the goal as you understand it, how far you suggest the first version goes, the technology you would use (its good and bad sides in plain words), and what the CEO has to confirm (as decision cards).',
        '这是一个从零开始的项目，仓库里只有一份 README。这一轮不要立项、不要派活，只用 publish_briefing 发出第一份汇报：你理解的目标、第一版建议做到哪里、打算用什么技术（用大白话说清楚利弊）、需要 CEO 确认的问题（做成决策卡）。',
      )
    : words(
        'First look at this project: read its README, CLAUDE.md or AGENTS.md and the specifications and plans, if there are any, and find out where it stands. In this turn create no task and hand out no work, only publish the first report with publish_briefing: where the project stands as you understand it, what you suggest next (in order of priority), and what the CEO has to confirm (as decision cards).',
        '首次接入：读项目的 README、CLAUDE.md 或 AGENTS.md，以及规格和计划文档（有的话），弄清当前阶段。这一轮不要立项、不要派活，只用 publish_briefing 发出第一份汇报：你理解的当前阶段、建议的下一步（排好优先级）、需要 CEO 确认的问题（做成决策卡）。',
      );
  await requestWake(db, director.id, `${task}${note ? `${words(' The CEO adds: ', 'CEO 补充：')}${note}` : ''}`);
}

// ---- the dashboard's steps in between ------------------------------------------------------

// A project that is being looked at; kept in memory, its copy in workspaces/.new.
export type Draft = { id: string; at: number; place: Place; copy: string; scan: Scan | null; ready: Promise<void>; done: boolean; trouble?: Error; asked?: Promise<void> };
const drafts = new Map<string, Draft>();
const KEEP = 4; // people start over and leave pages open

export function clearDrafts(): void {
  drafts.clear();
  clear(staging());
}
export function dropDraft(id: string): void {
  const d = drafts.get(id);
  drafts.delete(id);
  if (d) void d.ready.then(() => clearCopy(d.copy));
}
export function draftOf(id: string): Draft {
  const d = drafts.get(id);
  if (!d) throw new Trouble('This has been too long ago. Please start again from the first step.', '隔得太久了，请从第一步重新开始');
  return d;
}

export async function lookAt(kind: Kind, where: string): Promise<Draft> {
  const place = await locate(kind, where);
  const id = randomUUID();
  const copy = join(staging(), id, 'repo');
  const look = async () => {
    if (place.isNew) return;
    await clone(place.repo, copy);
    await needsMain(copy, place.folder);
    d.scan = await scan(copy);
  };
  const d: Draft = { id, at: Date.now(), place, copy, scan: null, ready: Promise.resolve(), done: false };
  d.ready = look()
    .catch((e) => {
      d.trouble = e;
    })
    .finally(() => {
      d.done = true;
    });
  drafts.set(id, d);
  for (const old of [...drafts.values()].sort((a, b) => b.at - a.at).slice(KEEP)) dropDraft(old.id);
  return d;
}

export const draftForPage = (d: Draft) => ({
  id: d.id,
  done: d.done,
  name: d.place.name,
  isNew: Boolean(d.place.isNew),
  to: d.place.folder ? shortPath(d.place.folder) : d.place.repo,
  folder: Boolean(d.place.folder),
  unseen: d.place.unseen,
  seen: d.scan && { files: d.scan.files, commits: d.scan.commits, languages: d.scan.languages },
  // for a project that has nothing yet the usual two, to be changed on the page like the others
  kits: d.scan?.kits ?? ['node', 'python'],
});

export type Agreed = {
  name: string; language: Language; goal: string; careful: string; pace: Pace; protect: string[]; kits: string[]; access: Access;
  team: { director: object; archivist: object; leads: object[] };
};

const AT_ONCE: Record<Pace, number> = { save: 1, normal: 2, fast: 3 };
const text = (v: unknown, max = MAX_ANSWER) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);

// What the CEO has agreed to, as the project's file.
function agreedFile(id: string, repo: string, like: string | undefined, a: Partial<Agreed>): string {
  const language = languages.find((l) => l === a.language) ?? 'en';
  const known = KITS.map((k) => k.id);
  const base: Content = {
    id, repo, language,
    name: text(a.name, 60) || id,
    goal: text(a.goal), careful: text(a.careful), atOnce: AT_ONCE[a.pace as Pace] ?? AT_ONCE.normal,
    protect: (Array.isArray(a.protect) ? a.protect : []).map((p) => text(p, 300)).filter(Boolean).slice(0, 60),
    commands: commandsOf((Array.isArray(a.kits) ? a.kits : []).filter((k) => known.includes(k))),
    rules: rulesLike(like),
    permissions: { ...AT_FIRST, ...(a.access && ACCESS.includes(a.access) && { access: a.access }) },
    people: { ...heads(language, headsFor(language, like).runtime), leads: [{ name: 'builder', title: 'x' }] },
  };
  const team = firstTeam(parseOrg(fileOf(base)), a.team ?? {});
  const head = ({ title, runtime, model, effort }: Pick<Org['director'], 'title' | 'runtime' | 'model' | 'effort'>) => ({ title, ...(runtime && { runtime }), ...(model && { model }), ...(effort && { effort }) });
  return fileOf({ ...base, people: { director: head(team.director), archivist: head(team.archivist), leads: team.leads.map(entryOf) } });
}

// What the page starts the team from, and the subscription for everybody in it.
export function headsFor(language: Language, like?: string) {
  const runtime = firstFor({ ...rulesLike(like), permissions: AT_FIRST, director: like && listOrgIds().includes(like) ? loadOrg(like).director : {} });
  const { director, archivist } = heads(language, runtime);
  return { runtime, director: { ...director, runtime: null, model: null, effort: null }, archivist: { model: null, ...archivist, effort: null } };
}
const firstPeople = (like: string | undefined) => {
  const { runtime, ...people } = headsFor('zh', like);
  return { ...people, leads: [{ name: 'builder', title: 'x', runtime }] };
};
// A project as it would be, for the question whether its subscription may be used now.
export const orgLike = (like: string | undefined): Org => parseOrg(agreedFile('new', 'new', like, { language: 'zh', team: firstPeople(like) }));

async function freeId(db: Db, name: string): Promise<string> {
  const slug = name.normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const there = (await listProjects(db)).map((p) => p.id.toLowerCase());
  const free = (id: string) => !isTaken(id) && !there.includes(id.toLowerCase());
  if (slug && free(slug)) return slug;
  for (let n = slug ? 2 : 1; ; n++) if (free(`${slug || 'project'}-${n}`)) return `${slug || 'project'}-${n}`;
}

const FIRST_FILES = ['.git', 'README.md', '.gitignore'];
// A folder for a project that starts from nothing: an ordinary Git folder of the user's, outside of ours.
async function startFolder(folder: string, a: Partial<Agreed>): Promise<void> {
  const say = wordsFor(a.language === 'zh' ? 'zh' : 'en');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'README.md'), `# ${text(a.name, 60) || basename(folder)}\n${text(a.goal) ? `\n${text(a.goal)}\n` : ''}`);
  writeFileSync(join(folder, '.gitignore'), '.env\n.env.*\n.DS_Store\nnode_modules/\n.venv/\n__pycache__/\n');
  await git(folder, 'init', '-q', '-b', 'main');
  await ensureName(folder);
  await git(folder, 'add', 'README.md', '.gitignore');
  await git(folder, '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', say('Start the project', '项目开始'));
}

export async function create(db: Db, draftId: string, a: Partial<Agreed>, like?: string): Promise<Org> {
  const d = draftOf(draftId);
  await d.ready;
  if (d.trouble) throw d.trouble;
  const { folder, isNew, repo } = d.place;
  const id = await freeId(db, text(a.name, 60) || d.place.name);
  const file = agreedFile(id, repo, like, a); // what is wrong with the team shows before anything is made
  drafts.delete(d.id); // from here on once only
  let started = false; // the folder is ours
  let began = false; // what is in it is
  try {
    if (isNew && folder) {
      stillFree(folder);
      started = !existsSync(folder);
      began = true;
      await startFolder(folder, a);
      await clone(folder, d.copy);
    }
    const org = await settle(id, file, d.copy, db);
    const note = [text(a.goal), text(a.careful) && `绝对不能出错的地方：${text(a.careful)}`].filter(Boolean).join('\n');
    await kickoff(db, id, note, isNew);
    emitChange({ projectId: '*', type: 'project' });
    return org;
  } catch (e) {
    if (started) clear(folder!);
    else if (began) for (const made of FIRST_FILES) clear(join(folder!, made));
    throw e;
  } finally {
    clearCopy(d.copy);
  }
}
