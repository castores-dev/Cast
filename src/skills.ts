import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { emitChange } from './bus.ts';
import { config } from './config.ts';
import type { Db } from './db/pool.ts';
import { clear, move } from './files.ts';
import { Trouble } from './language.ts';
import { logFile, readLog } from './log-store.ts';
import { lastLook, noteOwnUses, offFor } from './own-skills.ts';
import { canRun, filesBelow, hashOf, headOf, isText, type Package, type SkillFile } from './skill-check.ts';
import { logEvent } from './store.ts';
import { stepsIn, type LogStep } from './task-log.ts';

// The user's own skills, for all projects or for one. Cast keeps them, with every version, and hands the same ones to
// the agents of every command line tool: a line each, saying what it is for and where it lies. An agent reads the whole
// of it only when its task calls for it. There is room for a few only: each one more is one more thing to weigh for an
// agent that may do well without it.

export const ROOM = { all: 5, project: 10 };
const VERSIONS_KEPT = 10;
const MAX_LINE = 400; // of a description, in the list that agents get

export type Skill = {
  id: number;
  project_id: string | null; // null: for all projects
  name: string;
  description: string;
  source: string;
  version_id: number;
  hash: string;
  enabled: boolean;
  added_at: Date;
  kept_at: Date | null;
  removed_at: Date | null;
};

const SELECT = `SELECT s.id, s.project_id, s.name, v.description, s.source, s.version_id, v.hash, s.enabled, s.added_at, s.kept_at, s.removed_at
  FROM skills s JOIN skill_versions v ON v.id = s.version_id`;
const numbers = (r: any): Skill => ({ ...r, id: Number(r.id), version_id: Number(r.version_id) });

// Those in use, the ones for all projects first; those that have been removed, the latest first.
export const liveSkills = async (db: Db): Promise<Skill[]> => (await db.query(`${SELECT} WHERE s.removed_at IS NULL ORDER BY s.project_id NULLS FIRST, s.name`)).rows.map(numbers);
export const removedSkills = async (db: Db): Promise<Skill[]> => (await db.query(`${SELECT} WHERE s.removed_at IS NOT NULL ORDER BY s.removed_at DESC`)).rows.map(numbers);
export async function getSkill(db: Db, id: number): Promise<Skill> {
  const { rows } = await db.query(`${SELECT} WHERE s.id = $1`, [Number.isSafeInteger(id) ? id : 0]);
  if (!rows[0]) throw new Trouble('There is no such skill', '没有这个 skill');
  return numbers(rows[0]);
}
export const filesOf = async (db: Db, version: number): Promise<SkillFile[]> =>
  (await db.query(`SELECT path, data FROM skill_files WHERE version_id = $1 ORDER BY path <> 'SKILL.md', path`, [version])).rows;

const roomOf = (project: string | null) => (project === null ? ROOM.all : ROOM.project);
const overlap = (a: string | null, b: string | null) => a === null || b === null || a === b;

// One change after the other: what there is room for depends on the one before.
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = last.then(work, work);
  last = mine.catch(() => undefined);
  return mine;
}
const told = async (db: Db, what: string, s: Skill, more: object = {}) => {
  await logEvent(db, s.project_id, null, `skill.${what}`, { id: s.id, name: s.name, ...more });
  emitChange({ projectId: '*', type: 'skill' });
};

// Clears the place for a skill of this name. Another one of the same name goes, since an agent could not tell them apart;
// where all places are taken, the one that the user wants to give up (`out`) does.
async function makePlace(db: Db, name: string, project: string | null, out: number | undefined, self?: number): Promise<number[]> {
  const others = (await liveSkills(db)).filter((s) => s.id !== self);
  const goes = others.filter((s) => s.name === name && overlap(s.project_id, project));
  const there = others.filter((s) => s.project_id === project && !goes.includes(s));
  if (there.length >= roomOf(project)) {
    const leaves = there.find((s) => s.id === out);
    if (!leaves) throw new Trouble('All places are taken. Choose which one goes', '位置已满，请选择换下哪一个');
    goes.push(leaves);
  }
  for (const s of goes) {
    await db.query('UPDATE skills SET removed_at = now() WHERE id = $1', [s.id]);
    await told(db, 'removed', s, { for: name });
  }
  return goes.map((s) => s.id);
}

