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
const render = (fx, view, extra = []) => execFileSync('node', [SCRIPT, '--once', '--no-ai', '--plain', '--width', extra.includes('--width') ? extra[extra.indexOf('--width') + 1] : '140', '--height', '40', '--cwd', fx.repo, '--view', view, ...extra.filter((x, i) => x !== '--width' && extra[i - 1] !== '--width')], { env: { ...process.env, SWITCHYARD_PROJECTS: fx.proj, XDG_CACHE_HOME: path.join(fx.proj, '..', 'cache') }, encoding: 'utf8' });

test('end to end: every view renders from a fixture repo', () => {
  const fx = fixture();
  const summary = render(fx, 'summary', ['--select', '1']);
  assert.match(summary, /switchyard/);
  assert.match(summary, /ship the parser/);
  assert.match(summary, /node:parse Parse logs/);
  const trace = render(fx, 'trace');
  assert.match(trace, /❯ ship the parser/);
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

// ---------- real transcript shapes (Claude Code 2.1.x), dummy content ----------
const REAL = fileURLToPath(new URL('./fixtures/real-shapes', import.meta.url));
function realFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'switchyard-real-'));
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  const real = fs.realpathSync(repo);
  const dir = path.join(base, 'proj', sy.slug(real));
  fs.cpSync(REAL, dir, { recursive: true });
  const old = new Date(Date.now() - 600e3);
  const fix = (p) => {
    for (const f of fs.readdirSync(p, { withFileTypes: true })) {
      const q = path.join(p, f.name);
      if (f.isDirectory()) fix(q);
      else { if (q.endsWith('.jsonl')) fs.writeFileSync(q, fs.readFileSync(q, 'utf8').replaceAll('/work/repo', real)); fs.utimesSync(q, old, old); }
    }
  };
  fix(dir);
  return { repo: real, proj: path.join(base, 'proj') };
}
const ingestFile = (file, kind) => { const T = sy.newT(file, kind); for (const l of fs.readFileSync(file, 'utf8').split('\n')) if (l) sy.ingest(T, JSON.parse(l)); return T; };
const SID = '11111111-2222-4333-8444-555555555555';

test('real shapes: notifications dedupe, match by tool-use-id, and carry the worktree', () => {
  const T = ingestFile(path.join(REAL, SID + '.jsonl'), 'session');
  const [sync, bg1, bg2] = T.agentCalls;
  assert.equal(T.agentCalls.length, 3);
  assert.ok(!sy.isBgStep(sync.step) && sy.isBgStep(bg1.step) && sy.isBgStep(bg2.step));
  assert.equal(bg1.note, 'done');
  assert.equal(bg1.noteText, 'Dummy final report from the background agent.');
  assert.deepEqual(bg1.worktree, { path: '/work/repo/.claude/worktrees/agent-a1', branch: 'worktree-agent-a1' });
  assert.equal(bg2.note, 'error', 'failed notification seen only as a queue operation');
  assert.equal(T.steps.filter((s) => s.role === 'note' && s.text.includes('Dummy background job')).length, 1, 'enqueue + user entry counted once');
  assert.ok(T.orphanNotes.has('toolu_nested'), 'nested agent notification kept for the tree');
  assert.deepEqual(sy.todosOf(T), [{ content: 'Dummy task one', status: 'in_progress', activeForm: undefined }]);
  assert.equal(T.customTitle, 'Dummy custom title');
  assert.equal(T.title, 'Dummy request: split the work across agents', 'slash command is not the title');
  assert.ok(!T.steps.some((s) => s.text?.includes('Dummy compact summary')));
  assert.ok(T.steps.some((s) => s.role === 'note' && s.text === 'context compacted'));
});

test('real shapes: agent files have sidechain entries and start with the Agent prompt', () => {
  const A = ingestFile(path.join(REAL, SID, 'subagents', 'agent-a00000000000000a1.jsonl'), 'agent');
  assert.equal(A.prompt, 'Dummy background prompt');
  assert.equal(A.agentCalls[0].step.id, 'toolu_nested');
  assert.equal(A.lastStop, 'tool_use', 'agents never end on end_turn');
});

