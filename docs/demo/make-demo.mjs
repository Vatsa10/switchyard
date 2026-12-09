// Builds a fictional repo with worktrees, a session that fans out to background subagents, and a live file,
// then records real frames of the TUI (`--serve`) and writes docs/switchyard.svg, an animated screenshot.
// Usage: node docs/demo/make-demo.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', '..', 'scripts', 'switchyard.mjs');
const OUT = path.join(HERE, '..', 'switchyard.svg');
const COLS = 150, ROWS = 26;

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'switchyard-demo-')));
const repo = path.join(base, 'acme-api'), proj = path.join(base, 'projects'), cache = path.join(base, 'cache');
const git = (args, cwd = repo) => execFileSync('git', ['-c', 'user.email=demo@example.com', '-c', 'user.name=demo', ...args], { cwd, stdio: 'ignore' });
fs.mkdirSync(repo, { recursive: true });
git(['init', '-q', '-b', 'main']);
fs.writeFileSync(path.join(repo, 'server.js'), 'export const app = {};\n');
git(['add', '.']); git(['commit', '-qm', 'init']);
const wt = (name) => path.join(repo, '.claude', 'worktrees', name);
for (const name of ['rate-limit-core', 'redis-store', 'load-test']) git(['worktree', 'add', '-q', wt(name), '-b', `worktree-${name}`]);
fs.writeFileSync(path.join(wt('redis-store'), 'store.js'), 'export const store = {};\n');
git(['add', '.'], wt('redis-store')); git(['commit', '-qm', 'Redis store adapter'], wt('redis-store'));
fs.appendFileSync(path.join(wt('redis-store'), 'store.js'), '// ttl\n');
git(['commit', '-qam', 'TTL per key'], wt('redis-store'));
fs.writeFileSync(path.join(wt('rate-limit-core'), 'limiter.js'), 'export function limiter() {}\n'); // uncommitted: still working

const SID = '7a1c0e52-0b6e-4c55-9d3a-2f6c1b9e4d10';
const now = Date.now();
const t = (secAgo) => new Date(now - secAgo * 1000).toISOString();
let u = 0;
const row = (extra, cwd = repo) => ({ uuid: 'u' + ++u, sessionId: SID, cwd, version: '2.1.340', isSidechain: false, ...extra });
const asst = (ago, content, stop = 'tool_use', cwd) => row({ type: 'assistant', timestamp: t(ago), message: { id: 'm' + u, model: 'claude-opus-5-5', content, stop_reason: stop,
  usage: { input_tokens: 3, cache_read_input_tokens: 61000 + u * 900, cache_creation_input_tokens: 1200, output_tokens: 400 } } }, cwd);