async function addVersion(db: Db, id: number, p: { description: string; files: SkillFile[] }): Promise<void> {
  const { rows: [v] } = await db.query('INSERT INTO skill_versions (skill_id, hash, description) VALUES ($1, $2, $3) RETURNING id', [id, hashOf(p.files), p.description]);
  for (const f of p.files) await db.query('INSERT INTO skill_files (version_id, path, data) VALUES ($1, $2, $3)', [v.id, f.path, f.data]);
  await db.query('UPDATE skills SET version_id = $2 WHERE id = $1', [id, v.id]);
  await db.query('DELETE FROM skill_versions WHERE skill_id = $1 AND id NOT IN (SELECT id FROM skill_versions WHERE skill_id = $1 ORDER BY id DESC LIMIT $2)', [id, VERSIONS_KEPT]);
}

const known = async (db: Db, project: string | null): Promise<void> => {
  if (project !== null && !(await db.query('SELECT 1 FROM projects WHERE id = $1', [project])).rowCount) throw new Trouble('There is no such project', '没有这个项目');
};

// `out`: the skill that gives up its place. One of the same name in the same place becomes a new version of itself, and
// one that was there earlier takes up its history again. `gone`: which others went, so that this can be undone.
export const addSkill = (db: Db, p: Package, project: string | null, out?: number): Promise<{ id: number; before: number | null; gone: number[] }> =>
  inTurn(async () => {
    await known(db, project);
    const { rows: [was] } = await db.query(
      'SELECT id, version_id, removed_at FROM skills WHERE name = $1 AND project_id IS NOT DISTINCT FROM $2 ORDER BY removed_at DESC NULLS FIRST LIMIT 1',
      [p.name, project],
    );
    const gone = await makePlace(db, p.name, project, out, was ? Number(was.id) : undefined);
    const id = Number(was?.id ?? (await db.query('INSERT INTO skills (project_id, name) VALUES ($1, $2) RETURNING id', [project, p.name])).rows[0].id);
    await addVersion(db, id, p);
    await db.query(
      `UPDATE skills SET source = $2, added_at = CASE WHEN removed_at IS NULL THEN added_at ELSE now() END, enabled = enabled OR removed_at IS NOT NULL, removed_at = NULL, kept_at = NULL WHERE id = $1`,
      [id, p.source],
    );
    await told(db, 'added', await getSkill(db, id), { source: p.source });
    return { id, before: was && !was.removed_at ? Number(was.version_id) : null, gone };
  });

// Its SKILL.md as the user has rewritten it; the other files stay.
export const rewriteSkill = (db: Db, id: number, text: string): Promise<{ before: number }> =>
  inTurn(async () => {
    const s = await getSkill(db, id);
    const { name, description } = headOf(text);
    if (name !== s.name) throw new Trouble('The name cannot be changed here', '这里不能修改 name');
    const files = (await filesOf(db, s.version_id)).map((f) => (f.path === 'SKILL.md' ? { ...f, data: Buffer.from(text) } : f));
    if (hashOf(files) !== s.hash) {
      await addVersion(db, id, { description, files });
      await told(db, 'changed', s);
    }
    return { before: s.version_id };
  });

// Back to a version that it had before.
export const backTo = (db: Db, id: number, version: number): Promise<void> =>
  inTurn(async () => {
    const s = await getSkill(db, id);
    const { rowCount } = await db.query('UPDATE skills SET version_id = $2 WHERE id = $1 AND EXISTS (SELECT 1 FROM skill_versions WHERE id = $2 AND skill_id = $1)', [id, version]);
    if (!rowCount) throw new Trouble('This version is no longer there', '这个版本已经不在了');
    await told(db, 'changed', s, { version });
  });

export const moveSkill = (db: Db, id: number, project: string | null, out?: number): Promise<{ gone: number[] }> =>
  inTurn(async () => {
    await known(db, project);
    const s = await getSkill(db, id);
    if (s.project_id === project) return { gone: [] };
    const gone = await makePlace(db, s.name, project, out, id);
    await db.query('UPDATE skills SET project_id = $2 WHERE id = $1', [id, project]);
    await told(db, 'moved', s, { to: project });
    return { gone };
  });