test('real shapes: tree renders every agent with its final status', () => {
  const fx = realFixture();
  const summary = render(fx, 'summary', ['--select', '0', '--width', '220']);
  assert.match(summary, /Dummy custom title/);
  assert.match(summary, /3 done · 1 failed \/ 4/);
  assert.match(summary, /Dummy nested job/);
  assert.match(summary, /Dummy failing job/);
  const trace = render(fx, 'trace', ['--select', '0']);
  assert.ok(!trace.includes('Dummy compact summary'));
});

test('ctxWindow', () => {
  assert.equal(sy.ctxWindow({ ctx: 150000, model: 'claude-opus-5-5' }), 200000);
  assert.equal(sy.ctxWindow({ ctx: 250000, model: 'claude-opus-5-5' }), 1000000);
});

test('background agent with no notification is done (inferred) only when idle, settled and passed by its parent', () => {
  const now = Date.now();
  const agentT = (ago, pendingTool) => {
    const T = sy.newT('/x/agent-a.jsonl', 'agent');
    T.mtime = now - ago * 1000; T.first = now - 600e3;
    if (pendingTool) T.byTool.set('t', { result: null });
    return T;
  };
  const node = (T, parentLast) => ({ kind: 'agent', T, children: [], parent: { T: { last: parentLast } },
    call: { step: { id: 'L', async: true, result: 'Async agent launched', endTs: now - 500e3 } } });
  const run = (n) => { sy.computeStatus(n); return [n.status, n.inferred]; };
  assert.deepEqual(run(node(agentT(200), now - 100e3)), ['done', true]);
  assert.deepEqual(run(node(agentT(60), now - 100e3)), ['idle', false], 'changed in the last 120s');
  assert.deepEqual(run(node(agentT(200, true), now - 100e3)), ['running', false], 'tool call still waiting');
  assert.deepEqual(run(node(agentT(200), now - 550e3)), ['idle', false], 'parent has not moved past the launch');
  const n = node(agentT(200), now - 100e3); n.call.note = 'error';
  assert.deepEqual(run(n), ['error', false], 'a real notification wins');
});

test('project folders are found by recorded cwd: subfolders and hashed long names', () => {
  const fx = realFixture();
  const sid = '99999999-2222-4333-8444-555555555555';
  const row = (cwd, text) => JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), cwd, sessionId: sid, message: { role: 'user', content: text } }) + '\n';
  const sub = path.join(fx.repo, 'apps', 'web'); fs.mkdirSync(sub, { recursive: true });
  const long = path.join(fx.proj, 'x'.repeat(200) + '-1a2b3c'); fs.mkdirSync(long);
  fs.writeFileSync(path.join(long, sid + '.jsonl'), row(sub, 'Dummy prompt from a subfolder session'));
  const other = path.join(fx.proj, '-elsewhere'); fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'o.jsonl'), row('/elsewhere', 'Dummy prompt from another repo'));
  const out = render(fx, 'summary');
  assert.match(out, /Dummy prompt from a subfolder session/);
  assert.match(out, /Dummy custom title/);
  assert.ok(!out.includes('another repo'));
  assert.match(out, /2 sessions/);
});

// ---------- live files from the in-session pane ----------
test('readLive keeps fresh v1 files and skips stale, other versions and broken JSON', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchyard-live-'));
  const now = Date.now();
  const put = (name, body) => fs.writeFileSync(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body));
  put('fresh.json', { v: 1, sessionId: 'fresh', updatedAt: now - 60e3, pending: [] });
  put('stale.json', { v: 1, sessionId: 'stale', updatedAt: now - 11 * 60e3, pending: [] });
  put('v2.json', { v: 2, sessionId: 'v2', updatedAt: now, pending: [] });
  put('broken.json', '{"v":1,"sessionId":"bro');
  put('fresh.json.tmp', { v: 1, sessionId: 'tmp', updatedAt: now });
  assert.deepEqual([...sy.readLive(dir, now).keys()], ['fresh']);
  assert.equal(sy.readLive(path.join(dir, 'missing'), now).size, 0);
});

