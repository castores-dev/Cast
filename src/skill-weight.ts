import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { emitChange } from './bus.ts';
import type { Db } from './db/pool.ts';
import { clear } from './files.ts';
import { ownSkills, type OwnOne } from './own-skills.ts';
import { currentOrg, paths } from './project.ts';
import { markLimited, recordRateLimit } from './quota.ts';
import { files, mayRun, type Means } from './skill-trials.ts';
import { listSubscriptions } from './subscriptions.ts';

// What a session saves when a skill of the tool itself is off. That is not what its description takes: some tools say
// more elsewhere once a skill is gone, and then switching it off makes every session larger. So the same tiny turn is
// run with it and without it, and what the tool counts is compared. Most save what they should: they are measured
// together, and only a group that saves too little is taken apart.

const ENOUGH = 0.7; // of what their descriptions are said to take

// Measures those that a project may do without. Returns whether there was something to do.
export async function weighStep(db: Db, means: Means): Promise<boolean> {
  for (const set of await ownSkills(db)) {
    const list = set.skills.filter((s) => s.idle.length && s.frees === null);
    const project = list[0]?.idle[0].project;
    if (!project) continue;
    const org = currentOrg(project);
    let by: string | undefined;
    for (const s of listSubscriptions()) if (!by && s.vendor === set.vendor && (await mayRun(db, org, s.id, true))) by = s.id;
    if (!by) continue;
    const dir = join(paths(project).base, 'trials', `weigh-${set.vendor}`);
    let n = 0;
    const size = async (off: OwnOne[]): Promise<number> => {
      const at = join(dir, String(n++));
      const cwd = join(at, 'empty');
      mkdirSync(cwd, { recursive: true });
      const permissions = means.permissions(org);
      const out = await means.run(by!, {
        name: 'weigh', kind: 'code', access: org.permissions.access, cwd, sessionId: null, model: null, effort: 'low', prompt: '只回答 ok', ...files(at, '只回答 ok。', permissions, {}), outputSchemaPath: undefined,
        skillsOff: off.map((s) => s.name), deniedPaths: org.denied_paths, permissionMode: 'dontAsk', maxTurns: 1, signal: AbortSignal.any([means.signal, AbortSignal.timeout(180_000)]),
        onRateLimit: (info) => void recordRateLimit(db, by!, info).catch(() => undefined),
      });
      if (out.limited) await markLimited(db, by!, out.quotaResetAt ?? null);
      const tokens = out.contextTokens ?? out.inputTokens;
      if (means.signal.aborted || out.isError) throw new Error(`could not measure ${set.vendor}: ${out.error}`);
      return tokens ?? 0; // it does not count: then nothing is seen to be saved, and nothing is suggested
    };
    const keep = (s: OwnOne, frees: number) => db.query('UPDATE own_skills SET frees = $3 WHERE vendor = $1 AND name = $2', [set.vendor, s.name, Math.round(frees)]);
    try {
      const all = await size([]);
      const look = async (some: OwnOne[]): Promise<void> => {
        const saved = all - (await size(some));
        const said = some.reduce((x, s) => x + (s.tokens ?? 0), 0);
        if (some.length === 1) return void (await keep(some[0], saved));
        // what they save together is shared out by what each is said to take
        if (saved > 0 && saved >= said * ENOUGH) return void (await Promise.all(some.map((s) => keep(s, Math.max(1, said ? (saved * (s.tokens ?? 0)) / said : saved / some.length)))));
        const half = Math.ceil(some.length / 2);
        await look(some.slice(0, half));
        await look(some.slice(half));
      };
      await look(list);
      emitChange({ projectId: '*', type: 'skill' });
    } finally {
      clear(dir);
    }
    return true;
  }
  return false;
}
