import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { countsIn, testIn, testsIn } from '../src/test-runs.ts';

test('a command that runs tests, and what it tests', () => {
  const runs: [string, string, string[]][] = [
    ['npm test', 'npm test', []],
    ['cd web && npm run test:unit -- --reporter dot', 'npm run test:unit', ['test:unit']],
    ['uv run pytest -q tests/', 'pytest', []],
    ['. .venv/bin/activate && python3 -m pytest tests/test_sync.py::test_merge -x', 'python3 -m pytest', ['test_sync.py::test_merge']],
    ['pytest -k "merge or split" 2>&1 | tail -5', 'pytest', ['merge or split']],
    ['DATABASE_URL=postgres://x timeout 60 node --test --test-concurrency=1 tests/a.test.ts tests/b.test.ts', 'node --test', ['a.test.ts', 'b.test.ts']],
    ['npx vitest run src/list.test.ts', 'vitest', ['list.test.ts']],
    ['go test ./...', 'go test', []],
    ['cargo nextest run', 'cargo nextest run', []],
    ['xcodebuild test -scheme App -destination "platform=iOS Simulator,name=iPhone 17"', 'xcodebuild test', []],
    ['./gradlew :app:testDebugUnitTest', 'gradlew', []],
    ["/bin/zsh -lc 'npm test -- tests/sync.test.ts'", 'npm test', ['sync.test.ts']],
  ];
  for (const [command, program, what] of runs) {
    const asked = testIn(command);
    assert.deepEqual([asked?.program, asked?.what], [program, what], command);
  }
  for (const none of ['git commit -m "npm test passes"', 'cat tests/a.test.ts', 'pytest --collect-only', 'ls tests', 'echo pytest', 'grep -rn "jest" package.json', 'npm run build']) assert.equal(testIn(none), null, none);
  // whether the tests failed can only be read from the code of a command that does nothing else
  assert.deepEqual(['npm test', 'cd x && npm test', 'npm run lint && npm test', 'npm test | tail'].map((c) => testIn(c)!.alone), [true, true, false, false]);
});

test('the counts at the end of what a test program prints', () => {
  const said: [string, number, number, number][] = [
    ['===== 3 failed, 41 passed, 2 skipped, 1 warning in 4.20s =====', 41, 3, 2],
    ['12 passed in 0.31s', 12, 0, 0],
    ['Test Suites: 1 failed, 4 passed, 5 total\nTests:       2 failed, 1 skipped, 30 passed, 33 total', 30, 2, 1],
    [' Test Files  2 passed (2)\n      Tests  19 passed (19)', 19, 0, 0],
    ['\u001b[34mℹ tests 14\u001b[39m\n\u001b[34mℹ pass 12\u001b[39m\n\u001b[34mℹ fail 1\u001b[39m\n\u001b[34mℹ cancelled 1\u001b[39m\n\u001b[34mℹ skipped 0\u001b[39m', 12, 2, 0],
    ['# pass 5\n# fail 0', 5, 0, 0],
    ['test result: ok. 7 passed; 0 failed; 1 ignored; 0 measured\n\ntest result: FAILED. 2 passed; 1 failed; 0 ignored; 0 measured', 9, 1, 1],
    ['  18 passing (240ms)\n  1 pending\n  2 failing', 18, 2, 1],
    ['Tests run: 4, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.1 s\nTests run: 9, Failures: 1, Errors: 1, Skipped: 2', 5, 2, 2],
    ['Ran 6 tests in 0.004s\n\nFAILED (failures=1, errors=1)', 4, 2, 0],
    ['\t Executed 48 tests, with 0 failures (0 unexpected) in 6.120 (6.311) seconds', 48, 0, 0],
    ['Running 3 tests using 2 workers\n  1 failed\n    a.spec.ts:3:1 › opens\n  2 passed (3.2s)', 2, 1, 0],
    ['--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.01s)\nFAIL\tdemo\t0.02s', 1, 1, 0],
    ['ok  \tdemo/a\t0.02s\nok  \tdemo/b\t(cached)', 2, 0, 0],
    ['OK (8 tests, 21 assertions)', 8, 0, 0],
    ['14 examples, 1 failure, 2 pending', 11, 1, 2],
  ];
  for (const [text, passed, failed, skipped] of said) assert.deepEqual(countsIn(text), { passed, failed, skipped }, text);
  assert.equal(countsIn('done in 3s, 12 files'), null);
});