test('live agent status beats inferred status, never a notification', () => {
  const now = Date.now();
  const T = sy.newT('/x/agent-a.jsonl', 'agent'); T.mtime = now - 200e3; T.first = now - 600e3;
  const node = (live, note) => ({ kind: 'agent', T, children: [], parent: { T: { last: now - 100e3 } }, liveAgent: live,
    call: { note, step: { id: 'L', async: true, result: 'Async agent launched', endTs: now - 500e3 } } });
  const run = (n) => { sy.computeStatus(n); return [n.status, n.inferred]; };
  assert.deepEqual(run(node({ status: 'running' })), ['running', false]);
  assert.deepEqual(run(node({ status: 'waiting' })), ['waiting', false]);
  assert.deepEqual(run(node({ status: 'failed' })), ['error', false]);
  assert.deepEqual(run(node({ status: 'running' }, 'done')), ['done', false]);
});

test('TUI: pending checks lead the needs-you bar; header shows live cost and limits', () => {
  const fx = realFixture();
  const cache = path.join(fx.proj, '..', 'cache');
  const now = Date.now();
  const write = (d) => { fs.mkdirSync(path.join(cache, 'switchyard', 'live'), { recursive: true }); fs.writeFileSync(path.join(cache, 'switchyard', 'live', SID + '.json'), JSON.stringify(d)); };
  const base = { v: 1, sessionId: SID, cwd: fx.repo, model: 'claude-opus-5-5', effort: null, mode: 'default',
    context: { tokens: 84000, window: 200000, pct: 42, compactions: 1 }, cost: { usd: 3.21 },
    limits: [{ kind: 'five_hour', pct: 37, resetsAt: new Date(now + 7200e3).toISOString() }],
    pending: [{ id: 'toolu_x', tool: 'Bash', summary: 'npm publish --token=••••', since: now - 12e3 }],
    agents: [], turn: { running: true, startedAt: now - 30e3, edits: 0, errors: 0 }, recent: [] };
  write({ ...base, updatedAt: now });
  const out = render(fx, 'summary', ['--select', '0']);
  const bar = out.split('\n')[1];
  assert.match(bar, /^needs you ◆ Bash npm publish --token=•••• waiting 1\ds/);
  assert.ok(bar.indexOf('◆ Bash') < bar.indexOf('✗'), 'pending before failed agents');
  assert.match(out.split('\n')[0], /ctx ████░░░░░░ 42% │ \$3\.21 │ 5h 37% ↻1h59m|ctx ████░░░░░░ 42% │ \$3\.21 │ 5h 37% ↻2h00m/);
  assert.match(out, /waiting on you/);
  write({ ...base, updatedAt: now - 11 * 60e3 });
  const old = render(fx, 'summary', ['--select', '0']);
  assert.ok(!old.includes('◆ Bash'), 'stale live file ignored');
  assert.match(old.split('\n')[0], /\$1\.23 \(transcript\)/, 'falls back to the transcript cost');
});

test('parser worker posts the tree and re-reads a transcript after it changes', async () => {
  const { Worker } = await import('node:worker_threads');
  const fx = realFixture();
  const w = new Worker(SCRIPT, { workerData: { role: 'parser' }, argv: ['--cwd', fx.repo, '--no-ai'],
    env: { ...process.env, SWITCHYARD_PROJECTS: fx.proj, XDG_CACHE_HOME: path.join(fx.proj, '..', 'cache') } });
  const next = () => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('no message')), 8000); w.once('message', (m) => { clearTimeout(t); res(m); }); });
  try {
    const first = await next();
    const root = first.nodes.find((n) => n.kind === 'session');
    assert.equal(root.title, 'Dummy custom title');
    assert.deepEqual(root.ck.length, 3);
    assert.ok(first.ts.some(([f]) => f === root.tf), 'transcript state sent with the tree');
    const file = path.join(fx.proj, sy.slug(fx.repo), SID + '.jsonl');
    fs.appendFileSync(file, JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), cwd: fx.repo, message: { role: 'user', content: 'Dummy follow-up' } }) + '\n');
    let m; do { m = await next(); } while (!m.ts.some(([f, T]) => f === root.tf && T.steps.some((s) => s.text === 'Dummy follow-up')));
    assert.ok(!m.ts.some(([f]) => f.includes('/subagents/')), 'unchanged agent transcripts are not sent again');
  } finally { await w.terminate(); }
});

