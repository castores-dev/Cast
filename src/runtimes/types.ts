import type { Can, Kind } from '../kinds.ts';
import type { Access } from '../project.ts';
import type { RateLimitInfo } from '../quota.ts';
import type { OwnSkill } from './own-skills.ts';

export type Model = {
  id: string; // what the tool is started with
  is: string; // the model behind that, if the id is only another name for it
  label: string;
  effort: string | null; // when none is asked for; null: it has none, or does not say
  usual: boolean; // what the tool takes when no model is asked for
  old?: boolean; // still there, but not on the tool's own short list
};

export type RunRequest = {
  name: string; // who runs: an agent's name, or 'worker' / 'reviewer'
  kind?: Kind; // of a one-shot agent. 'search' is the only one that goes online: with no files, no commands. 'image' hands back pictures
  token?: string; // the agent's MCP token (workers have none: they get no coordinator tools)
  // Where the coordinator's tools are, for runtimes that do not read mcpConfigPath: an MCP server over HTTP that takes
  // `token` as a bearer token and offers nothing else. Set together with `token`.
  toolsUrl?: string;
  images?: string[]; // files of pictures that go with the prompt, for runtimes that take them; the prompt names their paths, too
  cwd: string;
  prompt: string;
  roleFile: string; // role instructions and team memory, appended to the system prompt
  sessionId: string | null; // resume this session, or start a new one
  mcpConfigPath: string;
  settingsPath: string;
  permissionMode: 'dontAsk' | 'acceptEdits';
  // 'full': nothing holds the run back, whatever permissionMode, settingsPath and deniedPaths say. 'project': it may do
  // anything inside the project, and its commands are kept there as far as the system and the tool can do that; `room` is
  // what goes with it. Without either, permissionMode, settingsPath and deniedPaths say what it may do.
  access?: Access;
  room?: { cache: string; read: string[] }; // where package managers put what they fetch, and what else of the project it may read
  model: string | null;
  effort: string | null;
  maxTurns: number;
  logPath: string;
  env?: Record<string, string>; // the project's agent_env, on top of the cleaned environment
  deniedPaths?: string[]; // globs inside cwd the run must not read, for runtimes that do not go by settingsPath
  addDirs?: string[]; // extra directories the run may read (e.g. idea attachments)
  skillsOff?: string[]; // skills of the tool itself that this project does without, by the names it gives them
  autocompactTokens?: number; // compact inside a run once the context passes this (runtimes that support it)
  outputSchemaPath?: string; // JSON schema the final message must follow (runtimes that support it)
  signal: AbortSignal;
  onRateLimit?: (info: RateLimitInfo) => void; // usage numbers, as the runtime reports them
};

export type RunOutcome = {
  sessionId: string | null;
  resultText: string | null; // the final message
  isError: boolean;
  error?: string;
  unstarted?: boolean; // it ended before it had begun: the tool itself does not run like this
  sessionLost?: boolean; // the session to resume no longer exists; start fresh next time
  hitTurnLimit?: boolean; // stopped at max turns with work left; continue right away
  limited?: boolean; // refused because the subscription limit is reached
  quotaResetAt?: Date; // when the runtime says the limit resets
  inputTokens?: number;
  outputTokens?: number;
  contextTokens?: number; // the largest context one model call of this run saw
  contextWindow?: number; // how much fits into one, when the runtime says so
  costUsd?: number;
  model?: string; // that it ran on, when the runtime says so
  signedOut?: boolean; // refused because nobody is signed in
  cannot?: boolean; // it has no tool for this kind of work
  pictures?: string[]; // the files of the pictures it made, the last one being the one it settled on
};

export type ProbeResult = { ok: boolean; error?: string; info?: RateLimitInfo; resetAt?: Date | null };

// How a subscription is connected on this machine. Never who it belongs to: that stays with the CLI.
export type Account = {
  installed: boolean;
  loggedIn: boolean;
  plan: string | null; // as the vendor names it, e.g. 'max'
  at?: string; // the address of the models, where they are not the vendor's own (claude-elsewhere.ts)
  info?: RateLimitInfo; // usage numbers, where the vendor gives them without calling a model
  can?: Can; // what it can do on its plan, as far as it says so
  standing?: boolean; // whether it can carry an agent of the team: it takes the coordinator's tools (toolsUrl)
  sees?: boolean; // whether it can look at pictures
  trouble?: string; // why it cannot be used although it is installed
  // What is different for a project that holds its agents in: what it cannot do there, or why it cannot be used there at
  // all, and the command that the user runs once to change that
  // `listed`: only where the user has listed the commands.
  held?: { can?: Can; trouble?: string; fix?: string; listed?: true };
};

// One question to a model without tools, with the answer in the shape of a JSON schema. `small`: the vendor's cheapest
// model will do; `plain`: the one for everyday work.
export type AskRequest = { size: 'small' | 'plain'; system: string; prompt: string; schema: object };
export type AskOutcome = { data: any; error?: string; costUsd: number };
export type Ask = (req: AskRequest) => Promise<AskOutcome>;

// The contract every adapter implements: the two of their own, and the one for all others (acp.ts). Quota handling
// is per vendor: each adapter reports its own usage and limits, the scheduler treats them alike.
//  - run(): one turn of an agent or one worker; pass usage reports to req.onRateLimit as they
//    arrive, and set outcome.limited (+ quotaResetAt when the vendor names one) when refused for quota.
//  - probe(): one minimal call on the catalog's probeModel for this vendor.
export interface Runtime {
  run(req: RunRequest): Promise<RunOutcome>;
  // The cheapest possible call, to find out whether the subscription accepts work again.
  probe(): Promise<ProbeResult>;
  // Whether the CLI is there and signed in. Calls no model.
  account?(): Promise<Account>;
  // The models it offers this account, its own choice marked. Calls none of them.
  models?(): Promise<Model[]>;
  // The skills it brings along, as an agent would find them. Calls no model.
  skills?(): Promise<OwnSkill[]>;
  // A plain question (AskRequest); every adapter can (ask.ts), only a test's may not.
  ask?: Ask;
}
