import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as sy from '../scripts/switchyard.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/switchyard.mjs', import.meta.url));
const HUD = fileURLToPath(new URL('../scripts/hud.mjs', import.meta.url));

// ---------- masking ----------
test('redact masks common credentials', () => {
  const cases = [
    ['curl -H "Authorization: Bearer abcdefghijklmnop1234"', 'abcdefghijklmnop1234'],
    ['export ANTHROPIC_API_KEY=sk-ant-api03-AAAAAAAAAAAAAAAAAAAA', 'AAAAAAAAAAAAAAAAAAAA'],
    ['git push https://user:hunter2/with/slash@github.com/x.git', 'hunter2'],
    ['token ghp_0123456789abcdefghijABCDEFGHIJ', '0123456789abcdefghij'],
    ['{"password": "p@ss w0rd"}', 'p@ss w0rd'],
    ['DB_PASSWORD="s3cr3t" ./run', 's3cr3t'],
    ['aws AKIAABCDEFGHIJKLMNOP', 'ABCDEFGHIJKLMNOP'],
    ['mysql --password=topsecret', 'topsecret'],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----', 'MIIEow'],
  ];
  for (const [input, secret] of cases) {
    const out = sy.redact(input);
    assert.ok(!out.includes(secret), `leaked in: ${out}`);
    assert.ok(out.includes('••••'), `no mask in: ${out}`);
  }
});
test('redact leaves ordinary text alone', () => {
  const s = 'pytest -q tests/ && echo "412 passed" # tokens used: 2310';
  assert.equal(sy.redact(s), s);
});
test('clean strips ANSI and control characters and masks', () => {
  assert.equal(sy.clean('\x1b[31mred\x1b[0m\tTOKEN=abc123xyz\x07'), 'red  TOKEN=••••');
});

// ---------- layout helpers ----------
test('fit pads, truncates with an ellipsis, and keeps colour codes', () => {
  assert.equal(sy.fit('abc', 5), 'abc  ');
  assert.equal(sy.strip(sy.fit('abcdefgh', 5)), 'abcd…');
  const coloured = sy.fit('\x1b[31mabcdefgh\x1b[39m', 5);
  assert.equal(sy.vlen(coloured), 5);
  assert.ok(coloured.endsWith('\x1b[39m'));
});
test('wrap respects width', () => {
  const lines = sy.wrap('the quick brown fox jumps over the lazy dog', 10);
  assert.ok(lines.every((l) => l.length <= 10));
  assert.equal(lines.join(' '), 'the quick brown fox jumps over the lazy dog');
});
test('mdTables parses .loop tables', () => {
  const t = sy.mdTables('# x\n| id | status |\n|---|---|\n| a | passed |\n| b | todo |\n\ntext');
  assert.equal(t.length, 1);
  assert.deepEqual(t[0].rows, [{ id: 'a', status: 'passed' }, { id: 'b', status: 'todo' }]);
});

// ---------- transcript engine ----------
const line = (o) => o;
function feed(T, entries) { for (const e of entries) sy.ingest(T, e); return T; }
test('ingest builds steps, todos, files, tests and agent calls', () => {
  const T = feed(sy.newT('/x/s.jsonl', 'session'), [
    { type: 'user', timestamp: '2026-12-09T10:00:00Z', cwd: '/repo', message: { content: 'build it <system-reminder>hidden</system-reminder>' } },
    { type: 'assistant', timestamp: '2026-12-09T10:00:05Z', message: { id: 'm1', model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 }, content: [
      { type: 'text', text: 'On it.' },
      { type: 'tool_use', id: 't1', name: 'TaskCreate', input: { subject: 'Write parser' } },
      { type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: '/repo/a.js', old_string: 'a', new_string: 'a\nb' } },
      { type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'pytest', description: 'Run tests' } },
      { type: 'tool_use', id: 't4', name: 'Agent', input: { description: 'node:parse Parse logs', prompt: 'Parse the logs', subagent_type: 'general-purpose', isolation: 'worktree' } },
    ] } },
    { type: 'user', timestamp: '2026-12-09T10:01:00Z', message: { content: [
      { type: 'tool_result', tool_use_id: 't1', content: 'Task #7 created successfully' },
      { type: 'tool_result', tool_use_id: 't2', content: 'ok' },
      { type: 'tool_result', tool_use_id: 't3', content: '10 passed, 1 failed' },
      { type: 'tool_result', tool_use_id: 't4', content: 'Async agent launched in background. agentId: abc123' },
    ] } },
    { type: 'assistant', timestamp: '2026-12-09T10:01:01Z', message: { id: 'm2', content: [{ type: 'tool_use', id: 't5', name: 'TaskUpdate', input: { taskId: '7', status: 'in_progress' } }] } },
  ]);
  assert.equal(T.steps[0].text, 'build it');
  assert.equal(T.title, 'build it');
  assert.equal(T.ctx, 100);
  assert.equal(T.cwd, '/repo');
  assert.deepEqual(sy.todosOf(T).map((t) => [t.content, t.status]), [['Write parser', 'in_progress']]);
  assert.deepEqual(T.files.get('/repo/a.js'), { add: 2, del: 1 });
  assert.deepEqual([T.tests.pass, T.tests.fail], [10, 1]);
  assert.equal(T.agentCalls.length, 1);
  assert.equal(T.agentCalls[0].iso, true);
  assert.ok(sy.isBgLaunch(T.agentCalls[0].step.result));
});
test('task notification finishes a background agent', () => {
  const T = feed(sy.newT('/x/s.jsonl', 'session'), [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Agent', input: { description: 'Lint', prompt: 'lint' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'Launched in background. agentId: zz9' }] } },
    { type: 'user', message: { content: '<task-notification><task-id>zz9</task-id><status>completed</status><summary>Agent "Lint" finished</summary></task-notification>' } },
  ]);
  assert.equal(T.agentCalls[0].note, 'done');
});
test('failed tool results are recorded as errors', () => {
  const T = feed(sy.newT('/x/s.jsonl', 'agent'), [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'make' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'make: *** failed' }] } },
  ]);
  assert.equal(T.errors.length, 1);
  assert.match(T.errors[0].text, /Bash: make/);
});
test('agent prompt is its first user message', () => {
  const T = feed(sy.newT('/x/agent-1.jsonl', 'agent'), [{ type: 'user', message: { content: 'Port the adapter' } }, { type: 'user', message: { content: 'second' } }]);
  assert.equal(T.prompt, 'Port the adapter');
});