test('--serve: size and keys in as JSON lines, styled frames out', async () => {
  const { spawn } = await import('node:child_process');
  const fx = realFixture();
  const p = spawn('node', [SCRIPT, '--serve', '--no-ai', '--no-worker', '--cwd', fx.repo],
    { env: { ...process.env, SWITCHYARD_PROJECTS: fx.proj, XDG_CACHE_HOME: path.join(fx.proj, '..', 'cache') } });
  const frames = []; let buf = '';
  p.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const l of parts) frames.push(JSON.parse(l)); });
  const text = (f) => f.lines.map((r) => r.map((x) => x[0]).join(''));
  const until = async (fn) => { for (let i = 0; i < 100; i++) { const f = frames.at(-1); if (f && fn(f)) return f; await new Promise((r) => setTimeout(r, 50)); } assert.fail('no matching frame: ' + JSON.stringify(frames.at(-1) && text(frames.at(-1)).slice(0, 4))); };
  try {
    p.stdin.write('{"size":[100,24]}\n');
    const first = await until((f) => f.lines.length === 24 && text(f)[0].includes('switchyard'));
    assert.equal(text(first)[0].length, 100);
    const orange = first.styles.findIndex((s) => s[0] === '#d77757');
    assert.ok(orange >= 0, 'Claude orange carried as a style');
    p.stdin.write('{"key":"2"}\n');
    await until((f) => /\[2 trace\]/.test(text(f).join('\n')));
    p.stdin.write('{"key":"down"}\n{"key":"1"}\n');
    await until((f) => /Dummy sync job/.test(text(f).slice(3).join('\n')) && /\[1 summary\]/.test(text(f).join('\n')));
    // click a subagent row: its chat (trace) opens; click a tab label: that tab
    const cur = text(frames.at(-1));
    const y = cur.findIndex((l, i) => i > 2 && l.split('│')[0].includes('Dummy failing job'));
    p.stdin.write(JSON.stringify({ click: [6, y] }) + '\n');
    await until((f) => /\[2 trace\]/.test(text(f)[3]) && text(f).some((l) => l.startsWith('▌') && l.includes('Dummy failing job')));
    const tabsRow = text(frames.at(-1))[3];
    p.stdin.write(JSON.stringify({ click: [tabsRow.indexOf('6 timeline') + 1, 3] }) + '\n');
    await until((f) => /\[6 timeline\]/.test(text(f)[3]));
    // hover: a hint for the row under the pointer
    p.stdin.write(JSON.stringify({ hover: [6, y] }) + '\n');
    await until((f) => text(f).at(-1).startsWith('click open the chat of agent "Dummy failing job"'));
    // chat: i opens a line for the selected chat; a short paste keeps its line breaks as ↵; enter sends to the pane
    p.stdin.write('{"key":"i"}\n' + JSON.stringify({ key: '\x1b[200~line one\nline two\x1b[201~' }) + '\n');
    await until((f) => /^message Dummy failing job › line one ↵ line two/.test(text(f).at(-1)));
    const sent = new Promise((res) => p.stdout.on('data', (d) => { const l = String(d).split('\n').find((x) => x.startsWith('{"t":"send"')); if (l) res(JSON.parse(l)); }));
    p.stdin.write('{"key":"return"}\n');
    const m = await sent;
    assert.deepEqual([m.target.agentId, m.target.sessionId, m.text], ['a00000000000000b2', SID, 'line one\nline two']);
  } finally { p.kill(); }
});

