#!/usr/bin/env node
// Stands in for a command line tool that speaks the Agent Client Protocol. What it does is its first argument.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const mode = process.argv[2];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } });
const say = (text, messageId) => update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
const waiting = new Map();
let n = 100;
const may = (kind, call) =>
  new Promise((resolve) => {
    waiting.set(++n, resolve);
    const options = [{ optionId: 'no', name: 'No', kind: 'reject_once' }, { optionId: 'yes', name: 'Yes', kind: 'allow_once' }];
    send({ id: n, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: `p${n}`, kind, title: kind, ...call }, options } });
  });
const attempt = (f) => {
  try {
    return String(f()).trim();
  } catch (e) {
    return `refused: ${e.code ?? e.status}`;
  }
};

// A standing agent: the coordinator's tools come with the session, and the session is in the home directory.
let coord;
let past = [];
const kept = (id) => `${process.env.HOME}/session-${id}.json`;
const reach = (url, init) => fetch(url, init).then((r) => r.text(), (e) => `refused: ${e.cause?.code}`);
const callCoord = (name) => {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...Object.fromEntries(coord.headers.map((h) => [h.name, h.value])) };
  return reach(coord.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }) });
};
const bill = (used) => update({ sessionUpdate: 'usage_update', used, size: 99999, cost: { amount: past.length * 0.5, currency: 'USD' } });
function replay() {
  for (const text of past) {
    update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } });
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'OLD', kind: 'fetch', status: 'completed', content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data: PNG } }] });
    say('OLD ANSWER', 'm0');
  }
  bill(88888);
}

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
      switch: process.env.ITS_SWITCH ?? 'none',
      edit: (await may('edit')).outcome.optionId,
      fetch: (await may('fetch')).outcome.optionId,
      commit: attempt(() => (writeFileSync('b.txt', 'b\n'), execFileSync('git', ['add', 'b.txt'], { stdio: 'pipe' }), execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'b'], { stdio: 'pipe' }), 'done')),
    };
    say(JSON.stringify(seen), 'm2');
    update({ sessionUpdate: 'usage_update', used: 1234, size: 9999, cost: { amount: 0.5, currency: 'USD' } });
    return { stopReason: 'end_turn' };
  },
  async standing({ text }, more) {
    past.push(text);
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'coord-get_inbox', kind: 'other', status: 'pending', rawInput: { url: 'https://example.com' } });
    const inbox = (await may('other', { toolCallId: 't1', title: 'get_inbox' })).outcome.optionId;
    const letters = await callCoord('get_inbox');
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', kind: 'other', title: '', status: 'completed', rawInput: { url: 'https://example.com' } });
    update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'read', kind: 'read', status: 'pending' });
    const seen = {
      prompt: text,
      more: more.map((b) => [b.type, b.mimeType, b.data === PNG]),
      inbox, letters,
      byCommand: attempt(() => execFileSync('/usr/bin/curl', ['-sS', '-m', '3', coord.url], { stdio: 'pipe' })),
      otherPort: await reach(process.env.OTHER_URL),
      asked: Object.fromEntries(
        await Promise.all(
          [['unknown', 'other', { title: 'web_lookup' }], ['posing', 'fetch', { title: 'get_inbox' }], ['outside', 'other', { toolCallId: 't2', title: 'external_directory' }], ['edit', 'edit'], ['execute', 'execute']].map(
            async ([what, kind, call]) => [what, (await may(kind, call)).outcome.optionId],
          ),
        ),
      ),
    };
    say(JSON.stringify(seen), 'm1');
    bill(2000);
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
  async ask({ text }) {
    const allowed = (await may('execute')).outcome.optionId;
    say(`Here: {"allowed": "${allowed}", "schema": ${text.includes('"required":["n"]')}, "last": "${text.split('\n').at(-1)}"}`);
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
TURNS.resuming = TURNS.standing;
const cancelled = [];
const CAN = {
  standing: { loadSession: true, mcpCapabilities: { http: true }, promptCapabilities: { image: true } },
  resuming: { sessionCapabilities: { resume: {} }, mcpCapabilities: { http: true } },
  'signed-out': { loadSession: true, mcpCapabilities: { http: true } },
  guess: { mcpCapabilities: { http: true } },
};
const signIn = () => {
  if (mode === 'signed-out') throw { code: -32000, message: 'Authentication required' };
};
const goOn = (missing, { sessionId, mcpServers }) => {
  signIn();
  if (!existsSync(kept(sessionId))) throw missing;
  [coord, past] = [mcpServers[0], JSON.parse(readFileSync(kept(sessionId), 'utf8'))];
};
const METHODS = {
  initialize: () => ({ protocolVersion: mode === 'new-protocol' ? 2 : 1, agentCapabilities: CAN[mode], authMethods: [{ id: 'x', name: 'X' }] }),
  'session/load': (p) => (goOn({ code: -32002, message: 'Resource not found', data: { sessionId: p.sessionId } }, p), replay(), {}),
  'session/resume': (p) => (goOn({ code: -32603, message: 'Internal error', data: { details: `Session ${p.sessionId} not found` } }, p), {}),
  'session/new'({ mcpServers }) {
    signIn();
    coord = mcpServers[0];
    return { sessionId: 's1', configOptions: [{ id: 'm', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'small' }, { value: 'big' }] }] };
  },
  'session/set_config_option': ({ configId, value }) => (configId === 'm' && (model = value), {}),
  'session/prompt': ({ prompt }) => Promise.race([TURNS[mode](prompt[0], prompt.slice(1)), new Promise((r) => cancelled.push(() => r({ stopReason: 'cancelled' })))]),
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
}).on('close', () => coord && setTimeout(() => writeFileSync(kept('s1'), JSON.stringify(past)), 200)); // takes its time to write the session down
