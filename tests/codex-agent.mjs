#!/usr/bin/env node
// Stands in for the Codex CLI: `exec` with its sessions kept in CODEX_HOME, `login status`, `sandbox` and the app server's limits.
// NO_SANDBOX names those that do not hold. What it was started with goes to the file named by SEEN; words in the prompt decide how the run goes.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const tokens = (input, output) => ({ input_tokens: input, output_tokens: output, total_tokens: input + output });

if (args[0] === 'app-server') {
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line);
    if (id) say({ id, result: method === 'account/rateLimits/read' ? { rateLimits: { planType: 'free', primary: { usedPercent: 10, windowDurationMins: 300 } } } : {} });
  });
} else if (args[0] === 'sandbox') {
  process.exit(process.env.NO_SANDBOX?.split(',').some((s) => args.includes(`windows.sandbox="${s}"`)) ? 1 : 0);
} else if (args.includes('--help')) {
  // what a version lists stands next to the program
  const help = `${process.argv[1]}.help`;
  process.stdout.write(existsSync(help) ? readFileSync(help, 'utf8') : 'Usage: codex exec\n');
} else if (args[0] === 'exec') {
  const prompt = readFileSync(0, 'utf8');
  writeFileSync(process.env.SEEN, JSON.stringify({ args, prompt, token: process.env.CASTORES_TOKEN ?? null, home: process.env.USERPROFILE ?? null, temp: process.env.TEMP ?? null }));
  const at = args.indexOf('resume');
  const id = at < 0 ? '01a2ca56-0000-7000-8000-000000000001' : args[at + 1];
  const dir = join(process.env.CODEX_HOME, 'sessions', '2026', '01', '02');
  const file = join(dir, `rollout-2026-01-02T03-04-05-${id}.jsonl`);
  if (at >= 0 && !existsSync(file)) {
    console.error(`Error: thread/resume: thread/resume failed: no rollout found for thread id ${id} (code -32600)`);
    process.exit(1);
  }
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const turn = String(before.length);
  say({ type: 'thread.started', thread_id: id });
  say({ type: 'turn.started' });
  if (prompt.includes('BREAK')) say({ type: 'error', message: 'Reconnecting... 1/5 (stream disconnected before completion)' });
  if (prompt.includes('LIMIT')) {
    say({ type: 'turn.failed', error: { message: 'You have hit your usage limit.' } });
    process.exit(1);
  }
  // two calls of the model in each run; the numbers of the event go on counting from run to run
  const calls = [[tokens(5000, 10), tokens(5000, 10)], [tokens(3000, 20), tokens(8000, 30)]];
  if (!args.includes('--ephemeral')) {
    mkdirSync(dir, { recursive: true });
    const record = ([usage, sum]) => JSON.stringify({ type: 'token_usage_record', payload: { turn_id: turn, usage, turn_token_usage: sum } }) + '\n';
    writeFileSync(file, before + calls.map(record).join(''));
  }
  say({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: prompt.includes('QUESTION') ? 'Here:\n```json\n{"n": 7}\n```' : 'done' } });
  say({ type: 'turn.completed', usage: before ? tokens(16000, 60) : tokens(8000, 30) });
}