export const switchSkill = (db: Db, id: number, enabled: boolean): Promise<void> =>
  inTurn(async () => {
    await db.query('UPDATE skills SET enabled = $2 WHERE id = $1', [id, enabled]);
    await told(db, enabled ? 'on' : 'off', await getSkill(db, id));
  });

// The user has been asked whether it may go, and keeps it.
export const keepSkill = (db: Db, id: number): Promise<void> =>
  inTurn(async () => {
    await db.query('UPDATE skills SET kept_at = now() WHERE id = $1', [id]);
    await told(db, 'kept', await getSkill(db, id));
  });

export const removeSkill = (db: Db, id: number): Promise<void> =>
  inTurn(async () => {
    const { rowCount } = await db.query('UPDATE skills SET removed_at = now() WHERE id = $1 AND removed_at IS NULL', [id]);
    if (rowCount) await told(db, 'removed', await getSkill(db, id));
  });

export const restoreSkill = (db: Db, id: number, out?: number): Promise<{ gone: number[] }> =>
  inTurn(async () => {
    const s = await getSkill(db, id);
    if (!s.removed_at) return { gone: [] };
    const gone = await makePlace(db, s.name, s.project_id, out, id);
    // the clock starts again: nobody could use it while it was away
    await db.query('UPDATE skills SET removed_at = NULL, added_at = now() WHERE id = $1', [id]);
    await told(db, 'restored', s);
    return { gone };
  });

// ---- where agents read them ----

const HOME = '.skills'; // no project can be called that
export const skillsHome = () => join(config.workspacesDir, HOME);
export const folderOf = (s: Pick<Skill, 'name' | 'version_id'>): string => join(skillsHome(), `${s.name}-${s.version_id}`);

async function dropFolder(dir: string): Promise<void> {
  const open = async (at: string): Promise<void> => {
    await chmod(at, 0o755);
    for (const e of await readdir(at, { withFileTypes: true })) {
      if (e.isDirectory()) await open(join(at, e.name));
      else if (process.platform === 'win32') await chmod(join(at, e.name), 0o644); // there it is the file that refuses, not its folder
    }
  };
  await open(dir).catch(() => undefined);
  clear(dir);
}

const laying = new Map<number, Promise<string>>();
// Its files where agents can read them, exactly as the user has taken them in: whatever has been changed there since is
// put right first.
export function layOut(db: Db, s: Pick<Skill, 'name' | 'version_id' | 'hash'>): Promise<string> {
  const dir = folderOf(s);
  const work = async () => {
    if (hashOf(await filesBelow(dir).catch(() => [])) === s.hash) return dir;
    const fresh = `${dir}.new`;
    await dropFolder(fresh);
    const files = await filesOf(db, s.version_id);
    const folders = new Set([fresh]);
    for (const f of files) {
      const to = join(fresh, f.path);
      await mkdir(dirname(to), { recursive: true });
      for (let d = dirname(to); d !== fresh; d = dirname(d)) folders.add(d);
      await writeFile(to, f.data, { mode: canRun(f) ? 0o555 : 0o444 });
    }
    await dropFolder(dir);
    await move(fresh, dir);
    for (const d of folders) await chmod(d.replace(fresh, dir), 0o555);
    return dir;
  };
  const mine = laying.get(s.version_id) ?? work().finally(() => laying.delete(s.version_id));
  laying.set(s.version_id, mine);
  return mine;
}

// The folders of versions that are not in use any more. Only while nobody is at work: a session may still read there.
export async function clearFolders(db: Db): Promise<void> {
  const used = new Set((await liveSkills(db)).map((s) => folderOf(s)));
  for (const name of await readdir(skillsHome()).catch(() => [] as string[])) if (!used.has(join(skillsHome(), name))) await dropFolder(join(skillsHome(), name));
}

// What the tool of this subscription has itself and leaves out in this project.
export const withoutFor = async (db: Db, projectId: string, subscription: string): Promise<string[]> =>
  offFor(db, projectId, subscription, (await liveSkills(db)).filter((s) => overlap(s.project_id, projectId)).map((s) => s.name));

