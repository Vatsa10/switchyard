#!/usr/bin/env node
// switchyard: status line for Claude Code. Reads session JSON on stdin, prints lines.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const E = process.env;
const MAX_AGENTS = +E.SWITCHYARD_MAX_AGENTS || 6;
const c = (n) => (s) => `\x1b[${n}m${s}\x1b[0m`;
const dim = c(2), bold = c(1), red = c(31), green = c(32), yellow = c(33), blue = c(34), mag = c(35), cyan = c(36);

const readStdin = () => { try { return JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { return {}; } };
const sh = (args, cwd) => { try { return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 800, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const fmtK = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);
const fmtDur = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h${Math.floor(s % 3600 / 60)}m`; };
const bar = (pct, w = 12) => {
  const f = Math.round(Math.min(100, pct) / 100 * w);
  const col = pct >= 85 ? red : pct >= 65 ? yellow : green;
  return col('█'.repeat(f)) + dim('░'.repeat(w - f)) + ' ' + col(`${Math.round(pct)}%`);
};

// ---------- transcript parsing ----------
function parseTranscript(p) {
  const out = { agents: new Map(), tools: {}, lastUsage: null, todos: null };
  if (!p || !fs.existsSync(p)) return out;
  let text;
  try {
    // tail last 4MB only: keeps it fast on long sessions
    const st = fs.statSync(p), size = Math.min(st.size, 4 << 20);
    const fd = fs.openSync(p, 'r'), buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, st.size - size); fs.closeSync(fd);
    text = buf.toString('utf8');
  } catch { return out; }
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.isSidechain) continue;
    const ts = Date.parse(e.timestamp) || Date.now();
    const content = e.message?.content;
    if (e.type === 'assistant' && e.message?.usage) out.lastUsage = e.message.usage;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b.type === 'tool_use') {
        out.tools[b.name] = (out.tools[b.name] || 0) + 1;
        if (b.name === 'Task' || b.name === 'Agent') {
          const i = b.input || {};
          out.agents.set(b.id, {
            desc: i.description || i.prompt?.slice(0, 40) || 'agent',
            type: i.subagent_type || 'general-purpose',
            bg: i.run_in_background !== false,
            worktree: i.isolation === 'worktree',
            start: ts, end: null, status: 'running',
          });
        }
        if (b.name === 'TodoWrite' && Array.isArray(b.input?.todos)) out.todos = b.input.todos;
      } else if (b.type === 'tool_result' && out.agents.has(b.tool_use_id)) {
        const a = out.agents.get(b.tool_use_id);
        const txt = JSON.stringify(b.content || '');
        // background launches return immediately with an agent id; keep them running
        if (a.bg && /background|agentId|agent_id|launched/i.test(txt) && !/finished|completed/i.test(txt)) continue;
        a.end = ts; a.status = b.is_error ? 'error' : 'done';
      }
    }
    // async completion notifications for background agents
    const raw = typeof e.message?.content === 'string' ? e.message.content : '';
    if (e.type === 'user' && /task-notification|finished|completed/i.test(raw)) {
      for (const a of out.agents.values())
        if (a.status === 'running' && raw.includes(a.desc)) { a.status = 'done'; a.end = ts; }
    }
  }
  return out;
}

// ---------- worktrees ----------
function worktrees(cwd) {
  const raw = sh(['worktree', 'list', '--porcelain'], cwd);
  if (!raw) return [];
  return raw.split('\n\n').map((blk) => {
    const wt = {};
    for (const l of blk.split('\n')) {
      const [k, ...v] = l.split(' ');
      if (k === 'worktree') wt.path = v.join(' ');
      if (k === 'branch') wt.branch = v.join(' ').replace('refs/heads/', '');
      if (k === 'detached') wt.branch = '(detached)';
    }
    return wt;
  }).filter((w) => w.path);
}

// ---------- render ----------
const d = readStdin();
const cwd = d.workspace?.current_dir || d.cwd || process.cwd();
const T = parseTranscript(d.transcript_path);
const lines = [];

// line 1: model | repo git | cost | duration
const branch = sh(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
const dirty = branch && sh(['status', '--porcelain', '-uno'], cwd) ? '*' : '';
const ab = branch ? sh(['rev-list', '--left-right', '--count', '@{u}...HEAD'], cwd).split(/\s+/) : [];
const sync = ab.length === 2 ? ` ${ab[0] !== '0' ? `↓${ab[0]}` : ''}${ab[1] !== '0' ? `↑${ab[1]}` : ''}` : '';
const cost = d.cost?.total_cost_usd;
const l1 = [cyan(`[${d.model?.display_name || 'claude'}]`), yellow(path.basename(cwd))];
if (branch) l1.push(mag(`git:(${branch}${dirty})`) + dim(sync.trimEnd()));
if (cost != null) l1.push(green(`$${cost.toFixed(2)}`));
if (d.cost?.total_duration_ms) l1.push(dim(fmtDur(d.cost.total_duration_ms)));
if (d.cost?.total_lines_added != null) l1.push(green(`+${d.cost.total_lines_added}`) + red(` -${d.cost.total_lines_removed || 0}`));
lines.push(l1.join(dim(' │ ')));

// line 2: context
const cw = d.context_window || {};
const u = cw.current_usage || T.lastUsage;
const used = cw.used_percentage ?? (u ? ((u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)) / (cw.context_window_size || 200000) * 100 : null);
if (used != null) {
  const tot = u ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : 0;
  lines.push(`Context ${bar(used)}` + (tot ? dim(` ${fmtK(tot)}/${fmtK(cw.context_window_size || 200000)}`) : '') + (used >= 85 ? red(' compact soon') : ''));
}

// line 3: tool counts
if (!E.SWITCHYARD_NO_TOOLS) {
  const top = Object.entries(T.tools).sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (top.length) lines.push(top.map(([k, v]) => `${green('✓')} ${k} ${dim('×' + v)}`).join(dim(' │ ')));
}

// todos
if (T.todos?.length) {
  const done = T.todos.filter((t) => t.status === 'completed').length;
  const cur = T.todos.find((t) => t.status === 'in_progress');
  lines.push(`${blue('▸')} Todos ${bar(done / T.todos.length * 100, 8)} ${dim(`${done}/${T.todos.length}`)}${cur ? ' ' + (cur.activeForm || cur.content) : ''}`);
}

// worktrees
if (!E.SWITCHYARD_NO_WORKTREES) {
  const wts = worktrees(cwd);
  if (wts.length > 1) {
    const extra = wts.slice(1).map((w) => {
      const dt = sh(['status', '--porcelain'], w.path) ? yellow('*') : '';
      return `${w.branch || path.basename(w.path)}${dt}`;
    });
    lines.push(`${mag('⎇')} Worktrees ${bold(wts.length)} ${dim('│')} ${extra.slice(0, 5).join(dim(', '))}${extra.length > 5 ? dim(` +${extra.length - 5}`) : ''}`);
  }
}

// agents
const agents = [...T.agents.values()];
const running = agents.filter((a) => a.status === 'running');
const finished = agents.filter((a) => a.status !== 'running').sort((a, b) => b.end - a.end);
if (agents.length) {
  lines.push(`${cyan('◆')} Agents ${green(running.length + ' running')} ${dim(`· ${finished.length} done · ${agents.length} total`)}`);
  const now = Date.now();
  const show = [...running, ...finished.slice(0, Math.max(0, 2 - running.length))].slice(0, MAX_AGENTS);
  for (const a of show) {
    const icon = a.status === 'running' ? yellow('◐') : a.status === 'error' ? red('✗') : green('✓');
    const t = fmtDur((a.end || now) - a.start);
    lines.push(`  ${icon} ${dim(a.type.padEnd(16).slice(0, 16))} ${a.desc.slice(0, 50)}${a.worktree ? mag(' ⎇') : ''} ${dim(t)}`);
  }
  if (running.length > MAX_AGENTS) lines.push(dim(`  … +${running.length - MAX_AGENTS} more running`));
}

process.stdout.write(lines.join('\n') + '\n');
