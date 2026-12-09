import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../hooks/live.mjs';
import { redact } from '../scripts/redact.mjs';
import * as sy from '../scripts/switchyard.mjs';

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const run = (evs, s = L.initState('S1', '/repo')) => evs.reduce((st, e, i) => L.reduce(st, { now: T0 + i * 1000, ...e }), s);

test('redact is one module shared by the TUI and the pane', () => {
  assert.equal(sy.redact, redact);
  assert.match(L.summarize('Bash', { command: 'curl -H "Authorization: Bearer abcdefghijklmnop1234" x' }), /Bearer ••••/);
});

test('reducer: permission checks wait, then clear on run or on the call ending', () => {
  let s = run([
    { t: 'turn.start' },
    { t: 'ask', id: 't1', tool: 'Bash', summary: 'npm publish --token=supersecret123' },
    { t: 'ask', id: 't1', tool: 'Bash', summary: 'dup' },
  ]);
  assert.equal(s.pending.length, 1);
  assert.deepEqual(s.pending[0], { id: 't1', tool: 'Bash', summary: 'npm publish --token=••••', since: T0 + 1000 });
  s = L.reduce(s, { t: 'asked', id: 't1', now: T0 + 5000 });
  assert.equal(s.pending.length, 0);
  s = run([{ t: 'ask', id: 't2', tool: 'Write', summary: '/a' }, { t: 'tool.end', id: 't2', tool: 'Write', isError: true }], s);
  assert.equal(s.pending.length, 0, 'a denied call clears its check');
  assert.equal(s.turn.errors, 1);
  assert.equal(s.turn.edits, 0);
  s = L.reduce(s, { t: 'tool.end', id: 't3', tool: 'Edit', isError: false, now: T0 });
  assert.equal(s.turn.edits, 1);
  assert.ok(s.recent.some((l) => l.endsWith('asks: Bash npm publish --token=••••')));
});

test('reducer: agents run, wait on a check, step, and finish', () => {
  let s = run([
    { t: 'spawn', toolUseId: 'tu1', desc: 'Dummy job', type: 'Explore' },
    { t: 'spawned', toolUseId: 'tu1', agentId: 'a1' },
    { t: 'step', agentId: 'a1', ctx: 1200, out: 50 },
    { t: 'step', agentId: 'a1', ctx: 1800, out: 70 },
    { t: 'ask', id: 'c1', tool: 'Bash', summary: 'rm -rf build', agentId: 'a1' },
  ]);
  let a = s.agents[0];
  assert.deepEqual([a.status, a.steps, a.ctx, a.out, a.agentId], ['waiting', 2, 1800, 120, 'a1']);
  s = L.reduce(s, { t: 'asked', id: 'c1', now: T0 });
  assert.equal(s.agents[0].status, 'running');
  s = L.reduce(s, { t: 'report', agentId: 'a1', status: 'failed', now: T0 + 9000 });
  a = s.agents[0];
  assert.deepEqual([a.status, a.endedAt], ['failed', T0 + 9000]);
  s = run([{ t: 'spawn', toolUseId: 'tu2', desc: 'Refused' }, { t: 'spawned', toolUseId: 'tu2', reason: 'denied' }], s);
  assert.equal(s.agents.length, 1, 'a refused spawn is dropped');
});

test('reducer: usage, model and compactions; main-loop only', () => {
  const s = run([
    { t: 'step', model: 'claude-opus-5-5', effort: 'high' },
    { t: 'usage', tokens: 50000, window: 200000, pct: 25, usd: 1.5, limits: [{ kind: 'five_hour', pct: 37, resetsAt: '2026-12-01T12:00:00Z' }] },
    { t: 'compact' },
    { t: 'compact', agentId: 'a1' },
  ]);
  assert.deepEqual([s.model, s.effort, s.context.pct, s.context.compactions, s.cost.usd], ['claude-opus-5-5', 'high', 25, 1, 1.5]);
  const h = L.headline(s, T0);
  assert.deepEqual(h.limits, [{ label: '5h', pct: 37, resets: '2h00m' }]);
  assert.equal(h.usd, '$1.50');
});

test('reducer ignores unknown events and returns the same state', () => {
  const s = L.initState();
  assert.equal(L.reduce(s, { t: 'nope' }), s);
});

test('writer: at most once per 500ms, newest state wins, nothing when unchanged', () => {
  let now = 0; const timers = []; const writes = [];
  const w = L.createWriter({ now: () => now, after: (ms, fn) => timers.push({ at: now + ms, fn }), write: (t) => writes.push(JSON.parse(t)) });
  const advance = (ms) => { now += ms; for (const x of timers.splice(0)) if (x.at <= now) x.fn(); else timers.push(x); };
  const s = (n) => ({ ...L.initState('S'), turn: { running: true, startedAt: 0, edits: n, errors: 0 } });
  w.push(s(1));
  assert.equal(writes.length, 1, 'first write is immediate');
  assert.equal(writes[0].updatedAt, 0);
  w.push(s(2)); w.push(s(3));
  assert.equal(writes.length, 1, 'held inside the window');
  advance(499); assert.equal(writes.length, 1);
  advance(1); assert.equal(writes.length, 2);
  assert.equal(writes[1].turn.edits, 3, 'newest state wins');
  assert.equal(writes[1].updatedAt, 500);
  advance(1000); w.push(s(3));
  assert.equal(writes.length, 2, 'unchanged state is not written');
  w.touch(s(3));
  assert.equal(writes.length, 3, 'heartbeat rewrites');
  assert.equal(writes[2].updatedAt, 1500);
});

test('staleFiles picks live files over 24h old', () => {
  const now = 100 * 3600e3;
  assert.deepEqual(L.staleFiles([
    { name: 'old.json', kind: 'file', mtimeMs: now - 25 * 3600e3 },
    { name: 'new.json', kind: 'file', mtimeMs: now - 3600e3 },
    { name: 'old.json.tmp', kind: 'file', mtimeMs: 0 },
    { name: 'dir.json', kind: 'dir', mtimeMs: 0 },
  ], now), ['old.json']);
});

test('parseWorktrees reads porcelain output', () => {
  assert.deepEqual(L.parseWorktrees('worktree /r\nHEAD abc\nbranch refs/heads/main\n\nworktree /r/.claude/worktrees/x\nHEAD def\nbranch refs/heads/agent/x\n\nworktree /d\nHEAD 123\ndetached\n'),
    [{ path: '/r', branch: 'main' }, { path: '/r/.claude/worktrees/x', branch: 'agent/x' }, { path: '/d', branch: null }]);
});

test('slash typeahead: prefix first, then a part of the name, then anywhere', async () => {
  const { matchCommands } = await import('../hooks/live.mjs');
  const list = ['clear', 'compact', 'caveman:caveman-help', 'switchyard:watch', 'cost', 'context'].map((name) => ({ name }));
  assert.deepEqual(matchCommands(list, '/co').map((c) => c.name), ['cost', 'compact', 'context']);
  assert.deepEqual(matchCommands(list, '/watch').map((c) => c.name), ['switchyard:watch']);
  assert.deepEqual(matchCommands(list, '/help').map((c) => c.name), ['caveman:caveman-help']);
  assert.deepEqual(matchCommands(list, '/zzz'), []);
  assert.equal(matchCommands(list, '/', 3).length, 3);
});
