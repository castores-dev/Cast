import { mkdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { ROOT } from './config.ts';
import { paths, type Org } from './project.ts';

const PLUGIN_DIR = join(ROOT, 'plugins', 'pytest');
const PLUGIN = 'nc_test_queue';

// The environment a project's agents and workers get: its agent_env, plus (test_queue) the pytest
// plugin that lets only one checkout at a time run a big test suite (plugins/pytest/nc_test_queue.py).
export function projectEnv(org: Org): Record<string, string> {
  const env = org.agent_env;
  if (!org.test_queue) return env;
  const dir = paths(org.id).testQueue;
  mkdirSync(dir, { recursive: true });
  const pythonPath = env.PYTHONPATH ?? process.env.PYTHONPATH;
  const plugins = env.PYTEST_PLUGINS ?? process.env.PYTEST_PLUGINS;
  return {
    ...env,
    PYTHONPATH: pythonPath ? `${PLUGIN_DIR}${delimiter}${pythonPath}` : PLUGIN_DIR,
    PYTEST_PLUGINS: plugins ? `${PLUGIN},${plugins}` : PLUGIN,
    NC_TEST_QUEUE_DIR: dir,
  };
}
