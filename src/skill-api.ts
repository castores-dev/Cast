import type { Router, Request, RequestHandler } from 'express';
import type { Db } from './db/pool.ts';
import { Trouble } from './language.ts';
import { paths } from './project.ts';
import type { Scheduler } from './scheduler.ts';
import { askAboutOwn, chooseOwn, ownSkills, readOwn } from './own-skills.ts';
import { askAboutSkills, caredFor } from './skill-care.ts';
import { filesBelow, foundHere, fromGitHub, hashOf, packageOf, report, type Package } from './skill-check.ts';
import { dropTrial, startTrial, TASKS, tasksFor } from './skill-trials.ts';
import { addSkill, backTo, getSkill, keepSkill, lookAtSkill, moveSkill, removedSkills, removeSkill, restoreSkill, rewriteSkill, ROOM, switchSkill } from './skills.ts';
import { activeProjects } from './store.ts';

// The page “Skill” in the settings.

const MAX_CHECKED = 20;
// What has been looked at and may now be taken in: exactly this, not what the link leads to by then.
const checked = new Map<string, Package>();
const seen = (p: Package) => {
  const hash = hashOf(p.files);
  checked.delete(hash);
  checked.set(hash, p);
  for (const k of checked.keys()) if (checked.size > MAX_CHECKED) checked.delete(k);
  return { ...report(p), text: p.files[0].data.toString('utf8') };
};

const clones = async (db: Db): Promise<Record<string, string>> => Object.fromEntries((await activeProjects(db)).map((p) => [p.id, paths(p.id).repo]));
const scope = (project: unknown): string | null => (project === null || project === undefined || project === '' ? null : String(project));
const other = (out: unknown): number | undefined => (out === undefined || out === null ? undefined : Number(out));

type Step = (what: (req: Request) => Promise<object | void> | object | void) => RequestHandler;
export function skillRoutes(api: Router, step: Step, db: Db, scheduler: Scheduler | null | undefined): void {
  const id = (req: Request) => Number(req.params.id);
  // whatever has been done to a skill may have settled what a card asks
  const then = async <T>(done: Promise<T>): Promise<T> => {
    const r = await done;
    await askAboutSkills(db);
    await askAboutOwn(db);
    return r;
  };

  const stopTrials = async (about: Parameters<typeof dropTrial>[1]) => {
    for (const trial of await dropTrial(db, about)) await scheduler?.endTrial(trial);
  };

  api.get('/skills', step(async () => {
    const [all, removed, projects, own] = await Promise.all([caredFor(db), removedSkills(db), activeProjects(db), ownSkills(db)]);
    return {
      room: ROOM,
      projects: projects.map(({ id, name }) => ({ id, name })),
      skills: all.map((s) => ({ id: s.id, project: s.project_id, name: s.name, description: s.description, source: s.source, enabled: s.enabled, uses: s.uses, last: s.last, trial: s.trial, why: s.why })),
      own: own.map((o) => ({ ...o, skills: o.skills.map(({ path: _path, idle: _idle, ...s }) => s) })),
      removed: removed.filter((s) => s.project_id === null || projects.some((p) => p.id === s.project_id)).map((s) => ({ id: s.id, project: s.project_id, name: s.name, at: s.removed_at })),
    };
  }));
  // the skills that the command line tools bring along
  api.get('/skills/own', step((req) => readOwn(db, String(req.query.vendor), String(req.query.name))));
  api.post('/skills/own', step(async (req) => {
    const { project, vendor, names, off } = req.body ?? {};
    if (!(await activeProjects(db)).some((p) => p.id === project)) throw new Trouble('There is no such project', '没有这个项目');
    await then(chooseOwn(db, project, String(vendor), Array.isArray(names) ? names.map(String) : [], off === true));
  }));
  api.post('/skills/own/stop', step((req) => stopTrials({ vendor: String(req.body?.vendor), name: String(req.body?.name), project: String(req.body?.project) })));
  // the skills that are on this computer already
  api.get('/skills/found', step(async () => ({ list: (await foundHere(await clones(db))).map(({ dir: _dir, ...f }) => f) })));
  api.post('/skills/check', step(async (req) => {
    const { files, link, place } = req.body ?? {};
    if (link !== undefined) {
      const got = await fromGitHub(String(link));
      return 'choose' in got ? got : seen(got);
    }
    if (place !== undefined) {
      const it = (await foundHere(await clones(db))).find((f) => f.place === place);
      if (!it) throw new Trouble('This folder is no longer there', '这个文件夹已经不在了');
      return seen(packageOf(await filesBelow(it.dir), it.place));
    }
    if (!Array.isArray(files)) throw new Trouble('Nothing to read', '没有可以读取的内容');
    return seen(packageOf(files.map((f: any) => ({ path: String(f?.path ?? ''), data: Buffer.from(String(f?.data ?? ''), 'base64') }))));
  }));
  api.post('/skills', step((req) => {
    const p = checked.get(String(req.body?.hash));
    if (!p) throw new Trouble('Please choose it again', '请重新选择一次');
    return then(addSkill(db, p, scope(req.body.project), other(req.body.out)));
  }));

  api.get('/skills/:id', step((req) => lookAtSkill(db, id(req))));
  // how many finished tasks it could be compared with; looking for them in the repository takes a moment
  api.get('/skills/:id/tasks', step(async (req) => ({ found: (await tasksFor(db, { mine: await getSkill(db, id(req)) })).length, needed: TASKS })));
  api.post('/skills/:id/text', step((req) => rewriteSkill(db, id(req), String(req.body?.text ?? ''))));
  api.post('/skills/:id/version', step((req) => backTo(db, id(req), Number(req.body?.version))));
  api.post('/skills/:id/move', step((req) => then(moveSkill(db, id(req), scope(req.body?.project), other(req.body?.out)))));
  api.post('/skills/:id/switch', step((req) => then(switchSkill(db, id(req), req.body?.on === true))));
  api.post('/skills/:id/keep', step((req) => then(keepSkill(db, id(req)))));
  api.post('/skills/:id/remove', step((req) => then(removeSkill(db, id(req)))));
  api.post('/skills/:id/restore', step((req) => then(restoreSkill(db, id(req), other(req.body?.out)))));
  api.post('/skills/:id/trial', step(async (req) => {
    if (req.body?.stop) await stopTrials({ skill: id(req) });
    else await startTrial(db, id(req));
  }));
}
