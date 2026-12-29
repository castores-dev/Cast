import { config, RESTART_EXIT_CODE, ROOT } from './config.ts';
import { migrate } from './db/migrate.ts';
import { createPool, waitForDb } from './db/pool.ts';
import { importLegacyMemoryFiles } from './memory.ts';
import { initProject, loadOrg } from './project.ts';
import { git } from './git.ts';
import { ClaudeCodeRuntime } from './runtimes/claude.ts';
import { CodexRuntime } from './runtimes/codex.ts';
import { clearDrafts } from './new-project.ts';
import { mcpUrl, Scheduler } from './scheduler.ts';
import { notifierFromEnv } from './notify.ts';
import { serveOnTailscale } from './remote.ts';
import { createApp } from './server.ts';
import { recoverStaleRuns } from './store.ts';
import { accountEnv, vendorOf } from './subscriptions.ts';

const db = createPool(config.databaseUrl);
await waitForDb(db);
await migrate(db);
await recoverStaleRuns(db);
clearDrafts();
// Bring every project up to date with its org file (new agents such as the archivist, memory repo, worktrees).
for (const { id } of (await db.query('SELECT id FROM projects')).rows) {
  await initProject(db, loadOrg(id)).catch((e) => console.error(`[startup] could not refresh project ${id}:`, e?.message ?? e));
}
const imported = await importLegacyMemoryFiles(db);
if (imported) console.log(`imported ${imported} working-memory file(s) as handoff notes`);

const runtimes = (id: string) =>
  vendorOf(id) === 'codex' ? new CodexRuntime(config.codexBin, accountEnv(id)) : new ClaudeCodeRuntime(config.claudeBin, accountEnv(id));
const notifier = notifierFromEnv();
if (!notifier) console.log('push notifications are off (set NOTIFY in .env)');
const scheduler = new Scheduler(db, runtimes, { mcpUrl: mcpUrl(), notifier });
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
  await scheduler.stop();
  stopRemote?.();
  server.close();
  await db.end();
  process.exit(code);
}

const system = {
  startedAt: new Date(),
  commit,
  diskCommit: headCommit,
  restart: (force: boolean) => void shutdown(RESTART_EXIT_CODE, force),
};
const app = createApp(db, scheduler, system);
const server = app.listen(config.port, config.host, () => {
  console.log(`Castores ${commit}: http://${config.host}:${config.port}`);
  scheduler.start();
  void scheduler.accounts(); // brings the usage numbers of vendors that give them without a run
});

const stopRemote =
  config.remoteAccess === 'tailscale'
    ? serveOnTailscale(createApp(db, scheduler, system, { remote: true }), config.port)
    : null;

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