const lines = (...l: object[]) => l.map((x) => JSON.stringify(x)).join('\n');
const asks = (id: string, command: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
const gets = (id: string, content: string, is_error = false) => ({ type: 'user', timestamp: '2026-01-02T03:04:05.000Z', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
const brief = (log: string) => testsIn(log).map((r) => [r.program, r.ok, r.counts && `${r.counts.passed}/${r.counts.failed}`]);

test('test runs in a log of Claude Code', () => {
  const log = lines(
    asks('1', 'npm test'), gets('1', 'Exit code 1\nℹ pass 3\nℹ fail 1', true),
    asks('2', 'npm test'), gets('2', 'ℹ pass 4\nℹ fail 0'),
    asks('3', 'pytest | tail -1'), gets('3', 'error: no such option'), // the pipe hides the code, and there is no count
    asks('4', 'make check'), gets('4', 'fine'),
    asks('5', 'pytest'), gets('5', 'The user does not want this to run', true), // it never ran
    asks('6', 'cat a.test.ts'), gets('6', '12 passed in 0.31s'),
  );
  assert.deepEqual(brief(`${log}\n{"type":"assistant","mess`), [['npm test', false, '3/1'], ['npm test', true, '4/0'], ['make check', true, null]]);
  assert.equal(testsIn(log)[0].at, '2026-01-02T03:04:05.000Z');
});

test('tests that ran in the background: from the file they wrote, else from how they ended', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'coord-test-')), 'tasks');
  mkdirSync(dir);
  writeFileSync(join(dir, 'b1.output'), '7 passed in 1.00s\n');
  const ended = (id: string, task_id: string, code: number) => ({ type: 'system', subtype: 'task_notification', tool_use_id: id, task_id, status: code ? 'failed' : 'completed', output_file: join(dir, `${task_id}.output`), summary: `Background command "tests" completed (exit code ${code})` });
  const log = lines(
    asks('1', 'pytest'), gets('1', 'Command running in background with ID: b1'), asks('2', 'npm test'), gets('2', 'Command running in background with ID: b2'),
    ended('2', 'b2', 1), ended('1', 'b1', 0),
  );
  assert.deepEqual(brief(log), [['npm test', false, null], ['pytest', true, '7/0']]);
});

test('test runs in a log of Codex and of a CLI that speaks ACP', () => {
  const codex = (command: string, aggregated_output: string, exit_code: number | null) => ({ type: 'item.completed', at: '2026-01-02T03:04:05.000Z', item: { type: 'command_execution', command, aggregated_output, exit_code } });
  assert.deepEqual(brief(lines(codex("/bin/zsh -lc 'go test ./...'", 'FAIL\tdemo\t0.02s', 1), codex("/bin/zsh -lc 'npm test'", '', 0), codex("/bin/zsh -lc 'npm test'", '', null))), [['go test', false, '0/1'], ['npm test', true, null]]);
  assert.equal(testsIn(lines(codex(`/bin/zsh -lc "npm test -- 'a b'"`, '# pass 1\n# fail 0', 0)))[0].command, "npm test -- 'a b'");
  const acp = (o: object) => ({ type: 'acp', toolCallId: 't1', ...o });
  assert.deepEqual(brief(lines(
    acp({ sessionUpdate: 'tool_call', kind: 'execute', title: '`npm test`', status: 'pending' }),
    acp({ sessionUpdate: 'tool_call_update', kind: 'execute', status: 'completed', output: 'ℹ pass 4\nℹ fail 0' }),
    acp({ toolCallId: 't2', sessionUpdate: 'tool_call', kind: 'execute', rawInput: { command: ['bash', '-lc', 'pytest'] }, status: 'pending' }),
    acp({ toolCallId: 't2', sessionUpdate: 'tool_call_update', kind: 'execute', status: 'failed', output: '', exit: 2 }),
  )), [['npm test', true, '4/0'], ['pytest', false, null]]);
});
