import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { commitPaths, historyOf } from '../src/runtimes/history.ts';
import { gitIdentity, sh } from './helpers.ts';

test('a commit in a worktree needs its own branch and nothing that our own git obeys', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'coord-history-')));
  const [repo, tree] = [join(dir, 'repo'), join(dir, 'tree')];
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a'), 'a');
  sh(repo, 'add', '.');
  sh(repo, ...gitIdentity, 'commit', '-qm', 'init');
  sh(repo, 'worktree', 'add', '-q', '-b', 'coord/w-1', tree);
  sh(repo, 'pack-refs', '--all'); // leaves no directory for the branch
  const git = join(repo, '.git');

  const history = await historyOf(tree);
  assert.deepEqual(history, { common: git, dir: join(git, 'worktrees/tree'), branch: 'refs/heads/coord/w-1' });
  const { write, keep } = commitPaths(history!);
  const inGit = (p: string) => p.slice(git.length + 1).replaceAll('\\', '/');
  assert.deepEqual(write.map(inGit), ['objects', 'worktrees/tree', 'refs/heads/coord/w-1', 'refs/heads/coord/w-1.lock', 'logs/refs/heads/coord/w-1']);
  assert.deepEqual(keep.map(inGit), ['worktrees/tree/commondir', 'worktrees/tree/gitdir', 'worktrees/tree/config.worktree']);
  assert.ok(existsSync(join(git, 'refs/heads/coord')));

  // the clone itself, a commit that no branch holds, and a directory that is no worktree
  assert.deepEqual(commitPaths((await historyOf(repo))!), { write: [], keep: [] });
  sh(tree, 'checkout', '-q', '--detach');
  assert.deepEqual(commitPaths((await historyOf(tree))!), { write: [], keep: [] });
  assert.equal(await historyOf(dir), null);
});
