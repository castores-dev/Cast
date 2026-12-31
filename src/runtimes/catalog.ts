// One entry per vendor runtime: what the dashboard offers when picking an agent's runtime,
// model and effort (models are suggestions: any id the CLI accepts can be typed in), and
// the vendor's cheapest model, used to probe whether its subscription accepts work again. `login` is what
// the user types in a terminal to sign in, `standing` whether it can carry an agent of the team (the others do
// one-shot work and reviews), `homeVar` the variable that moves the CLI's own files, its
// sign-in included, to another directory: that is how a second account works (subscriptions.ts).
type RuntimeSpec = {
  label: string;
  models: readonly string[];
  efforts: readonly string[];
  probeModel: string;
  login: string;
  homeVar: string;
  standing: boolean;
};

export const RUNTIMES = {
  claude: {
    label: 'Claude Code',
    models: ['opus', 'claude-opus-5-6', 'sonnet', 'haiku'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    probeModel: 'haiku',
    login: 'claude auth login',
    homeVar: 'CLAUDE_CONFIG_DIR',
    standing: true,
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
  },
} as const satisfies Record<string, RuntimeSpec>;

export type RuntimeId = keyof typeof RUNTIMES;
export const RUNTIME_IDS = Object.keys(RUNTIMES) as [RuntimeId, ...RuntimeId[]];
