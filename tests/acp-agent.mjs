#!/usr/bin/env node
// Stands in for a command line tool that speaks the Agent Client Protocol. What it does is its first argument.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const mode = process.argv[2];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } });
const say = (text, messageId) => update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
const waiting = new Map();
let n = 100;
const may = (kind) =>
  new Promise((resolve) => {
    waiting.set(++n, resolve);
    const options = [{ optionId: 'no', name: 'No', kind: 'reject_once' }, { optionId: 'yes', name: 'Yes', kind: 'allow_once' }];
    send({ id: n, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: `p${n}`, kind, title: kind }, options } });
  });
const attempt = (f) => {
  try {
    return String(f()).trim();
  } catch (e) {
    return `refused: ${e.code ?? e.status}`;
  }
};

let model = 'small';
const TURNS = {
  async work({ text }) {
    say('Let me ', 'm1');
    say('look.', 'm1');
    update({ sessionUpdate: 'plan', entries: [{ content: 'a', priority: 'high', status: 'completed' }, { content: 'b', priority: 'low', status: 'pending' }] });
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read a.txt', kind: 'read', status: 'completed', locations: [{ path: `${process.cwd()}/a.txt` }] });
    const seen = {
      model,
      prompt: text,
      a: attempt(() => readFileSync('a.txt')),
      env: attempt(() => readFileSync('.env')),
      home: attempt(() => writeFileSync(`${process.env.HOME}/state`, 'x') ?? 'written'),
      homeOfCommand: attempt(() => execFileSync('/bin/cat', [`${process.env.HOME}/state`], { stdio: 'pipe' })),
      key: process.env.OTHER_API_KEY ?? 'none',
      edit: (await may('edit')).outcome.optionId,
      fetch: (await may('fetch')).outcome.optionId,
      commit: attempt(() => (writeFileSync('b.txt', 'b\n'), execFileSync('git', ['add', 'b.txt'], { stdio: 'pipe' }), execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'b'], { stdio: 'pipe' }), 'done')),
    };
    say(JSON.stringify(seen), 'm2');
    update({ sessionUpdate: 'usage_update', used: 1234, size: 9999, cost: { amount: 0.5, currency: 'USD' } });
    return { stopReason: 'end_turn' };
  },
  async stray() {
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Fetch', kind: 'other', status: 'in_progress', rawInput: { url: 'https://example.com' } });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
    return new Promise(() => undefined); // until it is told to stop
  },
  async search() {
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Web search', kind: 'fetch', status: 'pending' });
    const { outcome } = await may('fetch');
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: outcome.optionId === 'yes' ? 'completed' : 'failed' });
    say(`{"status":"done","summary":"looked it up, ${(await may('execute')).outcome.optionId} to commands"}`);
    return { stopReason: 'end_turn' };
  },
  async guess() {
    say('{"status":"done","summary":"I remember it"}');
    return { stopReason: 'end_turn' };
  },
  async picture() {
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Draw', kind: 'other', status: 'completed', content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data: PNG } }] });
    writeFileSync(`${process.env.TMPDIR}/second.png`, Buffer.from(PNG, 'base64'));
    say('{"status":"done","summary":"a dot"}');
    return { stopReason: 'end_turn' };
  },
  async limit() {
    throw { code: -32603, message: 'Internal error', data: 'You have used up your premium requests for this month' };
  },
  async long() {
    return { stopReason: 'max_turn_requests' };
  },
  async crash() {
    console.error('out of cheese');
    process.exit(3);
  },
  hang: () => new Promise(() => undefined),
};
const cancelled = [];
const METHODS = {
  initialize: () => ({ protocolVersion: mode === 'new-protocol' ? 2 : 1, agentCapabilities: {}, authMethods: [{ id: 'x', name: 'X' }] }),
  'session/new'() {
    if (mode === 'signed-out') throw { code: -32000, message: 'Authentication required' };
    return { sessionId: 's1', configOptions: [{ id: 'm', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'small' }, { value: 'big' }] }] };
  },
  'session/set_config_option': ({ configId, value }) => (configId === 'm' && (model = value), {}),
  'session/prompt': ({ prompt }) => Promise.race([TURNS[mode](prompt[0]), new Promise((r) => cancelled.push(() => r({ stopReason: 'cancelled' })))]),
};
console.log('Welcome!');
createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.method === 'session/cancel') return void cancelled.forEach((f) => f());
  if (!m.method) return void waiting.get(m.id)?.(m.result);
  try {
    send({ id: m.id, result: await METHODS[m.method](m.params) });
  } catch (error) {
    send({ id: m.id, error });
  }
});