test('standalone chat goes to the session inbox', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchyard-inbox-'));
  const out = execFileSync('node', ['-e', `import('${SCRIPT}').then((sy) => console.log(sy.strip(sy.sendChat({ sessionId: 'S1', agentId: 'a9', title: 'Dummy agent' }, 'hello'))))`],
    { env: { ...process.env, XDG_CACHE_HOME: dir }, encoding: 'utf8' });
  assert.match(out, /sent to Dummy agent/);
  const line = JSON.parse(fs.readFileSync(path.join(dir, 'switchyard', 'inbox', 'S1.jsonl'), 'utf8'));
  assert.deepEqual([line.to, line.text], ['a9', 'hello']);
});

test('--serve: the message bar under a chat of its own session asks the pane to compose in the prompt', async () => {
  const { spawn } = await import('node:child_process');
  const fx = realFixture();
  const p = spawn('node', [SCRIPT, '--serve', '--no-ai', '--no-worker', '--cwd', fx.repo, '--session', SID],
    { env: { ...process.env, SWITCHYARD_PROJECTS: fx.proj, XDG_CACHE_HOME: path.join(fx.proj, '..', 'cache') } });
  const out = []; let buf = '';
  p.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const l of parts) out.push(JSON.parse(l)); });
  const text = (f) => f.lines.map((r) => r.map((x) => x[0]).join(''));
  const until = async (fn) => { for (let i = 0; i < 100; i++) { const m = out.find(fn); if (m) return m; await new Promise((r) => setTimeout(r, 50)); } assert.fail('nothing matched'); };
  try {
    p.stdin.write('{"size":[110,26]}\n{"key":"down"}\n{"key":"2"}\n');
    const f = await until((m) => m.t === 'frame' && /\[2 trace\]/.test(text(m)[3]) && text(m).some((l) => l.includes('› message agent "Dummy sync job"')));
    const y = text(f).findIndex((l) => l.includes('› message agent'));
    p.stdin.write(JSON.stringify({ click: [80, y] }) + '\n');
    const c = await until((m) => m.t === 'compose');
    assert.deepEqual([c.target.sessionId, c.target.agentId], [SID, 'a00000000000000s0']);
  } finally { p.kill(); }
});

test('file names: hyperlinks keep widths right, and a click resolves the file it landed on', () => {
  const l = `\x1b]8;;vscode://file/a/b.js\x1b\\b.js\x1b]8;;\x1b\\`;
  assert.equal(sy.vlen('x ' + l), 6);
  assert.equal(sy.strip(sy.fit(l + ' tail', 4)), 'b.j…');
  // inside VS Code's terminal links are file:// (tested below)
  if (process.env.TERM_PROGRAM !== 'vscode' || process.env.SWITCHYARD_EDITOR) assert.equal(sy.editorUrl('/r/x.js', 12), 'vscode://file/r/x.js:12');
  const T = sy.newT('/t.jsonl', 'agent');
  T.files.set('/repo/src/limiter.js', { add: 1, del: 0 });
  const n = { T, wt: { path: '/repo' } };
  const line = ' ⏺ Edit(src/limiter.js) 2s';
  assert.deepEqual(sy.fileAt(line, line.indexOf('limiter') , n), { path: '/repo/src/limiter.js', line: null });
  assert.deepEqual(sy.fileAt('see src/limiter.js:42', 10, n), { path: '/repo/src/limiter.js', line: 42 });
  assert.equal(sy.fileAt(line, 3, n), null, 'not on a file name');
});

