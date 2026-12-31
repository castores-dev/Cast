import { readAccounts, writeAccounts } from '../accounts-file.ts';

// One entry per vendor's command line tool: what the dashboard offers when picking an agent's runtime, model
// and effort (models are suggestions: any id the CLI accepts can be typed in), and the vendor's cheapest model,
// used to probe whether its subscription accepts work again ('' = the CLI's own default).
//
// Two of them have an adapter of their own. Every other tool is spoken to in the Agent Client Protocol
// (acp.ts), so all it takes is the command that starts it: the ones below are ready to choose, any other one
// the user adds by typing that command. Nothing outside this directory may ask for a vendor by name.
export type RuntimeSpec = {
  label: string;
  models: readonly string[];
  hard?: string; // the model for work marked as hard; without one the default does
  efforts: readonly string[];
  probeModel: string;
  login: string; // what the user types in a terminal to sign in
  homeVar: string; // moves the CLI's own files, its sign-in included, to another directory: how a second account works
  standing: boolean; // whether it can carry an agent of the team (the others do one-shot work and reviews)
  bySettings?: boolean; // goes by the permission rules of the run's settings file; the others are fenced in
  usual?: boolean; // on every machine's list from the start; the others are added
  acp?: readonly string[]; // the command that starts it as an ACP agent
  untried?: boolean; // connected by its documentation, not yet run with a real account
  own?: boolean; // added by the user
};

const ADAPTED: Record<string, RuntimeSpec> = {
  claude: {
    label: 'Claude Code',
    models: ['opus', 'claude-opus-5-6', 'sonnet', 'haiku'],
    hard: 'claude-opus-5-6',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    probeModel: 'haiku',
    login: 'claude auth login',
    homeVar: 'CLAUDE_CONFIG_DIR',
    standing: true,
    bySettings: true,
    usual: true,
  },
  // Workers and reviewers only for now. What the account may use depends on its
  // plan: these are what a Free one was offered on 2026-12-29, the first its default.
  codex: {
    label: 'Codex CLI',
    models: ['gpt-6-luna', 'gpt-5.6-luna'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    probeModel: 'gpt-6-luna',
    login: 'codex login',
    homeVar: 'CODEX_HOME',
    standing: false,
    usual: true,
  },
};

// The whole home directory is another one for these: every tool goes by HOME, whatever else it goes by.
const overAcp = (label: string, command: readonly string[], login: string): RuntimeSpec => ({
  label, models: [], efforts: [], probeModel: '', login, homeVar: 'HOME', standing: false, acp: command,
});
// Where the tools spoken to over ACP can be held in (seatbelt.ts); elsewhere they are not offered and never started.
export const FENCED = process.platform === 'darwin';

// Commands from the vendors' documentation, 2026-12-30.
const READY: Record<string, RuntimeSpec> = Object.fromEntries(
  Object.entries({
    copilot: overAcp('GitHub Copilot CLI', ['copilot', '--acp'], 'copilot login'),
    opencode: overAcp('OpenCode', ['opencode', 'acp'], 'opencode auth login'),
    kimi: overAcp('Kimi Code', ['kimi', 'acp'], 'kimi login'),
    grok: overAcp('Grok Build', ['grok', 'agent', 'stdio'], 'grok login'),
    kiro: overAcp('Kiro CLI', ['kiro-cli', 'acp'], 'kiro-cli login'),
    qoder: overAcp('Qoder CLI', ['qoder', '--acp'], 'qoder login'),
  }).map(([id, spec]) => [id, { ...spec, untried: true }]),
);

// Every tool there is, by its id: the ones above and the user's own.
export function runtimes(): Record<string, RuntimeSpec> {
  const own = Object.entries(readAccounts().clis ?? {}).map(([id, c]) => [id, { ...overAcp(c.label, c.command, c.command[0]), untried: true, own: true }]);
  return { ...ADAPTED, ...READY, ...Object.fromEntries(own) };
}
export const isRuntime = (id: string): boolean => Object.hasOwn(runtimes(), id);
export function specOf(id: string): RuntimeSpec {
  if (!isRuntime(id)) throw new Error(`unknown runtime ${id}`);
  return runtimes()[id];
}

export const MAX_LABEL = 24;

// The words of a command as a shell would split them, without ever running one.
export function wordsOf(command: string): string[] {
  const words = [...command.trim().matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)].map(([w]) => w.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
  if (!words.length) throw new Error('请填写启动命令');
  if (/[;&|<>`$\n]/.test(command)) throw new Error('启动命令只能是程序和参数，不能带 shell 符号');
  return words;
}

// Adds a tool by the command that starts it as an ACP agent, and returns its id.
export function addRuntime(command: unknown, label: unknown): string {
  const words = wordsOf(String(command ?? ''));
  const program = words[0].split('/').pop()!;
  const name = String(label ?? '').trim().replace(/\s+/g, ' ') || program;
  if ([...name].length > MAX_LABEL) throw new Error(`名字最多 ${MAX_LABEL} 个字`);
  const all = readAccounts();
  const same = Object.entries(runtimes()).find(([, r]) => r.acp?.join(' ') === words.join(' '));
  if (same) return same[0];
  const base = program.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^(?=\d|$)/, 'cli');
  let id = base;
  for (let n = 2; isRuntime(id) || Object.hasOwn(all, id) || ['order', 'clis', 'learned'].includes(id); n++) id = `${base}x${n}`;
  writeAccounts({ ...all, clis: { ...all.clis, [id]: { label: name, command: words } } });
  return id;
}

export function removeRuntime(id: string): void {
  const all = readAccounts();
  const { [id]: _, ...clis } = all.clis ?? {};
  writeAccounts({ ...all, clis });
}
