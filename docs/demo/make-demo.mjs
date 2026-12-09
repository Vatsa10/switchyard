// Builds a fictional repo with worktrees, a session that fans out to background subagents, and a live file,
// then records real frames of the TUI (`--serve`) and writes docs/switchyard.gif.
// Usage: node docs/demo/make-demo.mjs   (needs Google Chrome and ffmpeg; CHROME=<path> to point at another Chrome)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', '..', 'scripts', 'switchyard.mjs');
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
// ---- interactive page: one recorded frame for every tree row x tab ----
const text = (f) => f.lines.map((r) => r.map((x) => x[0]).join(''));
const grid = {}; const rowOf = [];
for (let i = 0; i < 30; i++) send({ key: 'up' });
await sleep(800);
for (let i = 0; i < 40; i++) {
  for (let v = 1; v <= 6; v++) { send({ key: String(v) }); await sleep(v === 2 ? 450 : 300); grid[`${i}:${v}`] = last; }
  rowOf[i] = text(last).findIndex((l, y) => y > 2 && l.startsWith('▌'));
  const before = JSON.stringify(text(last).slice(3).map((l) => l.slice(0, 40)));
  send({ key: 'down' }); await sleep(400);
  if (JSON.stringify(text(last).slice(3).map((l) => l.slice(0, 40))) === before) break; // last row
}
const nRows = rowOf.length;
p.kill();
const tabsRow = text(grid['0:1'])[3];
const tabs = ['1 summary', '2 trace', '3 diff', '4 merge', '5 graph', '6 timeline'].map((t) => tabsRow.indexOf(t));
const LW = tabsRow.indexOf('│');
fs.writeFileSync(path.join(HERE, '..', 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>switchyard: try the TUI</title>
<style>
body{margin:0;background:#111;color:#ddd;font:15px/1.5 -apple-system,system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;padding:24px}
h1{font-size:18px;font-weight:600;margin:0 0 4px;color:#d77757}p{margin:0 0 14px;color:#aaa;text-align:center}kbd{background:#222;border:1px solid #444;border-radius:4px;padding:0 5px;font-size:13px}
.win{background:#000;border-radius:10px;padding:12px 14px;box-shadow:0 10px 40px #0008;max-width:100%;overflow-x:auto}
.dots span{display:inline-block;width:12px;height:12px;border-radius:6px;margin-right:8px}
pre{margin:10px 0 0;font:14px/18px Menlo,ui-monospace,monospace;color:#f0f0f0;white-space:pre;cursor:pointer;outline:none}
pre span{display:inline-block}a{color:#b1b9f9}
</style>
<h1>✻ switchyard</h1>
<p>A recording of the real TUI on a fictional repo. Click a session or subagent to open its chat, click a tab, or use <kbd>↑</kbd><kbd>↓</kbd> <kbd>j</kbd><kbd>k</kbd> and <kbd>1</kbd>–<kbd>6</kbd>.</p>
<div class="win"><div class="dots"><span style="background:#ff5f57"></span><span style="background:#febc2e"></span><span style="background:#28c840"></span></div><pre id="t" tabindex="0"></pre></div>
<p style="margin-top:14px"><a href="https://github.com/Vatsa10/switchyard">github.com/Vatsa10/switchyard</a></p>
<script>
const G=${JSON.stringify(grid)},ROW=${JSON.stringify(rowOf)},TABS=${JSON.stringify(tabs)},LW=${LW},N=${nRows};
let i=0,v=1;const t=document.getElementById('t');
const esc=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;');
function draw(){const f=G[i+':'+v];t.innerHTML=f.lines.map(r=>r.map(([s,id])=>{const[fg,b,d,inv]=f.styles[id]||[];
const st=(inv?'background:'+(fg||'#f0f0f0')+';color:#000':'color:'+(fg||'#f0f0f0'))+(b?';font-weight:700':'')+(d?';opacity:.6':'')+';width:'+[...s].length+'ch';
return '<span style="'+st+'">'+esc(s)+'</span>'}).join('')).join('\\n')}
function key(k){if(k==='ArrowDown'||k==='j')i=Math.min(N-1,i+1);else if(k==='ArrowUp'||k==='k')i=Math.max(0,i-1);else if(k>='1'&&k<='6')v=+k;else if(k==='Tab')v=v%6+1;else return false;draw();return true}
addEventListener('keydown',e=>{if(key(e.key))e.preventDefault()});
t.addEventListener('click',e=>{const r=t.getBoundingClientRect(),cw=r.width/${COLS},x=Math.floor((e.clientX-r.left)/cw),y=Math.floor((e.clientY-r.top)/18);
if(y===3&&x>LW){for(let k=5;k>=0;k--)if(TABS[k]>=0&&x>=TABS[k]){v=k+1;break}}else if(x<LW){const j=ROW.indexOf(y);if(j>=0){i=j;v=2}}draw()});
const h=new URLSearchParams(location.hash.slice(1));if(h.has('i'))i=Math.min(N-1,+h.get('i'));if(h.has('v'))v=+h.get('v');
draw();t.focus({preventScroll:true});
if(h.has('click')){const[cx,cy]=h.get('click').split(',').map(Number),r=t.getBoundingClientRect();t.dispatchEvent(new MouseEvent('click',{clientX:r.left+(cx+.5)*r.width/${COLS},clientY:r.top+cy*18+9,bubbles:true}))}
</script></html>
`);
fs.rmSync(base, { recursive: true, force: true });

// ---- image: each frame as HTML, screenshotted by headless Chrome, joined into a GIF by ffmpeg ----
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT_GIF = path.join(HERE, '..', 'switchyard.gif');
const shots = fs.mkdtempSync(path.join(os.tmpdir(), 'switchyard-shots-'));
const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const PX = { w: 1320, h: ROWS * 18 + 84 };
frames.forEach((f, i) => {
  const lines = f.lines.map((runs) => runs.map(([text, id]) => {
    const [fg, bold, dim, inv] = f.styles[id] || [];
    const st = [inv ? `background:${fg || '#f0f0f0'};color:#000` : `color:${fg || '#f0f0f0'}`, bold && 'font-weight:700', dim && 'opacity:.6'].filter(Boolean).join(';');
    // fixed width per run: a glyph wider than a cell (⎇ ✓ ◷) never shifts the columns after it
    return `<span style="${st};display:inline-block;width:${[...text].length}ch;overflow:visible">${esc(text)}</span>`;
  }).join('')).join('\n');
  fs.writeFileSync(path.join(shots, `f${i}.html`), `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:#1b1b1b}.win{margin:0;background:#000;border-radius:10px;padding:12px 14px;width:${PX.w - 28}px;height:${PX.h - 24}px;box-sizing:border-box}
.dots span{display:inline-block;width:12px;height:12px;border-radius:6px;margin-right:8px}
pre{margin:10px 0 0;font:14px/18px Menlo,monospace;color:#f0f0f0;white-space:pre;overflow:hidden}</style>
<div class="win"><div class="dots"><span style="background:#ff5f57"></span><span style="background:#febc2e"></span><span style="background:#28c840"></span></div><pre>${lines}</pre></div>`);
  execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2', `--window-size=${PX.w - 28},${PX.h - 24}`,
    `--screenshot=${path.join(shots, `f${i}.png`)}`, 'file://' + path.join(shots, `f${i}.html`)], { stdio: 'ignore', timeout: 60000 });
});
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '1/2.6', '-i', path.join(shots, 'f%d.png'),
  '-vf', 'scale=iw/1.5:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none', '-loop', '0', OUT_GIF]);
fs.copyFileSync(path.join(shots, 'f0.png'), path.join(shots, 'first.png'));
console.log(`wrote ${OUT_GIF}: ${frames.length} frames, ${(fs.statSync(OUT_GIF).size / 1024).toFixed(0)} KB; frames in ${shots}`);