test('--serve: a double-click on a file name asks the pane to open it in the editor', async () => {
  const { spawn } = await import('node:child_process');
  const fx = realFixture();
  const p = spawn('node', [SCRIPT, '--serve', '--no-ai', '--no-worker', '--cwd', fx.repo],
    { env: { ...process.env, SWITCHYARD_PROJECTS: fx.proj, XDG_CACHE_HOME: path.join(fx.proj, '..', 'cache'), SWITCHYARD_EDITOR: 'code' } });
  const out = []; let buf = '';
  p.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const l of parts) out.push(JSON.parse(l)); });
  const text = (f) => f.lines.map((r) => r.map((x) => x[0]).join(''));
  const until = async (fn) => { for (let i = 0; i < 100; i++) { const m = [...out].reverse().find(fn); if (m) return m; await new Promise((r) => setTimeout(r, 50)); } assert.fail('nothing matched'); };
  try {
    // the background agent edited src/x.js in its worktree; open its trace and double-click the file name
    p.stdin.write('{"size":[150,30]}\n');
    const f0 = await until((m) => m.t === 'frame' && text(m).some((l) => l.includes('Dummy background job')));
    const row = text(f0).findIndex((l, i) => i > 2 && l.split('│')[0].includes('Dummy background job'));
    p.stdin.write(JSON.stringify({ click: [6, row] }) + '\n');
    const f1 = await until((m) => m.t === 'frame' && text(m).some((l) => l.includes('Edit') && l.includes('x.js')));
    const y = text(f1).findIndex((l) => l.includes('Edit') && l.includes('x.js'));
    p.stdin.write(JSON.stringify({ open: [text(f1)[y].indexOf('x.js') + 1, y] }) + '\n');
    const o = await until((m) => m.t === 'open');
    assert.ok(o.path.endsWith('/.claude/worktrees/agent-a1/src/x.js'), o.path);
    assert.equal(o.editor, 'code');
  } finally { p.kill(); }
});

test('--serve: the chat line edits like Claude Code\'s prompt', async () => {
  const { spawn } = await import('node:child_process');
  const fx = realFixture();
  const p = spawn('node', [SCRIPT, '--serve', '--no-ai', '--no-worker', '--cwd', fx.repo], { env: { ...process.env, SWITCHYARD_PROJECTS: fx.proj, XDG_CACHE_HOME: path.join(fx.proj, '..', 'cache') } });
  const out = []; let buf = '';
  p.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const l of parts) out.push(JSON.parse(l)); });
  const until = async (fn) => { for (let i = 0; i < 100; i++) { const m = [...out].reverse().find(fn); if (m) return m; await new Promise((r) => setTimeout(r, 50)); } assert.fail('nothing matched'); };
  const keys = (...ks) => p.stdin.write(ks.map((k) => JSON.stringify({ key: k })).join('\n') + '\n');
  try {
    p.stdin.write('{"size":[120,30]}\n');
    await until((m) => m.t === 'frame');
    keys('i', ...'first', '\x1b\r', ...'second wrong', '\x17', ...'line\\', 'return', ...'third');
    await new Promise((r) => setTimeout(r, 300));
    keys('return');
    const s = await until((m) => m.t === 'send');
    assert.equal(s.text, 'first\nsecond line\nthird');
  } finally { p.kill(); }
});

