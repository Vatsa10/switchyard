import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../hooks/learn.mjs';

const meta = { sessionId: 'S1', now: Date.UTC(2026, 11, 10) };
const tool = (t, summary, isError = false, agentId) => ({ tool: t, summary, isError, ...(agentId && { agentId }) });
const turn = (prompt, tools = [], answer = '') => ({ ...tools.reduce(L.addTool, L.newTurn(prompt)), answer });
const pt = (o = {}) => ({ errors: 0, redirects: 0, retries: 0, testsPass: 0, testsFail: 0, ...o });
const kept = (text, ts, o = {}) => ({ id: text, ts, sessionId: 'S1', kind: 'worked', text, status: 'kept', ...o });

test('newTurn and addTool: redirect flag, tools appended, tests counted', () => {
  const s0 = L.newTurn('no, use pnpm instead');
  assert.deepEqual(s0, { prompt: 'no, use pnpm instead', tools: [], answer: '', redirect: true, tests: { pass: 0, fail: 0 } });
  const s = turn('go', [tool('Bash', 'npm test', true), tool('Read', 'a.js'), tool('Bash', 'npm test')]);
  assert.equal(s.tools.length, 3);
  assert.deepEqual(s.tests, { pass: 1, fail: 1 });
  assert.equal(s0.tools.length, 0, 'addTool does not mutate');
});

test('isRedirect', () => {
  for (const p of ['no, use X instead', "don't do that", "that's wrong", 'stop', 'why did you delete it']) assert.ok(L.isRedirect(p), p);
  for (const p of ['now add tests', 'I know the parser is slow', 'know what, add a flag', '']) assert.equal(L.isRedirect(p), false, p);
});

test('isTestCommand', () => {
  for (const c of ['npm test', 'node --test tests/', 'pytest -q', 'go test ./...', 'cargo test', 'npx vitest run', 'jest', 'pnpm run test'])
    assert.ok(L.isTestCommand(c), c);
  for (const c of ['cat test.txt', 'ls tests', '']) assert.equal(L.isTestCommand(c), false, c);
});

test('retries count reruns of a call that errored', () => {
  assert.equal(L.retries([tool('Bash', 'a', true), tool('Bash', 'a', true), tool('Bash', 'a'), tool('Bash', 'b'), tool('Bash', 'b')]), 2);
  assert.equal(L.retries([]), 0);
});

test('pointOf and isTrivial', () => {
  const s = turn('stop', [tool('Bash', 'x', true), tool('Bash', 'x'), tool('Bash', 'npm test', true)]);
  assert.deepEqual(L.pointOf(s), { errors: 2, redirects: 1, retries: 1, testsPass: 0, testsFail: 1 });
  assert.ok(L.isTrivial(L.newTurn('explain this')));
  assert.equal(L.isTrivial(L.newTurn('no, wrong file')), false);
  assert.equal(L.isTrivial(turn('go', [tool('Read', 'a')])), false);
});

test('trendOf: null under 4 points; -1 means fewer (better)', () => {
  assert.equal(L.trendOf([pt(), pt(), pt()]), null);
  assert.equal(L.trendOf([]), null);
  const worse = [pt(), pt(), pt(), pt({ errors: 2 }), pt({ errors: 1 }), pt({ errors: 1 })];
  const better = [pt({ errors: 3, redirects: 1, retries: 2, testsPass: 1, testsFail: 3 }), pt(), pt({ testsPass: 4 }), pt({ testsPass: 4 })];
  const w = L.trendOf(worse);
  assert.equal(w.turns, 6);
  assert.deepEqual(w.dir, { errors: 1, redirects: 0, retries: 0, tests: 0 });
  assert.deepEqual(w.recent, pt({ errors: 4 }));
  const b = L.trendOf(better);
  assert.deepEqual(b.dir, { errors: -1, redirects: -1, retries: -1, tests: -1 });
  const failing = L.trendOf([pt({ testsPass: 5 }), pt({ testsFail: 1, testsPass: 1 }), pt(), pt()]);
  assert.equal(failing.dir.tests, 1, 'more failures is +1');
});

