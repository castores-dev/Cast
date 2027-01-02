import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { config, RESTART_EXIT_CODE, ROOT, VERSION } from './config.ts';
import { migrate } from './db/migrate.ts';
import { createPool, waitForDb } from './db/pool.ts';
import { importLegacyMemoryFiles } from './memory.ts';
import { initProject, loadOrg } from './project.ts';
import { git } from './git.ts';
import { runtimeFor } from './runtimes/index.ts';
import { clearDrafts } from './new-project.ts';
import { mcpUrl, Scheduler } from './scheduler.ts';
import { notifierFromEnv } from './notify.ts';
import { serveOnTailscale } from './remote.ts';
import { Previews } from './preview/index.ts';
import { createApp, createToolsDoor } from './server.ts';
import { activeProjects, recoverStaleRuns } from './store.ts';

const db = createPool(config.databaseUrl);
await waitForDb(db);
await migrate(db);
await recoverStaleRuns(db);
clearDrafts();
// Bring every project up to date with its org file (new agents such as the archivist, memory repo, worktrees);
// one that is archived, when it is restored.
for (const { id } of await activeProjects(db)) {
  await initProject(db, loadOrg(id)).catch((e) => console.error(`[startup] could not refresh project ${id}:`, e?.message ?? e));
}
const imported = await importLegacyMemoryFiles(db);
if (imported) console.log(`imported ${imported} working-memory file(s) as handoff notes`);

const notifier = notifierFromEnv();
if (!notifier) console.log('push notifications are off (set NOTIFY in .env)');
const scheduler = new Scheduler(db, runtimeFor, { mcpUrl: mcpUrl(), notifier });
const previews: Previews = new Previews(db, { closed: () => [(door.address() as AddressInfo).port] });
scheduler.beforeMove = (projectId) => previews.stop(projectId);
const door = createToolsDoor(db, scheduler, previews).listen(0, '127.0.0.1');
await once(door, 'listening');
scheduler.toolsUrl = `http://127.0.0.1:${(door.address() as AddressInfo).port}/mcp`;
const headCommit = () => git(ROOT, 'rev-parse', '--short', 'HEAD');
const commit = await headCommit().catch(() => 'unknown');

let stopping = false;
async function shutdown(code: number, force = true): Promise<void> {
  if (stopping) {
    // A forced restart while a graceful one is waiting: kill the remaining turns now.
    if (force) await scheduler.stop();
    return;
  }
  stopping = true;
  if (force) {
    console.log('stopping: killing running agents (they are queued again for the next start)…');
  } else {
    console.log('graceful restart: waiting for running agents to finish their turn…');
    await scheduler.drain();
  }
  await Promise.all([scheduler.stop(), previews.stopAll()]);
  stopRemote?.();
  server.close();
  door.close();
  await db.end();
  process.exit(code);
}

const system = {
  startedAt: new Date(),
  commit,
  diskCommit: headCommit,
  restart: (force: boolean) => void shutdown(RESTART_EXIT_CODE, force),
};
const app = createApp(db, scheduler, system, { previews });
const server = app.listen(config.port, config.host, () => {
  console.log(`Cast ${VERSION} (${commit}): http://${config.host}:${config.port}`);
  // Who is signed in and can do what decides who gets the work, so ask before anyone starts; it brings usage numbers, too.
  void Promise.race([scheduler.accounts().catch(() => undefined), new Promise((r) => setTimeout(r, 10_000))]).then(() => stopping || scheduler.start());
});

const stopRemote =
  config.remoteAccess === 'tailscale'
    ? serveOnTailscale(createApp(db, scheduler, system, { remote: true, previews }), config.port)
    : null;

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
if (process.platform === 'win32') {
  process.on('SIGHUP', () => void shutdown(0)); // its window was closed
  process.on('disconnect', () => void shutdown(0)); // the supervisor wants it to stop
}