const result = (ago, id, text, tur = {}, cwd, isError = false) => row({ type: 'user', timestamp: t(ago), toolUseResult: tur,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], ...(isError && { is_error: true }) }] } }, cwd);
const tool = (id, name, input) => ({ type: 'tool_use', id, name, input });
const launch = (aid) => `Async agent launched successfully.\nagentId: ${aid}\nThe agent is working in the background.`;
const note = (aid, tuid, status, summary, extra = '') => `<task-notification>\n<task-id>${aid}</task-id>\n<tool-use-id>${tuid}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>${extra}\n</task-notification>`;
const AG = [
  ['a01', 'tu_map', 'Map the request pipeline', 'Explore', null],
  ['a02', 'tu_core', 'Token bucket middleware', 'general-purpose', 'rate-limit-core'],
  ['a03', 'tu_redis', 'Redis store adapter', 'general-purpose', 'redis-store'],
  ['a04', 'tu_load', 'Load test with k6', 'general-purpose', 'load-test'],
  ['a05', 'tu_docs', 'Docs and changelog', 'general-purpose', null],
  ['a06', 'tu_sec', 'Security review of limiter', 'general-purpose', null],
];
const prompt = (d) => `${d}: see the plan in docs/rate-limits.md and keep changes small.`;
const rows = [
  { type: 'custom-title', customTitle: 'Ship rate limiting for the public API', sessionId: SID },
  row({ type: 'user', timestamp: t(900), message: { role: 'user', content: 'Add per-key rate limiting to the public API. Split it across agents in worktrees and keep main green.' } }),
  asst(890, [{ type: 'text', text: 'Plan: map the pipeline, then build the limiter, store, load test, docs and a security review in parallel.' },
    tool('tc1', 'TaskCreate', { subject: 'Map the request pipeline', description: 'x' }), tool('tc2', 'TaskCreate', { subject: 'Build limiter and store', description: 'x' }),
    tool('tc3', 'TaskCreate', { subject: 'Load test and docs', description: 'x' }), tool('tc4', 'TaskCreate', { subject: 'Security review and merge', description: 'x' })]),
  ...[1, 2, 3, 4].map((i) => result(889, 'tc' + i, `Task #${i} created successfully`, { task: { id: String(i) } })),
  asst(880, [tool('tu1', 'TaskUpdate', { taskId: '1', status: 'completed' }), tool('tu2', 'TaskUpdate', { taskId: '2', status: 'in_progress' })]),
  result(879, 'tu1', 'ok'), result(879, 'tu2', 'ok'),
  asst(870, [tool('tu_map', 'Agent', { description: AG[0][2], subagent_type: 'Explore', prompt: prompt(AG[0][2]) })]),
  result(780, 'tu_map', 'Requests pass auth, then router, then handlers; the limiter belongs after auth.', { status: 'completed', agentId: 'a01' }),
  asst(770, AG.slice(1).map(([, tuid, d, type, w]) => tool(tuid, 'Agent', { description: d, subagent_type: type, prompt: prompt(d), run_in_background: 'true', ...(w && { isolation: 'worktree' }) }))),
  ...AG.slice(1).map(([aid, tuid]) => result(769, tuid, launch(aid), { isAsync: true, agentId: aid })),
  asst(760, [tool('e1', 'Edit', { file_path: repo + '/server.js', old_string: 'export const app = {};', new_string: 'import { limiter } from "./limiter.js";\nexport const app = {};\napp.use(limiter());' })]),
  result(758, 'e1', 'The file has been updated.'),
  asst(700, [tool('b1', 'Bash', { command: 'npm test', description: 'Run unit tests' })]),
  result(650, 'b1', '42 passed, 0 failed'),
  { type: 'queue-operation', operation: 'enqueue', timestamp: t(400), sessionId: SID, content: note('a03', 'tu_redis', 'completed', 'Agent "Redis store adapter" completed', `\n<result>Store adapter with per-key TTL, 2 commits, tests pass.</result>\n<worktree><worktreePath>${wt('redis-store')}</worktreePath><worktreeBranch>worktree-redis-store</worktreeBranch></worktree>`) },
  { type: 'queue-operation', operation: 'enqueue', timestamp: t(300), sessionId: SID, content: note('a04', 'tu_load', 'failed', 'Agent "Load test with k6" failed: k6 is not installed') },
  asst(120, [tool('b2', 'Bash', { command: 'git push origin worktree-redis-store', description: 'Push the store branch' })]),
  { type: 'cost-state', sessionId: SID, totalCostUSD: 4.87 },
];
const dir = path.join(proj, repo.replace(/[^a-zA-Z0-9]/g, '-'));
const sub = path.join(dir, SID, 'subagents');
fs.mkdirSync(sub, { recursive: true });
const w = (f, list) => fs.writeFileSync(f, list.map((r) => JSON.stringify(r)).join('\n') + '\n');
w(path.join(dir, SID + '.jsonl'), rows);
const agentFile = (aid, tuid, d, cwd, steps) => {
  w(path.join(sub, `agent-${aid}.jsonl`), [row({ type: 'user', isSidechain: true, agentId: aid, timestamp: t(steps[0]), message: { role: 'user', content: prompt(d) } }, cwd), ...steps.slice(1)]);
  fs.writeFileSync(path.join(sub, `agent-${aid}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: d, toolUseId: tuid }));
};
agentFile('a01', 'tu_map', AG[0][2], repo, [869, asst(860, [tool('r1', 'Grep', { pattern: 'app.use' })], 'tool_use', repo), result(850, 'r1', 'server.js:3')]);
agentFile('a02', 'tu_core', AG[1][2], wt('rate-limit-core'), [768,
  asst(600, [tool('c1', 'Write', { file_path: wt('rate-limit-core') + '/limiter.js', content: 'export function limiter() {\n  // token bucket\n}\n' })], 'tool_use', wt('rate-limit-core')),
  result(598, 'c1', 'File created.', {}, wt('rate-limit-core')),
  asst(5, [tool('c2', 'Bash', { command: 'npm test -- limiter', description: 'Run limiter tests' })], 'tool_use', wt('rate-limit-core'))]);
agentFile('a03', 'tu_redis', AG[2][2], wt('redis-store'), [768, asst(500, [tool('s1', 'Write', { file_path: wt('redis-store') + '/store.js', content: 'export const store = {};\n' })], 'tool_use', wt('redis-store')), result(499, 's1', 'ok', {}, wt('redis-store'))]);
agentFile('a04', 'tu_load', AG[3][2], wt('load-test'), [768, asst(320, [tool('l1', 'Bash', { command: 'k6 run load.js' })], 'tool_use', wt('load-test')), result(310, 'l1', 'k6: command not found', {}, wt('load-test'), true)]);
agentFile('a05', 'tu_docs', AG[4][2], repo, [768, asst(200, [tool('n1', 'Agent', { description: 'Check examples compile', subagent_type: 'general-purpose', prompt: 'Compile every code example in docs/.', run_in_background: 'true' })], 'tool_use', repo),
  result(199, 'n1', launch('a07'), { isAsync: true, agentId: 'a07' }), asst(8, [tool('n2', 'Edit', { file_path: repo + '/CHANGELOG.md', old_string: '# Changelog', new_string: '# Changelog\n\n- Per-key rate limits' })], 'tool_use', repo)]);
agentFile('a06', 'tu_sec', AG[5][2], repo, [768, asst(40, [tool('x1', 'Bash', { command: 'npm audit --omit=dev' })], 'tool_use', repo)]);
agentFile('a07', 'n1', 'Check examples compile', repo, [198, asst(3, [tool('k1', 'Bash', { command: 'node docs/examples/check.mjs' })], 'tool_use', repo)]);

fs.mkdirSync(path.join(cache, 'switchyard', 'live'), { recursive: true });
fs.writeFileSync(path.join(cache, 'switchyard', 'live', SID + '.json'), JSON.stringify({
  v: 1, sessionId: SID, cwd: repo, updatedAt: now, model: 'claude-opus-5-5', effort: 'high', mode: 'default',
  context: { tokens: 84000, window: 200000, pct: 42, compactions: 0 }, cost: { usd: 4.87 },
  limits: [{ kind: 'five_hour', pct: 37, resetsAt: new Date(now + 2 * 3600e3 + 600e3).toISOString() }, { kind: 'seven_day', pct: 16, resetsAt: new Date(now + 4 * 86400e3).toISOString() }],
  pending: [{ id: 'b2', tool: 'Bash', summary: 'git push origin worktree-redis-store', since: now - 42e3 },
    { id: 'x1', tool: 'Bash', summary: 'npm audit --omit=dev', since: now - 31e3, agentId: 'a06' }],
  agents: [{ toolUseId: 'tu_sec', agentId: 'a06', desc: AG[5][2], type: 'general-purpose', status: 'waiting', startedAt: now - 768e3, ctx: 48000, out: 2100, steps: 9 }],
  turn: { running: true, startedAt: now - 900e3, edits: 1, errors: 0 }, recent: [],
}));

// ---- record frames ----
const p = spawn('node', [SCRIPT, '--serve', '--no-ai', '--no-worker', '--cwd', repo], { env: { ...process.env, SWITCHYARD_PROJECTS: proj, XDG_CACHE_HOME: cache } });
let last = null, buf = '';
p.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const l of parts) if (l) last = JSON.parse(l); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (m) => p.stdin.write(JSON.stringify(m) + '\n');
const frames = [];
send({ size: [COLS, ROWS] });
await sleep(1500);
const snap = async (ms = 1200) => { await sleep(ms); frames.push(last); };
send({ key: 'down' }); send({ key: 'down' }); await snap();   // running agent in its worktree
await snap(1000);                                             // spinner moves
send({ key: '2' }); await snap();                              // its trace
send({ key: 'up' }); send({ key: 'up' }); send({ key: '6' }); await snap(); // timeline of the fan-out
send({ key: '4' }); await snap();                              // merge
p.kill();
fs.rmSync(base, { recursive: true, force: true });

// ---- SVG ----
const CW = 8.4, LH = 17, PAD = 14, W = Math.ceil(COLS * CW + PAD * 2), H = ROWS * LH + PAD * 2 + 26;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const SHOW = 2.6, total = SHOW * frames.length;
const frameSvg = (f, i) => {
  const out = [];
  f.lines.forEach((runs, y) => {
    let x = 0; const spans = [];
    for (const [text, id] of runs) {
      const [fg, bold, dim, inv] = f.styles[id] || [];
      const n = [...text].length;
      if (inv) out.push(`<rect x="${(PAD + x * CW).toFixed(1)}" y="${PAD + 26 + y * LH}" width="${(n * CW).toFixed(1)}" height="${LH}" fill="${fg || '#f0f0f0'}"/>`);
      const fill = inv ? '#000' : fg || '#f0f0f0';
      const attrs = `fill="${fill}"${bold ? ' font-weight="700"' : ''}${dim ? ' opacity="0.6"' : ''}`;
      // one tspan per word at its exact cell: spaces never collapse, and only letter spacing is adjusted, never glyph size
      let cx = x;
      for (const tok of text.split(/( +)/)) {
        const k = [...tok].length;
        if (k && tok[0] !== ' ') spans.push(`<tspan x="${(PAD + cx * CW).toFixed(1)}" textLength="${(k * CW).toFixed(1)}" lengthAdjust="spacing" ${attrs}>${esc(tok)}</tspan>`);
        cx += k;
      }
      x += n;
    }
    out.push(`<text y="${PAD + 26 + y * LH + 13}">${spans.join('')}</text>`);
  });
  return `<g class="f" style="animation-delay:${(i * SHOW).toFixed(1)}s">${out.join('')}</g>`;
};
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="14" xml:space="preserve">
<style>.f{opacity:0;animation:show ${total}s infinite steps(1)}@keyframes show{0%{opacity:1}${(100 / frames.length).toFixed(3)}%{opacity:0}100%{opacity:0}}</style>
<rect width="100%" height="100%" rx="10" fill="#000"/>
<circle cx="${PAD + 6}" cy="${PAD + 4}" r="6" fill="#ff5f57"/><circle cx="${PAD + 26}" cy="${PAD + 4}" r="6" fill="#febc2e"/><circle cx="${PAD + 46}" cy="${PAD + 4}" r="6" fill="#28c840"/>
${frames.map(frameSvg).join('\n')}
</svg>
`;
fs.writeFileSync(OUT, svg);
console.log(`wrote ${OUT}: ${frames.length} frames, ${(svg.length / 1024).toFixed(0)} KB`);