export type Kit = {
  dirs: string[]; // to be readable in the run
  note: string; // what the agent is told; '' = there are none
  rev: string; // changes with the note
};
const RULES = '用户挑的做法，由 Cast 保存，只能读。动手前先看手上的任务和哪一个的用途对得上：对得上的，先完整读它的 SKILL.md，再照着做；都对不上，就不用管。任务里的要求和 CEO 的决定优先于 skill。';

export async function kitOf(db: Db, skills: Skill[]): Promise<Kit> {
  // work goes on without one that cannot be laid out
  const laid = await Promise.all(skills.map((s) => layOut(db, s).then((dir) => [{ ...s, dir }], (e) => (console.error(`[skills] ${s.name}:`, e?.message ?? e), []))));
  const there = laid.flat();
  if (!there.length) return { dirs: [], note: '', rev: '' };
  const clip = (s: string) => (s.length > MAX_LINE ? `${s.slice(0, MAX_LINE)}…` : s);
  const note = `## 可用的 skill\n\n${RULES}\n\n${there.map((s) => `- \`${s.name}\`：${clip(s.description)}\n  ${join(s.dir, 'SKILL.md')}`).join('\n')}`;
  return { dirs: there.map((s) => s.dir), note, rev: createHash('sha1').update(note).digest('hex').slice(0, 12) };
}
export const kitFor = async (db: Db, projectId: string): Promise<Kit> =>
  kitOf(db, (await liveSkills(db)).filter((s) => s.enabled && overlap(s.project_id, projectId)));

// What a session has to be told: all of it when it is new, else only when the list has changed.
export const newsOf = (kit: Kit, seen: string | null): string | null => {
  if ((seen ?? '') === kit.rev) return null;
  if (!kit.note) return '## 可用的 skill\n\n之前列出的 skill 都已停用，不要再用。';
  return seen ? kit.note.replace('\n\n', '\n\n（列表有变化，以这份为准。）') : kit.note;
};

// ---- what is used ----

// The versions whose files a turn has opened, whichever tool it did so with.
export const openedIn = (log: string): number[] => openedBy(stepsIn(log));
function openedBy(steps: LogStep[]): number[] {
  const at = new RegExp(`${HOME.replace('.', '\\.')}[\\\\/]+[a-z0-9][a-z0-9-]*?-(\\d+)(?=[\\\\/])`, 'g');
  return [...new Set(steps.flatMap((s) => s.touches.flatMap((t) => [...t.matchAll(at)].map((m) => Number(m[1])))))];
}

export type Ran = { kind: 'run' | 'worker'; id: number; projectId: string; agent: string | null; runtime: string; model: string | null };
// Called when a turn has ended.
export async function noteUses(db: Db, r: Ran): Promise<void> {
  const log = (await readLog(logFile(r.projectId, r.kind, r.id, r.agent)).catch(() => null)) ?? '';
  const steps = stepsIn(log);
  const off = await withoutFor(db, r.projectId, r.runtime);
  await noteOwnUses(db, r, log, steps, (await lastLook(db, r.runtime)).filter((n) => !off.includes(n)));
  const opened = openedBy(steps);
  if (!opened.length) return;
  const { rowCount } = await db.query(
    `INSERT INTO skill_uses (skill_id, project_id, ${r.kind}_id, runtime, model)
     SELECT DISTINCT skill_id, $2, $3::bigint, $4, $5 FROM skill_versions WHERE id = ANY($1) ON CONFLICT DO NOTHING`,
    [opened, r.projectId, r.id, r.runtime, r.model],
  );
  if (rowCount) emitChange({ projectId: '*', type: 'skill' });
}

const SHOWN = 200_000;
// A skill as the page shows it when it is opened.
export async function lookAtSkill(db: Db, id: number): Promise<{ id: number; version: number; files: { path: string; size: number; text: string | null }[] }> {
  const s = await getSkill(db, id);
  const files = await filesOf(db, s.version_id);
  return { id, version: s.version_id, files: files.map((f) => ({ path: f.path, size: f.data.length, text: isText(f.data) && f.data.length <= SHOWN ? f.data.toString('utf8') : null })) };
}
