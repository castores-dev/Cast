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
  plain?: string; // the model for everyday work: what a newcomer's sub agents run on, and plain questions (ask.ts)
  efforts: readonly string[];
  probeModel: string;
  login: string; // what the user types in a terminal to sign in
  within?: string; // that only opens the tool: what is typed in it then, '' where it asks by itself
  site?: string; // where the vendor says how to install it
  homeVar: string; // moves the CLI's own files, its sign-in included, to another directory: how a second account works
  standing: boolean; // whether it can surely carry an agent of the team; the others say so themselves (Account.standing)
  bySettings?: boolean; // goes by the permission rules of the run's settings file; the others are fenced in
  usual?: boolean; // on every machine's list from the start; the others are added
  acp?: readonly string[]; // the command that starts it as an ACP agent
  env?: Record<string, string>; // and what it takes in its environment for that
  untried?: boolean; // connected by its documentation, not yet run with a real account
  own?: boolean; // added by the user
};

const ADAPTED: Record<string, RuntimeSpec> = {
  claude: {
    label: 'Claude Code',
    models: ['opus', 'claude-opus-5-6', 'sonnet', 'haiku'],
    hard: 'claude-opus-5-6',
    plain: 'sonnet',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    probeModel: 'haiku',
    login: 'claude auth login',
    site: 'https://code.claude.com/docs/en/setup',
    homeVar: 'CLAUDE_CONFIG_DIR',
    standing: true,
    bySettings: true,
    usual: true,
  },
  // What the account may use depends on its plan: these are what a Free one was offered on 2026-12-29, the
  // first its default.
  codex: {
    label: 'Codex CLI',
    models: ['gpt-6-luna', 'gpt-5.6-luna'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    probeModel: 'gpt-6-luna',
    login: 'codex login',
    site: 'https://developers.openai.com/codex/cli',
    homeVar: 'CODEX_HOME',
    standing: true,
    usual: true,
  },
};

// The whole home directory is another one for these: every tool goes by HOME, whatever else it goes by.
const overAcp = (label: string, command: readonly string[], login: string, site?: string, within?: string): RuntimeSpec => ({
  label, models: [], efforts: [], probeModel: '', login, within, site, homeVar: 'HOME', standing: false, acp: command,
});
// Where the tools spoken to over ACP can be held in (seatbelt.ts). Elsewhere only projects without limits use them.
export const FENCED = process.platform === 'darwin';

// The vendors' own tools that speak ACP, by name. Commands from the documentation of the vendors and the registry of the
// protocol (https://agentclientprotocol.com/registry), 2027-01-01. Cursor has become Grok Build. Adapters that others have
// written for a vendor (Amp, GLM) are left to the user, who can add any command.
const READY: Record<string, RuntimeSpec> = Object.fromEntries(
  Object.entries({
    antigravity: overAcp('Antigravity', ['agy', 'acp'], 'agy login', 'https://antigravity.google/docs/install?tab=cli'),
    auggie: overAcp('Auggie', ['auggie', '--acp'], 'auggie auth login', 'https://docs.augmentcode.com/cli/setup-auggie/install-auggie-cli'),
    bob: overAcp('IBM Bob', ['bob', 'acp'], 'bob', 'https://bob.ibm.com/docs/shell/getting-started/install-and-setup', ''),
    cline: overAcp('Cline', ['cline', '--acp'], 'cline auth', 'https://docs.cline.bot/cline-cli/installation'),
    codebuddy: overAcp('CodeBuddy Code', ['codebuddy', '--acp'], 'codebuddy', 'https://www.codebuddy.cn/docs/cli/quickstart', ''),
    devin: overAcp('Devin CLI', ['devin', 'acp'], 'devin auth login', 'https://docs.devin.ai/cli'),
    droid: overAcp('Factory Droid', ['droid', 'exec', '--output-format', 'acp'], 'droid', 'https://docs.factory.com/cli/getting-started/quickstart', ''),
    gemini: overAcp('Gemini CLI', ['gemini', '--acp'], 'gemini', 'https://geminicli.com/docs/get-started/installation/', ''),
    copilot: overAcp('GitHub Copilot CLI', ['copilot', '--acp'], 'copilot login', 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli'),
    duo: overAcp('GitLab Duo CLI', ['duo', 'acp'], 'duo', 'https://docs.gitlab.com/user/gitlab_duo_cli/set_up/', ''),
    goose: overAcp('goose', ['goose', 'acp'], 'goose configure', 'https://goose-docs.ai/docs/getting-started/installation'),
    grok: overAcp('Grok Build', ['grok', 'agent', 'stdio'], 'grok login', 'https://docs.grok.com/build'),
    junie: overAcp('Junie CLI', ['junie', '--acp', 'true'], 'junie', 'https://junie.jetbrains.com/docs/junie-cli.html', ''),
    kilo: overAcp('Kilo Code CLI', ['kilo', 'acp'], 'kilo', 'https://kilo.ai/docs/cli', '/connect'),
    kimi: overAcp('Kimi Code', ['kimi', 'acp'], 'kimi login', 'https://www.kimi.com/code/docs/'),
    kiro: overAcp('Kiro CLI', ['kiro-cli', 'acp'], 'kiro-cli login', 'https://kiro.dev/docs/getting-started/installation/'),
    minimax: overAcp('MiniMax Code', ['mcode', 'acp'], 'mcode login', 'https://www.npmjs.com/package/@minimax-ai/code'),
    vibe: overAcp('Mistral Vibe', ['vibe-acp'], 'vibe', 'https://docs.mistral.ai/mistral-vibe/introduction/install', ''),
    muse: { ...overAcp('Muse Code', ['muse', 'acp'], 'muse', 'https://dev.meta.ai/docs/muse-code', '/login'), env: { MUSE_EXPERIMENTAL_ACP: 'on' } },
    opencode: overAcp('OpenCode', ['opencode', 'acp'], 'opencode auth login', 'https://opencode.ai/docs/'),
    qoder: overAcp('Qoder CLI', ['qoder', '--acp'], 'qoder login', 'https://docs.qoder.com/cli/installation'),
    qwen: overAcp('Qwen Code', ['qwen', '--acp'], 'qwen', 'https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/', '/auth'),
    trae: overAcp('TRAE CLI', ['traecli', 'acp', 'serve'], 'traecli', 'https://docs.trae.cn/cli_get-started-with-trae-cli', '/login'),
  }).map(([id, spec]) => [id, { ...spec, untried: true }]),
);

// Every tool there is, by its id: the ones above and the user's own.
export function runtimes(): Record<string, RuntimeSpec> {
  const own = Object.entries(readAccounts().clis ?? {}).map(([id, c]) => [id, { ...overAcp(c.label, c.command, c.command[0], undefined, ''), untried: true, own: true }]);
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
