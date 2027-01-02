import { config } from '../config.ts';
import { runtimes, type RuntimeSpec } from './catalog.ts';
import { which } from './program.ts';

// The command line tools on this computer. Cast needs one of them to be there, and it does not matter which.

// What starts each tool; two can be told another place in .env.
const AT: Record<string, string> = { claude: config.claudeBin, codex: config.codexBin };

// `path`: where to look, if not where this process would.
export const installedTools = (path?: string): { id: string; spec: RuntimeSpec }[] =>
  Object.entries(runtimes()).map(([id, spec]) => ({ id, spec })).filter(({ id, spec }) => which(spec.acp?.[0] ?? AT[id] ?? id, path) !== null);
