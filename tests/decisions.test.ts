import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupEnv, sampleCard } from './helpers.ts';

setupEnv();
const { choiceCard, checkAnswer, describeAnswer } = await import('../src/decisions.ts');
const { permissionsFor } = await import('../src/scheduler.ts');

const clone = () => structuredClone(sampleCard);

test('a well-formed card passes', () => {
  assert.equal(choiceCard.safeParse(clone()).success, true);
});

test('a card needs at least two options', () => {
  const c = clone();
  c.questions[0].options.pop();
  assert.equal(choiceCard.safeParse(c).success, false);
});

test('the recommendation must be one of the options', () => {
  const c = clone();
  c.questions[0].recommendation = 'Z';
  assert.match(JSON.stringify(choiceCard.safeParse(c).error?.issues), /recommendation/);
});

test('only a reversible option can be the default', () => {
  const c = clone();
  c.questions[0].options[0].reversible = false;
  assert.match(JSON.stringify(choiceCard.safeParse(c).error?.issues), /reversible/);
});

test('a timed default needs a default on every question', () => {
  const c: any = clone();
  delete c.questions[0].default_option;
  c.default_after_hours = 24;
  assert.equal(choiceCard.safeParse(c).success, false);
});

test('answers are checked against the card', () => {
  const d: any = { kind: 'choice', card: clone() };
  assert.match(checkAnswer(d, { answers: {} })!, /missing answer for Q1/);
  assert.match(checkAnswer(d, { answers: { Q1: { option: 'Z' } } })!, /unknown option/);
  assert.equal(checkAnswer(d, { answers: { Q1: { option: 'B' } } }), null);
  assert.equal(checkAnswer(d, { answers: { Q1: { other: '都不要' } } }), null);
  assert.equal(checkAnswer(d, { rework: '再查查' }), null);
  assert.match(describeAnswer(d, { answers: { Q1: { option: 'B', other: '先做 CSV' } } }), /B（CSV \+ xlsx）；补充：先做 CSV/);
});

test('the director cannot edit files; a lead without network cannot browse', () => {
  const org: any = {
    id: 'demo',
    permissions: { access: 'listed' },
    denied_paths: ['**/.env'],
    allowed_bash: ['uv run pytest:*'],
    leads: [{ name: 'web', allow_network: false, allowed_bash: [] }],
  };
  const director = permissionsFor({ role: 'director', name: 'director' } as any, org);
  assert.ok(director.deny.includes('Edit') && !director.allow.includes('Edit'));
  const lead = permissionsFor({ role: 'lead', name: 'web' } as any, org);
  assert.ok(lead.allow.includes('Bash(uv run pytest:*)') && lead.allow.some((r) => /^Edit\(\/\/.+\/\*\*\)$/.test(r)));
  const everywhere = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];
  for (const { allow } of [director, lead]) assert.ok(!allow.some((r) => everywhere.includes(r)), 'the tools for files stay within the project');
  assert.ok(lead.allow.some((r) => /^Read\(.*\/demo\/worktrees\/\*\*\)$/.test(r)) && lead.deny.some((r) => /^Read\(.*\/demo\/worktrees\/\*\*\/\.env\)$/.test(r)));
  assert.ok(!director.allow.some((r) => r.startsWith('Edit')));
  assert.ok(lead.deny.includes('WebFetch') && lead.deny.includes('Read(**/.env)') && lead.deny.includes('Bash(git push:*)'));
  for (const agent of [{ role: 'director', name: 'director' }, { role: 'lead', name: 'web' }, { role: 'archivist', name: 'archivist' }] as any[]) {
    const { allow, deny } = permissionsFor(agent, { ...org, permissions: { access: 'full' } });
    assert.ok(['Edit', 'Bash', 'WebSearch', 'mcp__coord'].every((t) => allow.includes(t)) && !deny.length, `${agent.name} without limits`);
    const here = permissionsFor(agent, { ...org, permissions: { access: 'project' } });
    assert.ok(['Bash', 'WebSearch', 'Task', 'mcp__coord'].every((t) => here.allow.includes(t)) && !here.allow.some((r) => everywhere.includes(r)), `${agent.name} in this project only`);
    assert.ok(here.deny.includes('Read(**/.env)') && here.deny.some((r) => /auth\.json\)$/.test(r)) && !here.deny.some((r) => r.startsWith('Bash')), 'secrets stay shut, no command does');
  }
});
