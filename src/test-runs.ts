import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { Db } from './db/pool.ts';
import { logFile, logGone, logSize, readLog } from './log-store.ts';

// Which tests the agents have run and how they went, read from the logs of their runs. A log only says which command
// ran and what it printed, so a test run is known by its command and the counts by what the test program prints.

// ---- the commands ----

// What starts a test program and is not one itself.
const LAUNCHERS = /^(?:(?:uv|poetry|pipenv|pdm|hatch|rye|pixi|bundle|fvm|mise|dotenvx?)\s+(?:run|exec)|npx|bunx|pnpx|uvx|(?:pnpm|yarn|npm|bun)\s+(?:exec|dlx|x)|xvfb-run|arch)\s+/;
const BEFORE = /^(?:[({!]\s*|\w+=(?:"[^"]*"|'[^']*'|\S*)\s+|(?:env|time|nice|exec|command|caffeinate|then|do|if)\s+|timeout\s+(?:-\S+\s+)*\S+\s+)/;
const PROGRAMS = [
  String.raw`(?:python[\d.]*\s+(?:-\w+\s+)*?-m\s+)?(?:pytest|py\.test)`,
  String.raw`python[\d.]*\s+(?:-\w+\s+)*?-m\s+unittest`,
  String.raw`python[\d.]*\s+(?:\S+\/)?manage\.py\s+test`,
  String.raw`(?:npm|pnpm|yarn|bun)\s+(?:(?:--prefix|-C|-w|--workspace|--filter|-F|--cwd)[\s=]+\S+\s+|-\S+\s+)*(?:run\s+|run-script\s+)?(?:tst|t|test(?::[\w:.-]+)?)`,
  String.raw`node(?=\s(?:.*\s)?--test\s)`, String.raw`(?:tsx|ts-node)(?=\s(?:.*\s)?--test\s)`,
  'jest', 'vitest', 'mocha', 'ava', String.raw`playwright\s+test`, String.raw`cypress\s+run`, String.raw`react-scripts\s+test`, String.raw`ng\s+test`, String.raw`deno\s+test`,
  String.raw`go\s+test`, 'gotestsum', 'ginkgo',
  String.raw`cargo\s+(?:\+\S+\s+)?(?:test|nextest\s+run)`,
  String.raw`swift\s+test`, String.raw`xcodebuild(?=\s(?:.*\s)?test(?:-without-building)?\s)`,
  String.raw`(?:flutter|dart)\s+test`,
  'rspec', String.raw`(?:bin/)?rails\s+test`, String.raw`rake\s+(?:test|spec)`,
  'phpunit', 'pest', String.raw`php\s+artisan\s+test`, String.raw`composer\s+(?:run\s+)?test`,
  String.raw`gradlew?(?=\s(?:.*\s)?\S*[tT]est\S*\s)`, String.raw`mvnw?(?=\s(?:.*\s)?(?:test|verify)\s)`, String.raw`sbt\s+test`,
  String.raw`dotnet\s+test`, String.raw`mix\s+test`, 'ctest', String.raw`zig\s+build\s+test`, 'bats',
  String.raw`(?:make|just|task)\s+(?:-\S+\s+)*(?:tests?|check)(?:[-:_][\w:-]+)?`, 'tox', 'nox',
].join('|');
const PROGRAM = new RegExp(String.raw`^(?:\S*\/)?(?:${PROGRAMS})(?=\s|$)`);
const LAUNCHED = new RegExp(String.raw`(?:^|\s)(?:\S*\/)?(?:${PROGRAMS})(?=\s|$)`);
const MAYBE = /test|jest|mocha|\bava\b|rspec|\bspec\b|pest|cypress|ginkgo|\btox\b|\bnox\b|\bbats\b|\bmvnw?\b|make/i; // most lines of a log are none of it

const FILTER = /(?:^|\s)(?:-k|-t|-g|-run|--grep|--filter|--test-name-pattern|--testNamePattern|-only-testing)[=:\s]+("[^"]+"|'[^']+'|\S+)/g;
const VALUED = /^(?:-n|-m|-p|-c|-o|-j|-r|-W|--config|--reporter|--project|--tb|--maxfail|--rootdir|--cov|--timeout|-timeout|-count|--test-reporter|--import|--require|--loader|-scheme|-destination|-sdk|-derivedDataPath|--manifest-path|--package|--logger|--settings|--dir)$/;
const EVERYTHING = /^(?:\.{0,2}\/?|(?:\.\/)?(?:tests?|specs?|__tests__|src)\/?|(?:\.\/)?\.\.\.|(?:\S*\/)?(?:\*\*?|tests?_?\*|\*[._-]?(?:test|spec)s?)(?:\.\w+|\*)*)$/;
const NO_RUN = /\s--(?:collect-only|co|list|listTests|list-tests|help|version|fixtures|showConfig|no-run)\b/; // only says what there is

// Splits at what the shell separates commands with, but not inside of quotes.
function segments(command: string): { text: string; piped: boolean }[] {
  const out: { text: string; piped: boolean }[] = [];
  let text = '';
  let quote = '';
  const end = (piped = false) => {
    if (text.trim()) out.push({ text: text.trim(), piped });
    text = '';
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '\n' || c === ';') { end(); continue; }
    else if (c === '&' && command[i + 1] === '&') { end(); i++; continue; }
    else if (c === '&' && command[i - 1] !== '>' && command[i + 1] !== '>') { end(); continue; }
    else if (c === '|') {
      const or = command[i + 1] === '|';
      end(!or);
      if (or) i++;
      continue;
    }
    text += c;
  }
  end();
  return out;
}

export type Asked = { program: string; what: string[]; alone: boolean }; // alone: whether it failed is what the whole command says

// Without the shell that some programs put around every command.
function bare(command: string): string {
  const inner = /^\S*?(?:ba|z|da|k)?sh\s+-\w*c\s+(["'])([\s\S]*)\1\s*$/.exec(command.trim());
  return !inner ? command : inner[1] === '"' ? inner[2].replace(/\\(["\\$`])/g, '$1') : inner[2].replace(/'\\''|'"'"'/g, "'");
}

export function testIn(command: string): Asked | null {
  if (!MAYBE.test(command)) return null;
  const parts = segments(bare(command).replace(/\\\n/g, ' '));
  for (const part of parts) {
    let text = part.text.replace(/\s*\d?>>?\s*(?:&\d|\S+)|\s*&>\s*\S+/g, ' ').trim();
    let launched = false;
    for (let again = true; again; ) {
      const cut = BEFORE.exec(text) ?? LAUNCHERS.exec(text);
      launched ||= Boolean(cut && LAUNCHERS.test(text));
      again = Boolean(cut);
      if (cut) text = text.slice(cut[0].length);
    }
    const hit = (launched ? LAUNCHED : PROGRAM).exec(`${text} `);
    if (!hit || NO_RUN.test(text)) continue;
    const called = hit[0].trim();
    const rest = text.slice(hit.index + hit[0].length).replace(/[)}]\s*$/, '');
    const what = [...rest.matchAll(FILTER)].map((m) => m[1].replace(/^(["'])(.*)\1$/, '$2'));
    const words = /xcodebuild|gradle|mvn/.test(called) ? [] : rest.replace(FILTER, ' ').match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i].replace(/^(["'])(.*)\1$/, '$2');
      if (VALUED.test(w)) i++;
      else if (!w.startsWith('-') && /[/.$]|::/.test(w) && !EVERYTHING.test(w)) what.push(w.replace(/\/$/, '').split('/').pop()!);
    }
    const script = /\b(?:test|check)[-:_][\w:.-]+$/.exec(called)?.[0];
    if (script) what.unshift(script);
    const others = parts.filter((p) => p !== part && !/^(?:cd|export|set|source|\.|echo)\b/.test(p.text));
    return { program: called.replace(/^\S*\/(?=\S)/, '').split(/\s+/).slice(0, 4).join(' ').replace(/^(?:node|tsx|ts-node)$/, '$& --test').replace(/^xcodebuild$/, '$& test'), what: [...new Set(what)], alone: !part.piped && !others.length };
  }
  return null;
}

// ---- what a test program prints at its end ----

export type Counts = { passed: number; failed: number; skipped: number };
const n = (s: string | undefined): number => Number(s ?? 0) || 0;
const words = (s: string, passed: RegExp, failed: RegExp, skipped: RegExp): Counts => {
  const sum = (re: RegExp) => [...s.matchAll(new RegExp(String.raw`(\d+) (?:${re.source})\b`, 'g'))].reduce((all, m) => all + n(m[1]), 0);
  return { passed: sum(passed), failed: sum(failed), skipped: sum(skipped) };
};
const usual = (s: string): Counts => words(s, /passed|pass/, /failed|fail|errors?/, /skipped|skip|todo|pending|ignored/);
const of = (all: number, failed: number, skipped = 0): Counts => ({ passed: Math.max(0, all - failed - skipped), failed, skipped });
// The first one that finds something says it. `last`: a program that sums up more than once ends with the whole.
const SUMMARIES: { re: RegExp; read: (m: RegExpExecArray) => Counts; last?: true }[] = [
  { re: /^[=\s]*((?:\d+ (?:passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?|rerun|subtests passed)(?:, )?)+) in [\d.:]+/gm, read: (m) => words(m[1], /passed|xfailed/, /failed|errors?|xpassed/, /skipped/) }, // pytest
  { re: /^\s*Tests:?\s+((?:\d+ (?:passed|failed|skipped|todo|pending)[\s,|]*)+)/gm, read: (m) => usual(m[1]) }, // Jest, Vitest
  { re: /^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/gm, read: (m) => ({ passed: n(m[1]), failed: n(m[2]), skipped: n(m[3]) }) }, // Cargo
  { re: /Summary \[[^\]]*\]\s+\d+ tests? run: (.*)$/gm, read: (m) => usual(m[1]) }, // cargo nextest
  { re: /^(?:ℹ|#) pass (\d+)\s+(?:ℹ|#) fail (\d+)(?:\s+(?:ℹ|#) cancelled (\d+))?(?:\s+(?:ℹ|#) skipped (\d+))?/gm, read: (m) => ({ passed: n(m[1]), failed: n(m[2]) + n(m[3]), skipped: n(m[4]) }) }, // Node
  { re: /^\s*(\d+) pass\s+(?:(\d+) skip\s+)?(\d+) fail\b/gm, read: (m) => ({ passed: n(m[1]), failed: n(m[3]), skipped: n(m[2]) }) }, // Bun
  { re: /^\s*(\d+) passing\b[^\n]*(?:\s+(\d+) pending)?(?:\s+(\d+) failing)?/gm, read: (m) => ({ passed: n(m[1]), failed: n(m[3]), skipped: n(m[2]) }) }, // Mocha
  { re: /^(?:ok|FAILED) \| (\d+) passed(?: \([^)]*\))? \| (\d+) failed(?: \([^)]*\))?(?: \| (\d+) ignored)?/gm, read: (m) => ({ passed: n(m[1]), failed: n(m[2]), skipped: n(m[3]) }) }, // Deno
  { re: /Failed:\s*(\d+), Passed:\s*(\d+), Skipped:\s*(\d+), Total:/g, read: (m) => ({ passed: n(m[2]), failed: n(m[1]), skipped: n(m[3]) }) }, // .NET
  { re: /Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)\s*$/gm, read: (m) => of(n(m[1]), n(m[2]) + n(m[3]), n(m[4])), last: true }, // Maven
  { re: /^Ran (\d+) tests? in [^\n]*\s+(?:OK|FAILED)(?: \((?:failures=(\d+))?(?:, )?(?:errors=(\d+))?(?:, )?(?:skipped=(\d+))?[^)]*\))?/gm, read: (m) => of(n(m[1]), n(m[2]) + n(m[3]), n(m[4])) }, // unittest, Django
  { re: /Test run with (\d+) tests?[^\n]* (passed|failed) after[^\n]*?(?:with (\d+) issues?)?/g, read: (m) => (m[2] === 'passed' ? of(n(m[1]), 0) : of(n(m[1]), Math.min(n(m[1]), n(m[3]) || 1))), last: true }, // Swift Testing
  { re: /Executed (\d+) tests?, with (?:(\d+) tests? skipped and )?(\d+) failures?/g, read: (m) => of(n(m[1]), n(m[3]), n(m[2])), last: true }, // XCTest
  { re: /^OK \((\d+) tests?, \d+ assertions?\)/gm, read: (m) => of(n(m[1]), 0) }, // PHPUnit
  { re: /^Tests: (\d+), Assertions: \d+(?:, Errors: (\d+))?(?:, Failures: (\d+))?(?:[^\n]*Skipped: (\d+))?/gm, read: (m) => of(n(m[1]), n(m[2]) + n(m[3]), n(m[4])) },
  { re: /^(\d+) (?:examples|runs|tests)?,? ?(?:\d+ assertions, )?(\d+) failures?(?:, (\d+) errors?)?(?:, (\d+) (?:pending|skips|skipped))?/gm, read: (m) => of(n(m[1]), n(m[2]) + n(m[3]), n(m[4])) }, // RSpec, Minitest, ExUnit
  { re: /(?:^|\s)\+(\d+)(?: ~(\d+))?(?: -(\d+))?: (?:All tests passed|Some tests failed)/g, read: (m) => ({ passed: n(m[1]), failed: n(m[3]), skipped: n(m[2]) }), last: true }, // Flutter, Dart
  { re: /^(\d+) tests? completed(?:, (\d+) failed)?(?:, (\d+) skipped)?/gm, read: (m) => of(n(m[1]), n(m[2]), n(m[3])), last: true }, // Gradle
  { re: /\d+% tests passed, (\d+) tests? failed out of (\d+)/g, read: (m) => of(n(m[2]), n(m[1])) }, // CTest
];
const NO_COLOUR = /\u001b\[[\d;?]*[A-Za-z]/g;

export function countsIn(printed: string): Counts | null {
  const text = printed.replace(NO_COLOUR, '').replace(/\r\n?/g, '\n');
  for (const { re, read, last } of SUMMARIES) {
    const all = [...text.matchAll(re)].map((m) => read(m as RegExpExecArray));
    if (all.length) return last ? all.at(-1)! : all.reduce((a, b) => ({ passed: a.passed + b.passed, failed: a.failed + b.failed, skipped: a.skipped + b.skipped }));
  }
  // Playwright: "  1 failed" and "  12 passed (3.2s)", each on a line of its own
  const lines = [...text.matchAll(/^ {2}(\d+ (?:passed|failed|flaky|skipped|did not run))\b.*$/gm)].map((m) => m[1]).join(' ');
  if (/passed|failed/.test(lines)) return words(lines, /passed|flaky/, /failed/, /skipped|did not run/);
  // Go: a line for every test with -v, else one for every package
  const go = [...text.matchAll(/^\s*--- (PASS|FAIL|SKIP): /gm)].map((m) => m[1]);
  const packages = [...text.matchAll(/^(ok|FAIL)\s+[\w./-]+\s+(?:[\d.]+s|\(cached\)|\[)/gm)].map((m) => m[1]);
  if (go.includes('PASS')) return { passed: go.filter((x) => x === 'PASS').length, failed: go.filter((x) => x === 'FAIL').length, skipped: go.filter((x) => x === 'SKIP').length };
  if (packages.length) return { passed: packages.filter((x) => x === 'ok').length, failed: packages.filter((x) => x === 'FAIL').length, skipped: 0 };
  return null;
}

// ---- the logs ----

export type TestRun = Asked & { command: string; at: string | null; ok: boolean; counts: Counts | null; output: string };
const MAX_OUTPUT = 12_000;
const text = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => c?.text ?? '').join('\n') : '');

// `failed`: what the command itself came back with, if the log has it. Null: this says nothing of any test.
function judge(command: string, asked: Asked, output: string, failed: boolean | null, at: string | null): TestRun | null {
  const counts = countsIn(output);
  if (counts && !counts.passed && !counts.failed) return null; // there was nothing to run
  if (!counts && (failed === null || !asked.alone)) return null; // whether it was the tests that failed cannot be told
  return { ...asked, command: bare(command), at, ok: counts ? counts.failed === 0 : !failed, counts, output: output.replace(NO_COLOUR, '').slice(-MAX_OUTPUT) };
}

// The end of what a command in the background has written into a file of its own, as long as that is there.
function endOf(file: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const { size } = fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, MAX_OUTPUT * 2));
    return buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, size - buf.length));
  } catch {
    return '';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// Every test run in a log of Claude Code, Codex or the Agent Client Protocol, in the order in which they ended.
export function testsIn(log: string): TestRun[] {
  const out: TestRun[] = [];
  const open = new Map<string, { command: string; asked: Asked }>(); // calls that have not come back yet
  const add = (run: TestRun | null) => run && out.push(run);
  for (const line of log.split('\n')) {
    if (!MAYBE.test(line) && ![...open.keys()].some((id) => line.includes(id))) continue;
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      continue; // still being written
    }
    const at = ev.timestamp ?? ev.at ?? null;
    if (ev.type === 'assistant') {
      for (const c of ev.message?.content ?? []) {
        const command = c.type === 'tool_use' && c.input?.command;
        const asked = typeof command === 'string' && testIn(command);
        if (asked) open.set(c.id, { command, asked });
      }
    } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
      for (const c of ev.message.content) {
        const call = c.type === 'tool_result' && open.get(c.tool_use_id);
        if (!call) continue;
        const said = text(c.content);
        if (!c.is_error && /^Command (?:is )?running in (?:the )?background/.test(said)) continue; // it comes back further down
        open.delete(c.tool_use_id);
        // an error without a code: it was not allowed to run, or was stopped
        add(judge(call.command, call.asked, said, c.is_error ? (/^Exit code \d+/.test(said) ? true : null) : false, at));
      }
    } else if (ev.type === 'system' && ev.subtype === 'task_notification') {
      const call = open.get(ev.tool_use_id);
      const code = /\(exit code (\d+)\)/.exec(ev.summary ?? '')?.[1] ?? (ev.status === 'completed' ? '0' : undefined);
      // a command in the foreground has a line like this too, and no file: that one comes back by itself
      if (!call || !ev.output_file) continue;
      open.delete(ev.tool_use_id);
      const own = String(ev.output_file).replaceAll('\\', '/').endsWith(`/tasks/${ev.task_id}.output`);
      add(judge(call.command, call.asked, own ? endOf(ev.output_file) : '', code === undefined ? null : code !== '0', ev.written_at ?? at));
    } else if (ev.type === 'item.completed' && ev.item?.type === 'command_execution') {
      const asked = testIn(String(ev.item.command));
      if (asked) add(judge(ev.item.command, asked, String(ev.item.aggregated_output ?? ''), typeof ev.item.exit_code === 'number' ? ev.item.exit_code !== 0 : null, at));
    } else if (ev.type === 'acp' && /^tool_call/.test(ev.sessionUpdate ?? '')) {
      const given = ev.rawInput?.command ?? (ev.kind === 'execute' ? ev.title : undefined);
      const command = Array.isArray(given) ? String(given.at(-1)) : given;
      const asked = typeof command === 'string' && testIn(command.replace(/^`|`$/g, ''));
      if (asked) open.set(ev.toolCallId, { command: command.replace(/^`|`$/g, ''), asked });
      const call = open.get(ev.toolCallId);
      if (!call || !['completed', 'failed'].includes(ev.status)) continue;
      open.delete(ev.toolCallId);
      add(judge(call.command, call.asked, String(ev.output ?? ''), typeof ev.exit === 'number' ? ev.exit !== 0 : null, at));
    }
  }
  return out;
}

// ---- of a whole project ----

type Short = Omit<TestRun, 'output' | 'command' | 'alone'>;
// The same tests, run again and again in one turn of an agent, are one entry; its latest run is the last one.
export type TestEntry = { key: string; agent: number | null; worker: { id: number; title: string; short: string | null } | null; program: string; what: string[]; at: string; runs: (Short & { n: number })[] };

const read = new Map<string, { size: number; runs: Short[] }>();
const MAX_READ = 5000;
// `kept`: what is known of a turn whose log has been deleted.
async function runsOf(file: string, kept: Short[] | null): Promise<Short[]> {
  const size = await logSize(file).catch(() => null);
  if (!size) return kept ?? [];
  const known = read.get(file);
  if (known?.size === size) return known.runs;
  const runs = testsIn((await readLog(file)) ?? '').map(({ output: _o, command: _c, alone: _a, ...r }) => r);
  read.set(file, { size, runs });
  for (const k of read.keys()) if (read.size > MAX_READ) read.delete(k);
  return runs;
}

const ENOUGH = 25;
const LOGS = 40; // looked through at once
const MAX_LOGS = 200; // for one page: most turns run no tests at all
const TURNS = `
  SELECT 'run' AS kind, r.id, r.agent_id AS agent, a.name, NULL AS title, NULL AS short, r.started_at AS at, r.finished_at AS ended
    FROM runs r JOIN agents a ON a.id = r.agent_id WHERE a.project_id = $1
  UNION ALL SELECT 'worker', id, lead_id, NULL, title, short, started_at, finished_at FROM workers WHERE project_id = $1 AND started_at IS NOT NULL`;

export async function testRuns(db: Db, projectId: string, before = ''): Promise<{ list: TestEntry[]; older: string | null }> {
  let from: (string | null)[] = /^([^|]+)\|(run|worker)\|(\d+)$/.exec(before)?.slice(1) ?? [null, null, null];
  const list: TestEntry[] = [];
  for (let looked = 0; looked < MAX_LOGS; looked += LOGS) {
    const { rows } = await db.query(
      `SELECT *, at::text AS exact, (SELECT facts->'tests' FROM turn_facts f WHERE (t.kind = 'run' AND f.run_id = t.id) OR (t.kind = 'worker' AND f.worker_id = t.id)) AS kept
         FROM (${TURNS}) t WHERE $2::timestamptz IS NULL OR (at, kind, id) < ($2::timestamptz, $3::text, $4::bigint)
       ORDER BY at DESC, kind DESC, id DESC LIMIT $5`,
      [projectId, ...from, LOGS],
    );
    const found = await Promise.all(rows.map((t) => runsOf(logFile(projectId, t.kind, t.id, t.name), t.kept)));
    rows.forEach((t: any, i: number) => {
      const same = new Map<string, TestEntry>();
      found[i].forEach((r, n) => {
        const id = `${r.program}\n${r.what.join('\n')}`;
        const at = r.at ?? new Date(t.ended ?? t.at).toISOString(); // logs from before the lines had a time
        const e: TestEntry = same.get(id) ?? { key: `${t.kind}-${t.id}-${n}`, agent: t.agent, worker: t.kind === 'worker' ? { id: t.id, title: t.title, short: t.short } : null, program: r.program, what: r.what, at, runs: [] };
        e.at = at;
        e.runs.push({ ...r, at, n });
        same.set(id, e);
      });
      list.push(...same.values());
    });
    const last = rows.at(-1);
    from = last ? [last.exact, last.kind, String(last.id)] : from;
    if (rows.length < LOGS) return { list: sorted(list), older: null };
    if (list.length >= ENOUGH) break;
  }
  return { list: sorted(list), older: from.join('|') };
}
const sorted = (list: TestEntry[]) => list.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

// The command of one run and what it printed, from the log: 'run-12-0' is the first test run in the log of run 12.
export async function testRun(db: Db, projectId: string, key: string): Promise<{ command: string; output: string } | null> {
  const [, kind, id, nth] = /^(run|worker)-(\d{1,15})-(\d{1,6})$/.exec(key) ?? [];
  if (!kind) return null;
  const { rows } = await db.query(`SELECT name FROM (${TURNS}) t WHERE kind = $2 AND id = $3`, [projectId, kind, id]);
  if (!rows.length) return null;
  const log = await readLog(logFile(projectId, kind as 'run' | 'worker', Number(id), rows[0].name)).catch(() => null);
  if (log === null) {
    const { rows: [kept] } = await db.query(`SELECT facts->'tests'->$2::int AS test FROM turn_facts WHERE ${kind === 'run' ? 'run_id' : 'worker_id'} = $1`, [id, nth]);
    return kept?.test ? { command: [kept.test.program, ...kept.test.what].join(' '), output: logGone(projectId) } : null;
  }
  const run = testsIn(log)[Number(nth)];
  return run ? { command: run.command, output: run.output } : null;
}