// ---------- end to end: render frames from a fixture repo ----------
function git(args, cwd) { execFileSync('git', args, { cwd, stdio: 'ignore' }); }
function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'switchyard-'));
  const repo = path.join(base, 'repo'), wt = path.join(base, 'wt1'), proj = path.join(base, 'proj');
  fs.mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(['add', '.'], repo);
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], repo);
  git(['worktree', 'add', '-q', wt, '-b', 'agent/x'], repo);
  fs.appendFileSync(path.join(wt, 'a.txt'), 'b\n');
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'change'], wt);
  const real = fs.realpathSync(repo);
  const dir = path.join(proj, real.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(path.join(dir, 's1', 'subagents'), { recursive: true });
  const ts = (ago) => new Date(Date.now() - ago * 1000).toISOString();
  const w = (f, rows) => fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  w(path.join(dir, 's1.jsonl'), [
    { type: 'user', timestamp: ts(300), cwd: real, message: { content: 'ship the parser' } },
    { type: 'assistant', timestamp: ts(290), cwd: real, message: { id: 'm', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'A', name: 'Agent', input: { description: 'node:parse Parse logs', prompt: 'Parse the logs into rows', subagent_type: 'general-purpose' } }] } },
    { type: 'user', timestamp: ts(289), cwd: real, message: { content: [{ type: 'tool_result', tool_use_id: 'A', content: 'Async agent launched in background. agentId: q1' }] } },
    { type: 'assistant', timestamp: ts(5), cwd: real, message: { id: 'n', content: [{ type: 'tool_use', id: 'B', name: 'Bash', input: { command: 'curl -H "Authorization: Bearer supersecretvalue123" x' } }] } },
  ]);
  w(path.join(dir, 's1', 'subagents', 'agent-q1.jsonl'), [
    { type: 'user', timestamp: ts(288), cwd: real, message: { content: 'Parse the logs into rows' } },
    { type: 'assistant', timestamp: ts(2), cwd: real, message: { id: 'z', content: [{ type: 'text', text: 'Parsed 120 rows.' }, { type: 'tool_use', id: 'C', name: 'Write', input: { file_path: real + '/rows.csv', content: 'a\nb' } }] } },
  ]);
  fs.mkdirSync(path.join(real, '.loop'));
  fs.writeFileSync(path.join(real, '.loop', 'graph.md'), '# Graph: parser\nstatus: running\n\n## Nodes\n| id | job | needs | output | check | status | attempts |\n|---|---|---|---|---|---|---|\n| parse | Parse logs | - | rows.csv | rows = lines | running | 1 |\n');
  fs.writeFileSync(path.join(real, '.loop', 'baseline.md'), '| metric | baseline | current | better |\n|---|---|---|---|\n| rows parsed | 0 | 120 | higher |\n');
  return { repo: real, proj };
}
const render = (fx, view, extra = []) => execFileSync('node', [SCRIPT, '--once', '--no-ai', '--plain', '--width', '140', '--height', '40', '--cwd', fx.repo, '--view', view, ...extra], { env: { ...process.env, SWITCHYARD_PROJECTS: fx.proj }, encoding: 'utf8' });

test('end to end: every view renders from a fixture repo', () => {
  const fx = fixture();
  const summary = render(fx, 'summary', ['--select', '1']);
  assert.match(summary, /switchyard/);
  assert.match(summary, /ship the parser/);
  assert.match(summary, /node:parse Parse logs/);
  const trace = render(fx, 'trace');
  assert.match(trace, /YOU/);
  assert.match(trace, /Bearer ••••/);
  assert.ok(!trace.includes('supersecretvalue123'), 'secret leaked into trace');
  assert.match(render(fx, 'merge'), /ready\s+⎇ agent\/x/);
  const graph = render(fx, 'graph');
  assert.match(graph, /loop parser/);
  assert.match(graph, /rows parsed\s+0 → 120/);
  assert.match(graph, /agent running/);
  assert.match(render(fx, 'timeline'), /lanes/);
  assert.match(render(fx, 'diff', ['--select', '0']), /⎇/);
});
test('status line script renders from stdin', () => {
  const out = execFileSync('node', [HUD], { input: JSON.stringify({ model: { display_name: 'Opus' }, workspace: { current_dir: os.tmpdir() }, cost: { total_cost_usd: 1.5 } }), encoding: 'utf8' });
  assert.match(sy.strip(out), /\[Opus\].*\$1\.50/);
});
