import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Claude Code also works with the models of other vendors, without an account at Anthropic: they serve its API at an
// address of their own, and have their users put that, a key and the names of their models under "env" in the
// settings.json of Claude Code, or into the shell. Then not everything holds that holds for Claude.

export type Elsewhere = { host: string; vars: Record<string, string | undefined> };

// Where the models of this sign-in are; null: at Anthropic.
export function elsewhere(env: NodeJS.ProcessEnv): Elsewhere | null {
  let set: Record<string, string> = {};
  try {
    set = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'settings.json'), 'utf8')).env ?? {};
  } catch {
    // there is none, or nothing in it
  }
  const vars = { ...env, ...set };
  const url = vars.ANTHROPIC_BASE_URL;
  if (!url || !URL.canParse(url)) return null;
  const { hostname, host } = new URL(url);
  return /(^|\.)anthropic\.com$/.test(hostname) ? null : { host, vars };
}

// Some vendors refuse the name of a Claude model. Its family is enough where the user has said which of their models
// takes its place; otherwise it is the one that they use for everything.
export function modelThere(model: string, { vars }: Elsewhere): string {
  const family = /^(?:claude-)?(opus|sonnet|haiku|fable)\b/.exec(model)?.[1];
  if (!family) return model;
  return vars[`ANTHROPIC_DEFAULT_${family.toUpperCase()}_MODEL`] ? family : (vars.ANTHROPIC_MODEL ?? model);
}

// How they say that the plan is used up or the money gone. Claude Code takes the first for a passing state and asks ten
// times over some minutes; half of that is enough to sit out a real one.
export const LIMITED_THERE = /\b(429|402)\b|quota|insufficient balance|额度|余额|上限/i;
export const SIGNED_OUT_THERE = /\b401\b|failed to authenticate/i;
export const TRIES = { CLAUDE_CODE_MAX_RETRIES: '5' };