test('a message sent to an agent shows in its chat, and its second report replaces the first', () => {
  const A = sy.newT('/x/agent-a1.jsonl', 'agent');
  const t = (s) => new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString();
  sy.ingest(A, { type: 'user', timestamp: t(0), message: { role: 'user', content: 'Dummy first prompt' } });
  sy.ingest(A, { type: 'assistant', timestamp: t(1), message: { id: 'm1', content: [{ type: 'text', text: 'ready' }], stop_reason: 'end_turn' } });
  sy.ingest(A, { type: 'user', isMeta: true, origin: { kind: 'coordinator', plugin: 'switchyard' }, timestamp: t(5), message: { role: 'user', content: 'The coordinator sent a message while you were working: add the k^3 eval' } });
  sy.ingest(A, { type: 'assistant', timestamp: t(9), message: { id: 'm2', content: [{ type: 'text', text: 'Dummy answer to the message.' }], stop_reason: 'end_turn' } });
  assert.deepEqual(A.steps.map((s) => [s.role, s.text]), [['user', 'Dummy first prompt'], ['assistant', 'ready'], ['user', 'add the k^3 eval'], ['assistant', 'Dummy answer to the message.']]);
  assert.equal(A.prompt, 'Dummy first prompt');

  const S = sy.newT('/x/s.jsonl', 'session');
  sy.ingest(S, { type: 'assistant', timestamp: t(0), message: { id: 'a', content: [{ type: 'tool_use', id: 'tu1', name: 'Agent', input: { description: 'Dummy', prompt: 'p', run_in_background: 'true' } }] } });
  sy.ingest(S, { type: 'user', timestamp: t(0), toolUseResult: { isAsync: true, agentId: 'a1' }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Async agent launched' }] } });
  const note = (ts, result) => sy.ingest(S, { type: 'queue-operation', operation: 'enqueue', timestamp: t(ts), content: `<task-notification><task-id>a1</task-id><tool-use-id>tu1</tool-use-id><status>completed</status><summary>Agent "Dummy" completed</summary><result>${result}</result></task-notification>` });
  note(2, 'ready'); note(2, 'ready'); note(10, 'Dummy answer to the message.');
  assert.equal(S.agentCalls[0].noteText, 'Dummy answer to the message.');
  assert.equal(S.steps.filter((s) => s.role === 'note').length, 2, 'the duplicate first report counted once');
});

test('worktree groups: live work first, then the most recent', () => {
  const g = (name, status, mtime) => [{ title: name, status, T: { mtime } }];
  const order = sy.orderGroups([g('old main', 'yours', 100), g('done wt', 'done', 300), g('live wt', 'running', 50), g('recent', 'idle', 200)]).map((x) => x[0].title);
  assert.deepEqual(order, ['live wt', 'done wt', 'recent', 'old main']);
});

test('serve frames carry file links, so the pane can draw them for Cmd+click', () => {
  const l = `a ${sy.link('b.js', '/r/b.js')} c`;
  const f = sy.toRuns([l]);
  const linked = f.lines[0].find(([, id]) => f.styles[id][4]);
  assert.deepEqual([linked[0], f.styles[linked[1]][4]], ['b.js', sy.editorUrl('/r/b.js')]);
  assert.equal(f.lines[0].map(([t]) => t).join(''), 'a b.js c');
});

test("in VS Code's terminal, file links are file:// so Cmd+click opens them in that window", async () => {
  const { execFileSync } = await import('node:child_process');
  const env = { ...process.env, TERM_PROGRAM: 'vscode' }; delete env.SWITCHYARD_EDITOR;
  const url = (e) => execFileSync(process.execPath, ['--input-type=module', '-e', `import('${new URL('../scripts/switchyard.mjs', import.meta.url).pathname}').then(m => console.log(m.editorUrl('/r/x.js')))`], { env: e }).toString().trim();
  assert.equal(url(env), 'file:///r/x.js');
  assert.equal(url({ ...env, SWITCHYARD_EDITOR: 'code' }), 'vscode://file/r/x.js');
});

test("an @file's content the chat box attached is hidden from the person's message in the trace", () => {
  const T = sy.newT('/t.jsonl', 'main');
  sy.ingest(T, { type: 'user', timestamp: '2026-12-10T00:00:00Z', message: { role: 'user', content: 'what is in @notes.txt?\n\n<switchyard-file path="/r/notes.txt">\nhello\n</switchyard-file>\n\n<switchyard-lessons>\n- [worked] x\n</switchyard-lessons>' } });
  assert.equal(T.steps.at(-1).text, 'what is in @notes.txt?');
});

test('a pasted image shows as [Image #n] in the trace, as in Claude Code', () => {
  const T = sy.newT('/t.jsonl', 'main');
  sy.ingest(T, { type: 'user', timestamp: '2026-12-10T00:00:00Z', message: { role: 'user', content: 'what colors?\n\n[Attached image: /s/a.png]\n[Attached image: /s/b.png]' } });
  assert.equal(T.steps.at(-1).text, 'what colors? [Image #1] [Image #2]');
});