test('digest: sections, tool marks, agent tag, stays within maxChars keeping prompt start and answer end', () => {
  const d = L.digest(turn('fix the parser', [tool('Bash', 'npm test', true), tool('Edit', 'src/p.js', false, 'a1')], 'Done: parser fixed.'));
  assert.equal(d, 'USER:\nfix the parser\n\nTOOLS:\n✗ Bash npm test\n✓ Edit src/p.js [agent a1]\n\nANSWER:\nDone: parser fixed.');
  const big = turn('START' + 'p'.repeat(5000), Array.from({ length: 200 }, (_, i) => tool('Bash', `cmd ${i} ` + 'x'.repeat(100))), 'a'.repeat(9000) + 'THE END');
  const b = L.digest(big, 2000);
  assert.ok(b.length <= 2000, String(b.length));
  assert.ok(b.startsWith('USER:\nSTART'));
  assert.ok(b.endsWith('THE END'));
  assert.match(b, /… \d+ more/);
  assert.match(L.digest(L.newTurn('hi')), /TOOLS:\n\(none\)/);
});

test('LESSON_PROMPT names every kind and asks for a JSON array only', () => {
  for (const k of ['worked', 'failed', 'redirect', 'decision', 'open']) assert.ok(L.LESSON_PROMPT.includes(k), k);
  assert.match(L.LESSON_PROMPT, /ONLY a JSON array/);
  assert.match(L.LESSON_PROMPT, /\[\]/);
});

test('parseLessons: fences, prose, bad JSON, unknown kinds, empty text, cap of 5', () => {
  const fenced = '```json\n[{"kind":"worked","text":"Use pnpm","evidence":"pnpm i ✓"}]\n```';
  const [l] = L.parseLessons(fenced, meta);
  assert.equal(l.kind, 'worked');
  assert.equal(l.text, 'Use pnpm');
  assert.equal(l.evidence, 'pnpm i ✓');
  assert.equal(l.status, 'pending');
  assert.equal(l.sessionId, 'S1');
  assert.equal(l.ts, meta.now);
  assert.match(l.id, /^[a-z0-9]+-0-[a-z0-9]+$/);
  assert.equal(L.parseLessons('Here you go: [{"kind":"open","text":"CI is red"}] hope that helps', meta).length, 1);
  assert.deepEqual(L.parseLessons('[{"kind":"worked",', meta), []);
  assert.deepEqual(L.parseLessons('nothing here', meta), []);
  assert.deepEqual(L.parseLessons('[]', meta), []);
  assert.deepEqual(L.parseLessons('{"kind":"worked","text":"x"}', meta), []);
  const mixed = JSON.stringify([{ kind: 'tip', text: 'x' }, { kind: 'worked', text: '  ' }, { kind: 'failed' }, null, { kind: 'decision', text: 'Keep JSONL' }]);
  assert.deepEqual(L.parseLessons(mixed, meta).map((x) => x.text), ['Keep JSONL']);
  const seven = JSON.stringify(Array.from({ length: 7 }, (_, i) => ({ kind: 'open', text: `t${i}` })));
  const five = L.parseLessons(seven, meta);
  assert.equal(five.length, 5);
  assert.equal(new Set(five.map((x) => x.id)).size, 5, 'ids are unique');
});

test('heuristicLessons: worked after failures, failed twice, redirect, open tests', () => {
  const s = turn('no, use node --test instead of jest', [
    tool('Bash', 'npm run build', true), tool('Bash', 'npm run build', true), tool('Bash', 'npm run build'),
    tool('Bash', 'make lint', true), tool('Bash', 'make lint', true),
    tool('Read', 'a.js'),
    tool('Bash', 'node --test tests/', true),
  ]);
  const out = L.heuristicLessons(s, meta);
  assert.deepEqual(out.map((l) => [l.kind, l.text]), [
    ['worked', 'Bash npm run build worked after 2 failed tries'],
    ['failed', 'Bash make lint failed 2 times and never succeeded'],
    ['redirect', 'User redirected: "no, use node --test instead of jest"'],
    ['open', 'Tests still failing at the end of the turn: node --test tests/'],
  ]);
  assert.ok(out.every((l) => l.status === 'pending' && l.sessionId === 'S1'));
  assert.deepEqual(L.heuristicLessons(turn('go', [tool('Bash', 'npm test', true), tool('Bash', 'npm test')]), meta).map((l) => l.kind), ['worked'], 'a later pass closes the tests');
  assert.equal(L.heuristicLessons(L.newTurn('stop ' + 'x'.repeat(300)), meta)[0].text.length, 'User redirected: ""'.length + 160);
  assert.deepEqual(L.heuristicLessons(turn('go', [tool('Read', 'a')]), meta), []);
});

test('mergeLessons dedupes by normalized text and keeps the existing status and order', () => {
  const have = [kept('Use pnpm, not npm.', 1)];
  const incoming = [
    { ...kept('  use PNPM,  not npm!! ', 2), status: 'pending' },
    { ...kept('Keep JSONL', 3), status: 'pending' },
    { ...kept('keep jsonl.', 4), status: 'pending' },
  ];
  const out = L.mergeLessons(have, incoming);
  assert.deepEqual(out.map((l) => [l.text, l.status]), [['Use pnpm, not npm.', 'kept'], ['Keep JSONL', 'pending']]);
  assert.deepEqual(L.mergeLessons([], []), []);
});

test('todosFrom: TodoWrite, TaskCreate, TaskUpdate, odd input', () => {
  let t = L.todosFrom('TodoWrite', { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }, { status: 'pending' }] }, []);
  assert.deepEqual(t, [{ text: 'a', done: true }, { text: 'b', done: false }]);
  assert.equal(L.todosFrom('TodoWrite', { todos: 'nope' }, t), t);
  t = L.todosFrom('TaskCreate', { subject: 'c' }, t);
  t = L.todosFrom('TaskCreate', { description: 'd' }, t);
  assert.deepEqual(t.slice(2), [{ text: 'c', done: false }, { text: 'd', done: false }]);
  assert.equal(L.todosFrom('TaskCreate', {}, t), t);
  t = L.todosFrom('TaskUpdate', { taskId: '3', status: 'completed' }, t);
  assert.deepEqual(t[2], { text: 'c', done: true });
  t = L.todosFrom('TaskUpdate', { subject: 'd', status: 'completed' }, t);
  assert.deepEqual(t[3], { text: 'd', done: true });
  assert.equal(L.todosFrom('TaskUpdate', { taskId: '99', status: 'completed' }, t), t);
  assert.equal(L.todosFrom('TaskUpdate', { taskId: '1' }, t), t);
  for (const [name, input, prev] of [['TodoWrite', null, undefined], ['TaskUpdate', 42, null], ['TaskCreate', undefined, undefined], ['Read', {}, []]])
    assert.doesNotThrow(() => L.todosFrom(name, input, prev));
  assert.deepEqual(L.todosFrom('TaskCreate', null, null), []);
});

test('feedText: only kept, oldest first, full text, capped at the most recent', () => {
  assert.equal(L.feedText([]), '');
  assert.equal(L.feedText([{ ...kept('x', 1), status: 'pending' }]), '');
  const long = 'y'.repeat(500);
  const text = L.feedText([kept(long, 3, { kind: 'failed' }), kept('first', 1), { ...kept('dropped', 2), status: 'dropped' }]);
  assert.equal(text, `Lessons from earlier work in this project (switchyard; kept by the user):\n- [worked] first\n- [failed] ${long}`);
  const many = Array.from({ length: 40 }, (_, i) => kept(`l${i}`, i));
  const lines = L.feedText(many).split('\n');
  assert.equal(lines.length, 31);
  assert.equal(lines[1], '- [worked] l10');
  assert.equal(L.feedText(many, 2).split('\n').length, 3);
});

test('toJsonl and fromJsonl round-trip; broken lines are skipped', () => {
  const ls = [kept('a', 1), { ...kept('b', 2), status: 'pending', evidence: 'e', fedAt: 5 }];
  const text = L.toJsonl(ls);
  assert.deepEqual(L.fromJsonl(text), ls);
  assert.equal(L.toJsonl([]), '');
  assert.deepEqual(L.fromJsonl(text + '{"id":"c","text":"tor\n' + '{"x":1}\n\n'), ls);
  assert.deepEqual(L.fromJsonl(''), []);
});

test('mergeStore: a decision on disk beats our pending, later fedAt wins, disk-only lessons are added', () => {
  const mine = [kept('a', 1, { status: 'pending' }), kept('b', 2, { fedAt: 5 }), kept('c', 3, { status: 'dropped' })];
  const disk = [kept('a', 1), kept('b', 2, { fedAt: 9 }), kept('c', 3, { status: 'pending' }), kept('d', 4, { status: 'pending' })];
  const out = L.mergeStore(mine, disk);
  assert.deepEqual(out.map((l) => [l.id, l.status, l.fedAt]), [['a', 'kept', undefined], ['b', 'kept', 9], ['c', 'dropped', undefined], ['d', 'pending', undefined]]);
  assert.deepEqual(L.mergeStore(mine, []), mine);
});
