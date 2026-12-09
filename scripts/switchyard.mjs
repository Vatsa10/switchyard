#!/usr/bin/env node
// switchyard watch: interactive TUI for Claude Code sessions, subagents and worktrees.
// Read-only over ~/.claude/projects transcripts. No dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { redact, MASK } from './redact.mjs';

// ---------------- config ----------------
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const flag = (k) => argv.includes(k);
const HOME = os.homedir();
const PROJ = process.env.SWITCHYARD_PROJECTS || path.join(HOME, '.claude', 'projects');
const CACHE = path.join(process.env.XDG_CACHE_HOME || path.join(HOME, '.cache'), 'switchyard');
const LIVE_DIR = path.join(CACHE, 'live'); // written by the in-session pane (hooks/), one file per session
const LIVE_MAX_AGE = 10 * 60e3;
const AI = process.env.SWITCHYARD_AI !== '0' && !flag('--no-ai');
const MODEL = process.env.SWITCHYARD_MODEL || 'claude-haiku-5-5';
const SINCE_H = +(opt('--since', process.env.SWITCHYARD_SINCE_HOURS || 24));
const ROOT = path.resolve(opt('--cwd', process.cwd()));
const ONCE = flag('--once');
// --serve: no terminal. Reads key and size messages as JSON lines on stdin and writes frames as JSON lines on
// stdout, for the full-window pane the plugin's mod draws inside Claude Code.
const SERVE = flag('--serve');
const serveSize = { W: 120, H: 40 };
const OWN_SESSION = opt('--session', null); // --serve: the Claude Code session the pane runs in
try { fs.mkdirSync(CACHE, { recursive: true }); } catch {}

// ---------------- colours (Claude Code CLI palette) ----------------
const fg = (r, g, b) => (s) => `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m`;
const O = fg(215, 119, 87), G = fg(78, 186, 101), R = fg(255, 107, 128), Y = fg(255, 193, 7);
const P = fg(177, 185, 249), D = fg(138, 138, 138), Wh = fg(240, 240, 240), B = fg(122, 180, 232);
const bold = (s) => `\x1b[1m${s}\x1b[22m`;
const selBg = (s) => `\x1b[48;2;42;26;20m${s}\x1b[49m`;
const SPIN = ['✻', '✳', '✶', '✢'];
let frameNo = 0;

// ---------------- text helpers ----------------
const ESC_RE = /^\x1b(?:\[[0-9;]*m|\]8;;[^\x1b]*\x1b\\)/; // SGR colours and OSC 8 hyperlinks
const strip = (s) => s.replace(/\x1b(?:\[[0-9;]*m|\]8;;[^\x1b]*\x1b\\)/g, '');
const vlen = (s) => [...strip(s)].length;
const clean = (s) => redact(String(s ?? '')).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\t/g, '  ').replace(/\r/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
const firstLine = (s) => clean(s).split('\n').find((l) => l.trim())?.trim() || '';
function fit(s, w) {
  if (w <= 0) return '';
  const tot = vlen(s), lim = tot > w ? w - 1 : w;
  let out = '', n = 0, i = 0;
  while (i < s.length && n < lim) {
    if (s[i] === '\x1b') { const m = s.slice(i).match(ESC_RE); if (m) { out += m[0]; i += m[0].length; continue; } }
    const ch = String.fromCodePoint(s.codePointAt(i)); out += ch; i += ch.length; n++;
  }
  if (tot > w) { out += '…'; n++; }
  // keep trailing colour resets so styles don't leak
  while (i < s.length) { const m = s.slice(i).match(ESC_RE); if (m) { out += m[0]; i += m[0].length; } else i++; }
  return out + ' '.repeat(Math.max(0, w - n));
}
function wrap(text, w) {
  const out = [];
  for (const para of clean(text).split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (vlen(line + word) > w) {
        if (line.trim()) out.push(line.trimEnd());
        line = word.trimStart();
        while (vlen(line) > w) { out.push(line.slice(0, w)); line = line.slice(w); }
      } else line += word;
    }
    if (line.trim()) out.push(line.trimEnd());
  }
  while (out.length && !out.at(-1)) out.pop();
  return out;
}
const fmtDur = (ms) => { const s = Math.max(0, Math.floor((ms || 0) / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}m`; };
const fmtK = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0);
const clock = (ts) => ts ? new Date(ts).toTimeString().slice(0, 5) : '     ';
const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
// Project folders are found by the cwd their transcripts record, never by rebuilding the folder name
// (Claude Code shortens long names with a hash, and a session started in a subfolder gets its own folder).
const FOLDERS_FILE = path.join(CACHE, `folders-${crypto.createHash('sha1').update(PROJ).digest('hex').slice(0, 12)}.json`);
let folderCwd = null, folderScan = { ts: 0, dirs: [] };
function cwdOf(dir) {
  let files; try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { return null; }
  for (const f of files) {
    let fd; try { fd = fs.openSync(path.join(dir, f), 'r'); } catch { continue; }
    const buf = Buffer.alloc(65536), n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    const m = buf.toString('utf8', 0, n).match(/"cwd":("(?:[^"\\]|\\.)*")/);
    if (m) try { return JSON.parse(m[1]); } catch {}
  }
  return null;
}
function projectDirs(roots) {
  if (Date.now() - folderScan.ts < 5000 && folderScan.key === roots.join('\0')) return folderScan.dirs;
  if (!folderCwd) { try { folderCwd = JSON.parse(fs.readFileSync(FOLDERS_FILE, 'utf8')); } catch { folderCwd = {}; } }
  let names; try { names = fs.readdirSync(PROJ); } catch { names = []; }
  const next = {}, dirs = [];
  let changed = false;
  for (const name of names) {
    const dir = path.join(PROJ, name);
    let mt; try { const st = fs.statSync(dir); if (!st.isDirectory()) continue; mt = st.mtimeMs; } catch { continue; }
    let hit = folderCwd[name];
    if (!hit || hit.mtime !== mt) { hit = { mtime: mt, cwd: cwdOf(dir) }; changed = true; }
    next[name] = hit;
    if (hit.cwd && roots.some((r) => hit.cwd === r || hit.cwd.startsWith(r + path.sep))) dirs.push(dir);
  }
  if (changed || Object.keys(next).length !== Object.keys(folderCwd).length) {
    folderCwd = next;
    try { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(FOLDERS_FILE + '.tmp', JSON.stringify(next)); fs.renameSync(FOLDERS_FILE + '.tmp', FOLDERS_FILE); } catch {}
  }
  folderScan = { ts: Date.now(), key: roots.join('\0'), dirs };
  return dirs;
}

// ---------------- git ----------------
function git(args, cwd, timeout = 1500) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', timeout, maxBuffer: 32 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd(); } catch { return ''; }
}
let wtCache = { ts: 0, list: [] };
function worktrees() {
  if (Date.now() - wtCache.ts < 5000) return wtCache.list;
  const raw = git(['worktree', 'list', '--porcelain'], ROOT);
  const list = raw ? raw.split('\n\n').map((blk) => {
    const w = {};
    for (const l of blk.split('\n')) {
      const [k, ...v] = l.split(' ');
      if (k === 'worktree') w.path = v.join(' ');
      if (k === 'HEAD') w.head = v[0];
      if (k === 'branch') w.branch = v.join(' ').replace('refs/heads/', '');
    }
    return w;
  }).filter((w) => w.path) : [];
  wtCache = { ts: Date.now(), list };
  return list;
}
const baseBranch = () => worktrees()[0]?.branch || 'main';
function wtFor(cwd) {
  if (!cwd) return null;
  let best = null;
  for (const w of worktrees()) if ((cwd === w.path || cwd.startsWith(w.path + path.sep)) && (!best || w.path.length > best.path.length)) best = w;
  return best;
}
const wtLabel = (w) => w ? (w.branch || w.head?.slice(0, 7) || path.basename(w.path)) : 'no-git';

// ---------------- transcript engine ----------------
const tmap = new Map();
function newT(file, kind) {
  return { file, kind, id: path.basename(file, '.jsonl'), offset: 0, partial: '', size: 0, mtime: 0,
    steps: [], byTool: new Map(), agentCalls: [], todos: null, tasks: new Map(), files: new Map(), tests: null,
    errors: [], ctx: 0, out: 0, first: null, last: null, cwd: null, prompt: null, title: null, model: null, lastStop: null, side: new Map(), rev: 0, notes: new Set(), orphanNotes: new Map(), customTitle: null };
}
function getT(file, kind) { let T = tmap.get(file); if (!T) { T = newT(file, kind); tmap.set(file, T); } return T; }
// File change tracking (parser worker only): with a working recursive fs.watch a transcript is re-read only
// after an event for it, plus a full sweep every 30s; without one, every file is checked each build.
const WATCH = { ok: false, sweep: false, dirty: new Set(), dirs: new Map() };
const isClean = (file) => WATCH.ok && !WATCH.sweep && !WATCH.dirty.has(file);
function watchDirs(dirs, onChange) {
  for (const dir of dirs) {
    if (WATCH.dirs.has(dir)) continue;
    try {
      const w = fs.watch(dir, { recursive: true }, (_, f) => { if (f) WATCH.dirty.add(path.join(dir, String(f))); onChange(); });
      w.on('error', () => { WATCH.ok = false; });
      WATCH.dirs.set(dir, w);
      if (WATCH.dirs.size === 1) WATCH.ok = true;
    } catch { WATCH.ok = false; return; } // e.g. recursive watch unsupported (Node 18 on Linux): poll
  }
}
function readNew(T) {
  if (T.offset && isClean(T.file)) return false;
  WATCH.dirty.delete(T.file);
  let st; try { st = fs.statSync(T.file); } catch { return false; }
  T.mtime = st.mtimeMs;
  if (st.size < T.offset) { const k = T.kind; Object.assign(T, newT(T.file, k)); }
  if (st.size === T.offset) return false;
  const len = st.size - T.offset, buf = Buffer.alloc(len);
  const fd = fs.openSync(T.file, 'r'); fs.readSync(fd, buf, 0, len, T.offset); fs.closeSync(fd);
  T.offset = st.size; T.size = st.size; T.rev++;
  const lines = (T.partial + buf.toString('utf8')).split('\n');
  T.partial = lines.pop();
  for (const l of lines) { if (!l.trim()) continue; let e; try { e = JSON.parse(l); } catch { continue; } ingest(T, e); }
  return true;
}
function resText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : '').join('\n');
  return c == null ? '' : JSON.stringify(c);
}
function ingest(T, e) {
  if (e.isSidechain && T.kind === 'session') { // older format: subagent entries inline
    const key = e.agentId || 'sidechain';
    let S = T.side.get(key);
    if (!S) { S = newT(T.file + '#' + key, 'agent'); S.size = 1; T.side.set(key, S); }
    S.mtime = T.mtime; S.size++; S.rev++;
    ingest(S, { ...e, isSidechain: false });
    return;
  }
  const ts = Date.parse(e.timestamp) || null;
  if (ts) { T.first ??= ts; T.last = ts; }
  if (e.cwd) T.cwd = e.cwd; // only on message/attachment/system entries, not on metadata rows
  if (e.type === 'custom-title' && e.customTitle) { T.customTitle = e.customTitle; return; }
  if (e.type === 'cost-state') { if (typeof e.totalCostUSD === 'number') T.costUsd = e.totalCostUSD; return; }
  // background-task notifications are always enqueued; only some are later written as user entries
  if (e.type === 'queue-operation') { if (e.operation === 'enqueue' && typeof e.content === 'string' && e.content.includes('<task-notification>')) onNote(T, e.content, ts); return; }
  if (e.type === 'system' && e.subtype === 'compact_boundary') { T.steps.push({ role: 'note', text: 'context compacted', ts }); return; }
  const m = e.message;
  if (!m) return;
  if (e.type === 'user') {
    if (e.isCompactSummary) return;
    // a message sent to a running or finished agent (SendMessage, @agent, the TUI chat box) arrives hidden, from the coordinator
    if (e.isMeta && e.origin?.kind === 'coordinator' && typeof m.content === 'string') {
      const text = m.content.replace(/^The coordinator sent a message while you were working:\s*/, '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/\s*Address this before completing your current task\.\s*$/, '');
      if (shownMessage(text)) T.steps.push({ role: 'user', text: clean(shownMessage(text)), ts, via: 'message' });
      return;
    }
    if (e.isMeta) return;
    if (typeof m.content === 'string') return userText(T, m.content, ts);
    for (const b of m.content || []) {
      if (b.type === 'tool_result') {
        const s = T.byTool.get(b.tool_use_id);
        if (s) { s.result = clean(resText(b.content)); s.isError = !!b.is_error; s.endTs = ts; s.async = !!e.toolUseResult?.isAsync; s.tur = e.toolUseResult; onResult(T, s); }
      } else if (b.type === 'text') userText(T, b.text, ts);
    }
  } else if (e.type === 'assistant') {
    if (m.model) T.model = m.model;
    const u = m.usage;
    if (u) { T.ctx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0); T.out += u.output_tokens || 0; }
    if (m.stop_reason) T.lastStop = m.stop_reason;
    for (const b of m.content || []) {
      if (b.type === 'text' && b.text?.trim()) {
        const last = T.steps.at(-1);
        if (last && last.role === 'assistant' && last.mid && last.mid === m.id) last.text += '\n' + b.text;
        else T.steps.push({ role: 'assistant', text: b.text, ts, mid: m.id });
      } else if (b.type === 'tool_use') {
        const s = { role: 'tool', name: b.name, input: b.input || {}, id: b.id, ts, result: null };
        T.steps.push(s); T.byTool.set(b.id, s); onTool(T, s);
      }
    }
  }
}
// What the person typed in the chat box, as Claude Code's prompt shows it: an @file's attached content hidden, a
// pasted image as [Image #n]
function shownMessage(raw) {
  let n = 0;
  return raw.replace(/\s*<switchyard-file path="[^"]*">[\s\S]*?<\/switchyard-file>/g, '').replace(/\s*<switchyard-lessons>[\s\S]*?<\/switchyard-lessons>/g, '')
    .replace(/\n*\[Attached image: [^\]\n]+\]/g, () => ` [Image #${++n}]`).trim();
}
function userText(T, raw, ts) {
  // an @file's content the chat box attached (as Claude Code attaches it to a typed prompt) is not the person's words
  let s = shownMessage(String(raw).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ''));
  if (!s) return;
  if (s.includes('<task-notification>')) return onNote(T, s, ts);
  const cmd = s.match(/<command-name>([^<]*)<\/command-name>/);
  if (cmd) {
    const a = (s.match(/<command-args>([\s\S]*?)<\/command-args>/) || [])[1] || '';
    s = (cmd[1].startsWith('/') ? '' : '/') + cmd[1] + ' ' + a.trim();
  } else if (/^<(local-command|bash-)/.test(s) || /^\[Request interrupted/.test(s)) {
    T.steps.push({ role: 'note', text: s.replace(/<[^>]+>/g, ' ').trim(), ts }); return;
  }
  if (T.kind === 'agent' && T.prompt == null) T.prompt = s;
  if (!T.title && !cmd) T.title = firstLine(s);
  T.steps.push({ role: 'user', text: s, ts });
}
function onNote(T, s, ts) {
  s = s.slice(s.indexOf('<task-notification>'));
  const g = (k) => (s.match(new RegExp(`<${k}>([\\s\\S]*?)</${k}>`)) || [])[1]?.trim();
  const tuid = g('tool-use-id') || '', id = g('task-id') || g('agent-id') || g('agentId') || '';
  const st = g('status') || ''; // completed | failed | killed | stopped
  const key = (tuid || id) + '|' + st + '|' + (g('result') || g('summary') || '').slice(0, 200); // an agent woken by a message reports again
  if (T.notes.has(key)) return; // same notification: queue enqueue, then maybe a user entry
  T.notes.add(key);
  const sum = g('summary') || s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  T.steps.push({ role: 'note', text: sum, ts });
  const wp = g('worktreePath');
  const note = { note: /fail|error|killed|stopped|cancel/i.test(st || sum) ? 'error' : 'done', noteTs: ts, noteText: g('result') || sum, ...(wp && { worktree: { path: wp, branch: g('worktreeBranch') } }) };
  const c = (tuid && T.agentCalls.find((x) => x.step.id === tuid)) ||
    T.agentCalls.find((x) => !x.note && ((id && (x.step.tur?.agentId === id || (x.step.result || '').includes(id))) || (x.desc && sum.includes(x.desc))));
  if (c) Object.assign(c, note);
  else if (tuid) T.orphanNotes.set(tuid, note); // a nested agent's notification can land in its ancestor's transcript
}
function onTool(T, s) {
  const i = s.input;
  if (s.name === 'Agent' || s.name === 'Task') T.agentCalls.push({ step: s, desc: i.description || 'agent', type: i.subagent_type || 'general-purpose', prompt: i.prompt || '', iso: i.isolation === 'worktree' });
  else if (s.name === 'TodoWrite' && Array.isArray(i.todos)) T.todos = i.todos.map((t) => ({ content: t.content, status: t.status, activeForm: t.activeForm }));
  else if (s.name === 'TaskUpdate') {
    const t = T.tasks.get(String(i.taskId));
    if (t) { if (i.status === 'deleted') T.tasks.delete(String(i.taskId)); else { if (i.status) t.status = i.status; if (i.subject) t.content = i.subject; if (i.activeForm) t.activeForm = i.activeForm; } }
  }
}
function onResult(T, s) {
  const i = s.input, r = s.result || '';
  if (s.isError) { T.errors.push({ ts: s.endTs, text: `${s.name}: ${firstLine(r)}` }); return; }
  if (s.name === 'TaskCreate') {
    const m = r.match(/#(\d+)/) || r.match(/(\d+)/);
    T.tasks.set(m ? m[1] : String(T.tasks.size + 1), { content: i.subject || 'task', status: 'pending', activeForm: i.activeForm });
  } else if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(s.name)) {
    const f = i.file_path || i.notebook_path; if (!f) return;
    const e = T.files.get(f) || { add: 0, del: 0 };
    const nl = (x) => x ? String(x).split('\n').length : 0;
    if (s.name === 'Edit') { e.add += nl(i.new_string); e.del += nl(i.old_string); }
    else if (s.name === 'MultiEdit') for (const x of i.edits || []) { e.add += nl(x.new_string); e.del += nl(x.old_string); }
    else if (s.name === 'Write') e.add += nl(i.content);
    else e.add += nl(i.new_source);
    T.files.set(f, e);
  } else if (s.name === 'Bash') {
    const p = r.match(/(\d+) passed/), f = r.match(/(\d+) failed/);
    if (p || f) T.tests = { pass: +(p?.[1] || 0), fail: +(f?.[1] || 0), cmd: i.description || firstLine(i.command), ts: s.endTs };
  }
}
// shortcut: transcripts don't record the window size; anything past 200k must be a 1M-context session. Live files give the exact size.
const ctxWindow = (T) => T.ctx > 200000 || /\[1m\]/.test(T.model || '') ? 1000000 : 200000;
const todosOf = (T) => T ? (T.todos || (T.tasks.size ? [...T.tasks.values()] : null)) : null;
const isBgStep = (s) => !!s && (s.async || isBgLaunch(s.result));
const isBgLaunch = (r) => !!r && r.length < 2000 && /background|agentId|agent_id|async agent|launched/i.test(r) && !/completed|finished/i.test(r);

// ---------------- model: sessions -> agent tree ----------------
let nodes = [], byKey = new Map(), scope = 'repo';
function discover() {
  const wts = worktrees();
  const roots = wts.length ? wts.map((w) => w.path) : [ROOT];
  const sessions = [];
  const seen = new Set();
  for (const dir of projectDirs(roots)) {
    let ents; try { ents = fs.readdirSync(dir); } catch { continue; }
    for (const f of ents) {
      if (!f.endsWith('.jsonl')) continue;
      const fp = path.join(dir, f);
      if (seen.has(fp)) continue; seen.add(fp);
      const known = tmap.get(fp);
      let mt; if (known && isClean(fp)) mt = known.mtime; else { try { mt = fs.statSync(fp).mtimeMs; } catch { continue; } }
      if (Date.now() - mt > SINCE_H * 3600e3) continue;
      const T = getT(fp, 'session');
      const sub = path.join(dir, f.slice(0, -6), 'subagents');
      try { T.agentFiles = fs.readdirSync(sub).filter((x) => x.endsWith('.jsonl')).map((x) => path.join(sub, x)); } catch { T.agentFiles = []; }
      for (const af of T.agentFiles) { const A = getT(af, 'agent'); if (A.toolUseId === undefined) { try { A.toolUseId = JSON.parse(fs.readFileSync(af.slice(0, -6) + '.meta.json', 'utf8')).toolUseId || null; } catch { A.toolUseId = null; } } }
      sessions.push(T);
    }
  }
  sessions.forEach(readNew);
  sessions.sort((a, b) => b.mtime - a.mtime);
  return scope === 'current' ? sessions.slice(0, 1) : sessions;
}
// Live files: sessionId -> state. Skips broken JSON, other schema versions and files not updated for 10 minutes.
function readLive(dir = LIVE_DIR, now = Date.now()) {
  const out = new Map();
  let names; try { names = fs.readdirSync(dir); } catch { return out; }
  for (const f of names) {
    if (!f.endsWith('.json')) continue;
    let d; try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    if (!d || d.v !== 1 || typeof d.sessionId !== 'string' || !(now - d.updatedAt <= LIVE_MAX_AGE)) continue;
    out.set(d.sessionId, d);
  }
  return out;
}
const norm = (s) => clean(s).replace(/\s+/g, ' ').trim();
function buildTree() {
  const sessions = discover();
  const lives = readLive();
  const out = [];
  for (const T of sessions) {
    T.live = lives.get(T.id) || null;
    const pool = (T.agentFiles || []).map((f) => getT(f, 'agent'));
    pool.forEach(readNew);
    pool.push(...T.side.values());
    const used = new Set();
    const orphans = new Map([T, ...pool].flatMap((x) => [...x.orphanNotes]));
    if (orphans.size) for (const x of pool) for (const c of x.agentCalls) if (!c.note && orphans.has(c.step.id)) Object.assign(c, orphans.get(c.step.id));
    const root = { key: T.file, T, kind: 'session', title: T.customTitle || T.title || 'session ' + T.id.slice(0, 8), children: [], depth: 0 };
    const attach = (parent, PT, depth) => {
      for (const c of PT.agentCalls) {
        const cp = norm(c.prompt).slice(0, 300);
        const at = pool.find((a) => !used.has(a) && a.toolUseId === c.step.id) ||
          pool.find((a) => !used.has(a) && a.prompt && cp && (norm(a.prompt).startsWith(cp) || cp.startsWith(norm(a.prompt).slice(0, 300))));
        if (at) used.add(at);
        const n = { key: at ? at.file : PT.file + '#' + c.step.id, T: at || null, kind: 'agent', call: c, title: c.desc, children: [], depth, parent, liveAgent: T.live?.agents?.find((a) => a.toolUseId === c.step.id) };
        parent.children.push(n);
        if (at) attach(n, at, depth + 1);
      }
    };
    attach(root, T, 1);
    for (const a of pool) if (!used.has(a)) { used.add(a); const n = { key: a.file, T: a, kind: 'agent', title: firstLine(a.prompt || a.id).slice(0, 60), children: [], depth: 1, parent: root }; root.children.push(n); attach(n, a, 2); }
    out.push(root);
  }
  const flat = [];
  const walk = (n) => { flat.push(n); n.children.forEach(walk); };
  out.forEach(walk);
  for (const n of flat) n.wt = wtFor(n.T?.cwd) || wtFor(n.call?.worktree?.path) || (n.parent ? n.parent.wt : wtFor(ROOT));
  for (let i = flat.length - 1; i >= 0; i--) computeStatus(flat[i]);
  nodes = flat; byKey = new Map(flat.map((n) => [n.key, n]));
}
function computeStatus(n) {
  const now = Date.now(), T = n.T, c = n.call;
  const kidsLive = n.children.some((k) => k.status === 'running' || k.status === 'waiting');
  let st = 'idle';
  n.inferred = false;
  if (n.kind === 'session') {
    if (T && now - T.mtime < 30e3) st = 'running';
    else if (kidsLive) st = 'waiting';
    else if (T && T.lastStop === 'end_turn') st = 'yours';
  } else {
    const s = c?.step;
    if (s?.isError || c?.note === 'error') st = 'error';
    else if (c?.note === 'done' && T && T.last > (c.noteTs || 0) + 1000 && now - T.mtime < 45e3) st = 'running'; // woken by a message, working again
    else if (c?.note === 'done') st = 'done';
    else if (s && s.result != null && !isBgStep(s)) st = 'done';
    else if (T) {
      const pending = [...T.byTool.values()].some((x) => x.result == null);
      if (now - T.mtime < 45e3 || (pending && now - T.mtime < 900e3)) st = kidsLive && now - T.mtime > 15e3 ? 'waiting' : 'running';
      else if (T.lastStop === 'end_turn') st = 'done';
      else if (kidsLive) st = 'waiting';
      else if (!pending && now - T.mtime > 120e3 && n.parent?.T && n.parent.T.last > (s?.endTs || T.first || Infinity)) { st = 'done'; n.inferred = true; }
    } else if (s && s.result == null) st = 'running';
    else if (s) st = 'running';
  }
  // live status (the pane saw it happen) beats heuristics, never a real notification
  const la = n.liveAgent;
  if (la && !c?.note && !c?.step?.isError && !(c?.step?.result != null && !isBgStep(c.step))) { st = { running: 'running', waiting: 'waiting', done: 'done', failed: 'error' }[la.status] || st; n.inferred = false; }
  n.status = st;
  n.start = c?.step.ts || T?.first || null;
  n.end = st === 'done' || st === 'error' || st === 'idle' || st === 'yours' ? (c?.noteTs || c?.step.endTs && !isBgStep(c.step) && c.step.endTs || T?.last || null) : null;
}
const icon = (n) => n.inferred ? D('✓') : ({ running: O(SPIN[frameNo % 4]), waiting: Y('◷'), done: G('✓'), error: R('✗'), idle: D('○'), yours: B('?') })[n.status] || D('·');
const stLabel = (n) => n.inferred ? 'done (inferred)' : n.status;

// ---------------- merge info ----------------
let mergeCache = { ts: 0, rows: [] };
function mergeRows() {
  if (Date.now() - mergeCache.ts < 4000) return mergeCache.rows;
  const wts = worktrees(), base = baseBranch();
  const rows = wts.slice(1).map((w) => {
    const ref = w.branch || w.head;
    const ahead = +git(['rev-list', '--count', `${base}..${ref}`], ROOT) || 0;
    const behind = +git(['rev-list', '--count', `${ref}..${base}`], ROOT) || 0;
    const dirty = !!git(['status', '--porcelain'], w.path);
    const ag = nodes.filter((n) => n.kind === 'agent' && n.wt?.path === w.path);
    const live = ag.filter((n) => n.status === 'running' || n.status === 'waiting').length;
    const state = live ? 'working' : dirty ? 'uncommitted' : ahead ? 'ready' : 'empty';
    return { w, ref, ahead, behind, dirty, agents: ag.length, live, state };
  });
  mergeCache = { ts: Date.now(), rows };
  return rows;
}

// ---------------- haiku summaries (event-driven, cached) ----------------
const sumMem = new Map(), lastReq = new Map();
let aiBusy = null, aiMissing = false;
const cacheFile = (T) => path.join(CACHE, crypto.createHash('sha1').update(T.file).digest('hex') + '.json');
function getSummary(T) {
  if (!T) return null;
  if (!sumMem.has(T.file)) { let v = null; try { v = JSON.parse(fs.readFileSync(cacheFile(T), 'utf8')); } catch {} sumMem.set(T.file, v); }
  return sumMem.get(T.file);
}
function digest(n) {
  const T = n.T, c = n.call, parts = [];
  parts.push(`Agent: ${n.title} (${c?.type || n.kind})  status: ${stLabel(n)}`);
  parts.push(`Goal:\n${(c?.prompt || T.prompt || T.title || '').slice(0, 1500)}`);
  const td = todosOf(T); if (td) parts.push('Todos:\n' + td.map((t) => `[${t.status}] ${t.content}`).join('\n'));
  if (T.files.size) parts.push('Files changed: ' + [...T.files].map(([f, e]) => `${path.basename(f)} +${e.add} -${e.del}`).join(', '));
  if (T.tests) parts.push(`Tests: ${T.tests.pass} passed, ${T.tests.fail} failed`);
  if (T.errors.length) parts.push('Errors:\n' + T.errors.slice(-3).map((e) => e.text).join('\n'));
  const msgs = T.steps.filter((s) => s.role === 'assistant').slice(-8).map((s) => s.text.slice(0, 400));
  if (msgs.length) parts.push('Recent agent messages:\n' + msgs.join('\n---\n'));
  if (c?.step.result && !isBgStep(c.step)) parts.push('Final result:\n' + c.step.result.slice(0, 1500));
  return `You summarize one coding agent's work for an engineer supervising many parallel agents.
Output exactly three lines, plain text, no markdown, max 22 words each:
Done: <concrete outcomes achieved so far>
Now: <what it is working on, or "finished">
Risk: <blockers, failures, or things to check; or "none">
Describe outcomes, not tool calls.

${redact(parts.join('\n\n'))}`.slice(0, 9000);
}
function maybeSummarize(n, force) {
  if (!AI || ONCE || aiMissing || !n?.T || aiBusy) return;
  const T = n.T, cur = getSummary(T);
  if (cur && cur.rev === T.size && !force) return;            // nothing new since last summary
  if (cur?.final && !force) return;                            // finished agents summarized once
  if (!force && Date.now() - (lastReq.get(T.file) || 0) < 90e3) return; // at most every 90s per agent
  if (!force && T.steps.length < 2) return;
  lastReq.set(T.file, Date.now());
  const final = n.status === 'done' || n.status === 'error';
  const size = T.size;
  let out = '';
  let p;
  try { p = spawn('claude', ['-p', '--model', MODEL, '--no-session-persistence'], { cwd: os.tmpdir(), env: { ...process.env, SWITCHYARD_CHILD: '1' }, stdio: ['pipe', 'pipe', 'ignore'] }); }
  catch { aiMissing = true; return; }
  aiBusy = n.key;
  const to = setTimeout(() => p.kill(), 90e3);
  p.on('error', () => { aiMissing = true; aiBusy = null; });
  p.stdout.on('data', (d) => { out += d; });
  p.on('close', (code) => {
    clearTimeout(to); aiBusy = null;
    if (code === 0 && out.trim()) {
      const v = { rev: size, text: clean(out.trim()), ts: Date.now(), final };
      sumMem.set(T.file, v);
      try { fs.writeFileSync(cacheFile(T), JSON.stringify(v)); } catch {}
    }
    schedule();
  });
  p.stdin.on('error', () => {});
  p.stdin.end(digest(n));
}

// ---------------- UI state ----------------
const ui = { sel: null, view: 'summary', scroll: { summary: 0, trace: 0, diff: 0, merge: 0, graph: 0, timeline: 0 }, follow: true, tools: true,
  zoom: false, group: 'tree', attention: false, filter: '', input: null, cursor: { trace: -1, merge: 0 }, expanded: new Set(), msg: '', confirm: null, traceQ: '' };
const VIEWS = ['summary', 'trace', 'diff', 'merge', 'graph', 'timeline'];
// Worktree groups: live work first, then the most recently active, so a fresh agent never sinks below old sessions.
function orderGroups(groups) {
  const rank = (g) => [g.some((n) => n.status === 'running' || n.status === 'waiting') ? 1 : 0, Math.max(...g.map((n) => n.T?.mtime || n.start || 0))];
  return [...groups].sort((a, b) => { const [la, ta] = rank(a), [lb, tb] = rank(b); return lb - la || tb - ta; });
}
function visibleNodes() {
  let list = nodes;
  if (ui.attention) list = list.filter((n) => ['error', 'waiting', 'yours'].includes(n.status) || (n.kind === 'agent' && n.status === 'done' && mergeRows().some((r) => r.w.path === n.wt?.path && r.state === 'ready')));
  if (ui.filter) { const q = ui.filter.toLowerCase(); list = list.filter((n) => (n.title + ' ' + (n.call?.type || '') + ' ' + wtLabel(n.wt)).toLowerCase().includes(q)); }
  if (ui.group === 'wt') {
    const groups = new Map();
    for (const n of list) { const k = n.wt?.path || '-'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(n); }
    return orderGroups([...groups.values()]).flat();
  }
  return list;
}
const selNode = () => byKey.get(ui.sel) || nodes[0] || null;

// ---------------- views ----------------
function progressBar(td, w = 10) {
  if (!td?.length) return '';
  const done = td.filter((t) => t.status === 'completed').length, pct = Math.round(done / td.length * 100), f = Math.round(pct / 100 * w);
  return (pct === 100 ? G : O)('█'.repeat(f)) + D('░'.repeat(w - f) + ` ${done}/${td.length}`);
}
function humanize(s) {
  const i = s.input || {}, b = (x) => path.basename(String(x || ''));
  switch (s.name) {
    case 'Bash': return 'Running ' + (i.description || firstLine(i.command)).slice(0, 80);
    case 'Edit': case 'MultiEdit': case 'Write': case 'NotebookEdit': return 'Editing ' + b(i.file_path || i.notebook_path);
    case 'Read': return 'Reading ' + b(i.file_path);
    case 'Grep': case 'Glob': return 'Searching for ' + (i.pattern || '');
    case 'Agent': case 'Task': return 'Delegating: ' + (i.description || '');
    case 'WebSearch': return 'Researching ' + (i.query || '');
    case 'WebFetch': return 'Reading ' + (i.url || '');
    default: return String(s.name).replace(/^mcp__/, '').replace(/__/g, ' · ');
  }
}
// Files open in the person's editor: SWITCHYARD_EDITOR (default VS Code's `code`).
const EDITOR = process.env.SWITCHYARD_EDITOR || 'code';
// In VS Code's terminal (Cursor and Windsurf say vscode too) a file:// link opens in that window's editor, with no
// trip through the OS; set SWITCHYARD_EDITOR to pick another editor.
const IN_VSCODE = !process.env.SWITCHYARD_EDITOR && process.env.TERM_PROGRAM === 'vscode';
const editorUrl = (abs, line) => IN_VSCODE ? `file://${abs}` : ({ code: 'vscode', cursor: 'cursor', windsurf: 'windsurf' })[EDITOR] ? `${({ code: 'vscode', cursor: 'cursor', windsurf: 'windsurf' })[EDITOR]}://file${abs}${line ? ':' + line : ''}` : `file://${abs}`;
// In a terminal, a file name is an OSC 8 hyperlink: Cmd+click (or Ctrl+click) opens it, and text selection still works.
const link = (text, abs) => (ONCE || !abs || !path.isAbsolute(abs)) ? text : `\x1b]8;;${editorUrl(abs)}\x1b\\${text}\x1b]8;;\x1b\\`;
// The file a click landed on: the path-like token under column x of a drawn line, matched against the files the
// selected session or agent touched, else resolved against its worktree.
function fileAt(lineText, x, n = selNode()) {
  if (!lineText) return null;
  let tok = null;
  for (const m of lineText.matchAll(/[\w.~@+\-\/]+(?::\d+)?/g)) if (x >= m.index && x < m.index + m[0].length) { tok = m[0]; break; }
  if (!tok || !/[\/.]/.test(tok)) return null;
  const [, name, ln] = tok.match(/^(.*?)(?::(\d+))?$/);
  const known = new Set(), T = n?.T;
  if (T) { for (const f of T.files.keys()) known.add(f); for (const st of T.steps) { const f = st.input?.file_path || st.input?.notebook_path; if (f) known.add(f); } }
  const base = n?.wt?.path || ROOT;
  const hit = [...known].find((f) => f === name || f.endsWith('/' + name.replace(/^\.\//, '')))
    || [path.resolve(base, name), path.resolve(ROOT, name)].find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } });
  return hit ? { path: hit, line: ln ? +ln : null } : null;
}
function argSummary(s) {
  const i = s.input || {};
  if (s.name === 'Bash') return firstLine(i.command);
  if (i.file_path) return link(i.file_path.replace(ROOT + '/', ''), i.file_path);
  if (i.pattern) return i.pattern + (i.path ? '  in ' + i.path : '');
  if (s.name === 'Agent' || s.name === 'Task') return `${i.subagent_type || ''}  ${i.description || ''}${i.isolation === 'worktree' ? '  ⎇' : ''}`;
  if (i.description) return i.description;
  return clean(JSON.stringify(i)).slice(0, 160);
}
function section(lines, w, title, body, col = O) {
  if (!body?.length) return;
  lines.push(''); lines.push(col(title));
  for (const b of body) lines.push(b);
}
function summaryLines(n, w) {
  const L = [];
  if (!n) return [D('No Claude Code sessions found for this repo in the last ' + SINCE_H + 'h.'), D('Projects dir: ' + PROJ)];
  const T = n.T, c = n.call, td = todosOf(T);
  const el = n.start ? fmtDur((n.end || Date.now()) - n.start) : '';
  L.push(`${icon(n)} ${bold(Wh(n.title))}  ${progressBar(td)}`);
  L.push(D([n.kind === 'session' ? 'main session' : c?.type || 'agent', stLabel(n), '⎇ ' + wtLabel(n.wt), el, T ? `ctx ${fmtK(T.ctx)}` : '', T?.model || ''].filter(Boolean).join(' · ')));
  const goal = c?.prompt || T?.prompt || (n.kind === 'session' ? T?.steps.find((s) => s.role === 'user')?.text : '') || '';
  if (n.kind === 'session' && T?.live?.pending.length) section(L, w, 'waiting on you', T.live.pending.map((p) => Y(`◆ ${p.tool}  `) + clean(p.summary) + D(`  waiting ${fmtDur(Date.now() - p.since)}${p.agentId ? ' · agent' : ''}`)), Y);
  section(L, w, 'goal', wrap(goal, w).slice(0, 5).concat(wrap(goal, w).length > 5 ? [D('… (2 trace for full prompt)')] : []));
  if (T) {
    const sm = getSummary(T);
    if (sm?.text) section(L, w, 'summary' + D(sm.rev === T.size ? '  haiku · current' : `  haiku · ${fmtDur(Date.now() - sm.ts)} old`), sm.text.split('\n').flatMap((l) => wrap(l, w)).map((l) => /^Risk:/i.test(l) && !/none/i.test(l) ? Y(l) : l));
    else if (AI && !aiMissing) section(L, w, 'summary', [D(aiBusy === n.key ? 'summarizing with haiku…' : 'press s to summarize with haiku')]);
  }
  if (n.status === 'error') section(L, w, 'blocked', wrap(firstLine(c?.noteText || c?.step.result || T?.errors.at(-1)?.text || 'failed'), w).map(R), R);
  else if (T?.errors.length) section(L, w, 'issues', T.errors.slice(-2).flatMap((e) => wrap(e.text, w - 2)).map((l) => Y('! ') + l), Y);
  if (td?.length) {
    section(L, w, 'done', td.filter((t) => t.status === 'completed').map((t) => G('✓ ') + t.content));
    const cur = td.filter((t) => t.status === 'in_progress');
    section(L, w, 'now', cur.map((t) => O(SPIN[frameNo % 4] + ' ') + (t.activeForm || t.content)));
    section(L, w, 'next', td.filter((t) => t.status === 'pending').slice(0, 6).map((t) => D('→ ' + t.content)));
  }
  if (T && !td?.some((t) => t.status === 'in_progress') && (n.status === 'running' || n.status === 'waiting')) {
    const lastTool = [...T.steps].reverse().find((s) => s.role === 'tool');
    const live = n.children.filter((k) => k.status === 'running' || k.status === 'waiting');
    section(L, w, 'now', [O(SPIN[frameNo % 4] + ' ') + (live.length && n.status === 'waiting' ? `Waiting on ${live.length} agent${live.length > 1 ? 's' : ''}` : lastTool ? humanize(lastTool) : 'Thinking')]);
  }
  if (T && !td?.length && n.status !== 'done' && n.status !== 'error') {
    const notes = T.steps.filter((s) => s.role === 'assistant').slice(-3).map((s) => firstLine(s.text)).filter(Boolean);
    section(L, w, 'progress notes', notes.flatMap((x) => wrap('• ' + x, w).slice(0, 2)));
  }
  if (T?.files.size) {
    const fl = [...T.files].sort((a, b) => (b[1].add + b[1].del) - (a[1].add + a[1].del));
    section(L, w, `changed  ${D(fl.length + ' files')}`, fl.slice(0, 10).map(([f, e]) => `${link(f.replace((n.wt?.path || ROOT) + '/', ''), f)} ${G('+' + e.add)} ${R('-' + e.del)}`).concat(fl.length > 10 ? [D(`… +${fl.length - 10} more (3 diff)`)] : []));
  }
  if (T?.tests) section(L, w, 'checks', [`${T.tests.fail ? R('✗') : G('✓')} ${T.tests.cmd || 'tests'}: ${G(T.tests.pass + ' passed')}${T.tests.fail ? ', ' + R(T.tests.fail + ' failed') : ''}`]);
  if (n.children.length) {
    const cnt = (s) => n.children.filter((k) => k.status === s).length;
    section(L, w, `agents  ${D(n.children.length + ' spawned')}`, [[cnt('running') && O(cnt('running') + ' running'), cnt('waiting') && Y(cnt('waiting') + ' waiting'), cnt('done') && G(cnt('done') + ' done'), cnt('error') && R(cnt('error') + ' failed')].filter(Boolean).join(D(' · '))]
      .concat(n.children.slice(0, 8).map((k) => `${icon(k)} ${k.title} ${D(k.start ? fmtDur((k.end || Date.now()) - k.start) : '')}`)));
  }
  const fin = c && (c.noteText || (c.step.result && !isBgStep(c.step) ? c.step.result : '')) || (n.status === 'done' && T ? T.steps.filter((s) => s.role === 'assistant').at(-1)?.text : '');
  if (fin && (n.status === 'done' || n.status === 'error')) section(L, w, 'result', wrap(fin, w).slice(0, 12));
  if (n.kind === 'session' && T) {
    const lastUser = [...T.steps].reverse().find((s) => s.role === 'user');
    const lastAsst = [...T.steps].reverse().find((s) => s.role === 'assistant');
    section(L, w, 'latest', [...(lastUser ? wrap(lastUser.text, w - 6).slice(0, 3).map((l, i) => (i ? '      ' : G('you › ')) + l) : []), ...(lastAsst ? wrap(lastAsst.text, w - 9).slice(0, 4).map((l, i) => (i ? '         ' : O('claude › ')) + l) : [])]);
  }
  return L;
}
function traceLines(n, w) {
  const L = [], idx = [];
  const T = n?.T;
  if (!T) return { L: [D(n ? 'No transcript file for this agent yet.' : 'Nothing selected.')], idx: [] };
  const turns = T.steps.filter((s) => s.role === 'user').length, calls = T.steps.filter((s) => s.role === 'tool').length;
  L.push(D(`duration ${fmtDur((T.last || 0) - (T.first || 0))} · turns ${turns} · calls ${calls} · ctx ${fmtK(T.ctx)} · out ${fmtK(T.out)}${ui.tools ? '' : ' · tool calls hidden (t)'}${ui.traceQ ? ' · search: ' + ui.traceQ : ''}`)); idx.push(-1);
  const q = ui.traceQ.toLowerCase();
  const hl = (s) => q && s.toLowerCase().includes(q) ? `\x1b[7m${s}\x1b[27m` : s;
  T.steps.forEach((s, i) => {
    if (s.role === 'tool' && !ui.tools) return;
    const cur = i === ui.cursor.trace;
    const mark = cur ? O('▌') : ' ';
    const push = (l) => { L.push(mark + l); idx.push(i); };
    L.push(''); idx.push(i);
    // drawn the way Claude Code draws its transcript: ❯ for you, ⏺ for Claude and its tools, ⎿ for results
    const block = (first, text, col = (x) => x) => wrap(text, w - 4).forEach((l, k) => push((k ? '  ' : first) + col(hl(l))));
    if (s.role === 'user') block(D('❯ '), s.text, Wh);
    else if (s.role === 'assistant') block(Wh('⏺ '), s.text);
    else if (s.role === 'note') push(D('⏺ ') + D(hl(firstLine(s.text)).slice(0, w - 4)));
    else {
      const dur = s.endTs && s.ts ? D(' ' + fmtDur(s.endTs - s.ts)) : s.result == null ? O(' ' + SPIN[frameNo % 4]) : '';
      const dot = s.isError ? R('⏺ ') : s.result == null ? O('⏺ ') : G('⏺ ');
      push(`${dot}${bold(s.name)}${D('(')}${hl(argSummary(s))}${D(')')}${dur}`);
      const exp = ui.expanded.has(T.file + ':' + i);
      if (s.result != null) {
        const rl = s.result.split('\n').filter((x) => x.trim());
        if (!exp) {
          push(D('  ⎿  ') + (s.isError ? R(firstLine(s.result)) : D((rl[0] || '(no output)').trim())));
          if (rl.length > 1) push(D(`     … +${rl.length - 1} lines (enter to expand)`));
        }
      }
      if (exp) {
        push(D('  input'));
        JSON.stringify(s.input, null, 2).split('\n').slice(0, 40).forEach((l) => wrap(l, w - 6).forEach((x) => push('    ' + D(x))));
        if (s.result != null) {
          push(D('  result') + (s.endTs ? D(`  ${fmtDur(s.endTs - s.ts)}`) : ''));
          s.result.split('\n').slice(0, 80).forEach((l) => wrap(l, w - 6).forEach((x) => push('    ' + (s.isError ? R(x) : hl(x)))));
        }
      }
    }
  });
  return { L, idx };
}
let diffCache = { key: '', ts: 0, lines: [] };
function diffLines(n, w) {
  const wt = n?.wt || worktrees()[0];
  if (!wt) return [D('Not a git repository.')];
  const key = wt.path;
  if (diffCache.key === key && Date.now() - diffCache.ts < 3000) return diffCache.lines;
  const base = baseBranch(), isMain = wt === worktrees()[0];
  const L = [O(`⎇ ${wtLabel(wt)}`) + D(`  ${wt.path}`)];
  if (!isMain) {
    const log = git(['log', '--oneline', `${base}..HEAD`], wt.path);
    L.push('', O(`commits not in ${base}`), ...(log ? log.split('\n').slice(0, 20).map((l) => D(l.slice(0, 8)) + l.slice(8)) : [D('none')]));
  }
  const stat = git(['diff', '--stat', isMain ? 'HEAD' : `${base}...HEAD`], wt.path, 4000);
  const unc = git(['status', '--short'], wt.path);
  if (stat) L.push('', O(isMain ? 'uncommitted changes' : `changed vs ${base}`), ...stat.split('\n').map((l) => l.replace(/^(\s*)(\S+)(\s+\|)/, (_, a, f, b) => a + link(f, path.join(wt.path, f)) + b).replace(/(\++)/, G('$1')).replace(/(-+)$/, R('$1'))));
  if (!isMain && unc) L.push('', Y('uncommitted'), ...unc.split('\n').map((l) => Y(l)));
  const patch = git(['diff', isMain ? 'HEAD' : `${base}...HEAD`], wt.path, 4000) + (isMain ? '' : '\n' + git(['diff', 'HEAD'], wt.path, 4000));
  if (patch.trim()) {
    L.push('');
    for (const l of clean(patch).split('\n').slice(0, 3000)) {
      if (l.startsWith('diff --git')) { const f = l.replace(/^diff --git a\/(\S+).*/, '$1'); L.push('', O(bold(link(f, path.join(wt.path, f))))); }
      else if (/^(index |--- |\+\+\+ )/.test(l)) continue;
      else if (l.startsWith('@@')) L.push(P(l));
      else if (l.startsWith('+')) L.push(G(l));
      else if (l.startsWith('-')) L.push(R(l));
      else L.push(D(l));
    }
  } else L.push('', D('No changes.'));
  diffCache = { key, ts: Date.now(), lines: L };
  return L;
}
function mergeLines(w) {
  const rows = mergeRows(), base = baseBranch();
  const L = [D(`worktrees vs ${base} · [ ] move · enter merge (asks first) · ready = agents done, committed, ahead`), ''];
  if (!rows.length) return [D('No extra worktrees. Agents started with isolation: worktree show up here.')];
  const colour = { ready: G, working: O, uncommitted: Y, empty: D };
  rows.forEach((r, i) => {
    const cur = i === ui.cursor.merge;
    const line = `${cur ? O('▌') : ' '}${colour[r.state]((r.state).padEnd(12))}${P(('⎇ ' + r.ref).padEnd(28).slice(0, 28))} ${G('↑' + r.ahead)} ${D('↓' + r.behind)}  ${r.dirty ? Y('dirty') : D('clean')}  ${D(`${r.agents} agents`)}${r.live ? O(` · ${r.live} live`) : ''}`;
    L.push(cur ? selBg(fit(line, w)) : line);
  });
  const ready = rows.filter((r) => r.state === 'ready');
  if (ready.length) L.push('', O('suggested'), ...ready.map((r) => D(`git merge --no-ff ${r.ref}`)));
  return L;
}
function doMerge(r) {
  const main = worktrees()[0], base = baseBranch();
  if (git(['status', '--porcelain', '-uno'], main.path)) return R(`${base} worktree has uncommitted changes; merge cancelled`);
  if (git(['rev-parse', '--abbrev-ref', 'HEAD'], main.path) !== base) return R(`main worktree is not on ${base}`);
  try {
    execFileSync('git', ['merge', '--no-ff', '--no-edit', r.ref], { cwd: main.path, stdio: 'pipe', timeout: 30000 });
    mergeCache.ts = 0; diffCache.ts = 0;
    return G(`merged ${r.ref} into ${base}`);
  } catch (e) {
    git(['merge', '--abort'], main.path);
    return R(`merge of ${r.ref} failed (conflicts?) and was aborted`);
  }
}


// ---------------- loop mode (.loop/*.md) ----------------
function mdTables(md) {
  const out = [], L = md.split('\n');
  for (let i = 0; i < L.length - 1; i++) {
    if (!/^\s*\|/.test(L[i]) || !/^\s*\|[\s:|-]+\|\s*$/.test(L[i + 1])) continue;
    const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    const h = cells(L[i]).map((x) => x.toLowerCase());
    const rows = [];
    let j = i + 2;
    for (; j < L.length && /^\s*\|/.test(L[j]); j++) { const c = cells(L[j]); rows.push(Object.fromEntries(h.map((k, x) => [k, c[x] ?? '']))); }
    out.push({ h, rows }); i = j - 1;
  }
  return out;
}
let loopCache = { ts: 0, v: null };
function loopState() {
  if (Date.now() - loopCache.ts < 1500) return loopCache.v;
  const dir = path.join(worktrees()[0]?.path || ROOT, '.loop');
  const rd = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
  const g = rd('graph.md');
  if (!g) { loopCache = { ts: Date.now(), v: null }; return null; }
  const field = (k) => (g.match(new RegExp(`^${k}:\\s*(.+)$`, 'mi')) || [])[1]?.trim() || '';
  const nodesT = mdTables(g).find((t) => t.h.includes('id') && t.h.includes('status'));
  const rules = (g.split(/^##\s*Rules learned/mi)[1] || '').split('\n').filter((l) => /^\s*-/.test(l)).map((l) => l.replace(/^\s*-\s*/, ''));
  const prog = rd('progress.md');
  const v = { dir, task: (g.match(/^#\s*Graph:\s*(.+)$/mi) || [])[1] || '', status: field('status'), output: field('output'), limit: field('limit'),
    nodes: nodesT?.rows || [], rules,
    metrics: mdTables(rd('baseline.md'))[0]?.rows || [], checks: mdTables(rd('checks.md'))[0]?.rows || [], dead: mdTables(rd('deadends.md'))[0]?.rows || [],
    next: (prog.match(/^next:\s*(.+)$/mi) || [])[1]?.trim() || '', updated: (prog.match(/^updated:\s*(.+)$/mi) || [])[1]?.trim() || '' };
  loopCache = { ts: Date.now(), v };
  return v;
}
function graphLines(w) {
  const lp = loopState();
  if (!lp) return [D('No loop running in this repo.'), '', D('Start one in Claude Code:  /switchyard:loop <task>'), D('It writes .loop/graph.md, baseline.md, checks.md, deadends.md and progress.md, which show up here live.')];
  const stCol = { todo: D, running: O, gated: Y, passed: G, failed: R, blocked: R };
  const stIc = { todo: '○', running: SPIN[frameNo % 4], gated: '◆', passed: '✓', failed: '✗', blocked: '■' };
  const L = [];
  const statusC = { 'awaiting-approval': Y, running: O, stopped: G, mapping: P }[lp.status] || D;
  L.push(`${O(bold('loop'))} ${Wh(lp.task)}`);
  L.push(`${statusC(lp.status || '?')}${lp.output ? D(' · output ') + lp.output : ''}${lp.limit ? D(' · limit ') + lp.limit : ''}${lp.next ? D(' · next ') + O(lp.next) : ''}${lp.updated ? D(' · updated ' + lp.updated) : ''}`);
  if (lp.status === 'awaiting-approval') L.push(Y('Graph is waiting for your approval in the Claude Code chat.'));
  const cnt = (s) => lp.nodes.filter((n) => n.status === s).length;
  L.push(D(`${lp.nodes.length} nodes · `) + [G(cnt('passed') + ' passed'), O(cnt('running') + ' running'), Y(cnt('gated') + ' gated'), R(cnt('failed') + cnt('blocked') + ' failed/blocked'), D(cnt('todo') + ' todo')].join(D(' · ')));
  if (lp.metrics.length) {
    L.push('', O('baseline → current'));
    for (const m of lp.metrics) {
      const b = parseFloat(m.baseline), c = parseFloat(m.current), hi = !/lower/i.test(m.better || 'higher');
      let arrow = D('·');
      if (!isNaN(b) && !isNaN(c) && b !== c) arrow = (c > b) === hi ? G(c > b ? '▲' : '▼') : R(c > b ? '▲' : '▼');
      const delta = !isNaN(b) && !isNaN(c) ? D(` (${c - b >= 0 ? '+' : ''}${+(c - b).toFixed(3)})`) : '';
      L.push(`${arrow} ${(m.metric || '').padEnd(28).slice(0, 28)} ${D(m.baseline || '-')} ${D('→')} ${Wh(m.current || '-')}${delta} ${D(m.better ? m.better + ' is better' : '')}`);
    }
  }
  const live = new Map();
  for (const n of nodes) { const m = n.title.match(/^node:([\w.-]+)/); if (m) live.set(m[1], n); }
  const byNode = (id) => lp.checks.filter((c) => c.node === id);
  L.push('', O('nodes'));
  const ids = new Set(lp.nodes.map((n) => n.id));
  const depth = new Map();
  const dOf = (id, seen = new Set()) => { if (depth.has(id)) return depth.get(id); if (seen.has(id)) return 0; seen.add(id); const nd = lp.nodes.find((n) => n.id === id); const ns = (nd?.needs || '').split(',').map((x) => x.trim()).filter((x) => ids.has(x)); const d = ns.length ? 1 + Math.max(...ns.map((x) => dOf(x, seen))) : 0; depth.set(id, d); return d; };
  const sorted = [...lp.nodes].sort((a, b) => dOf(a.id) - dOf(b.id));
  let lastD = -1;
  for (const n of sorted) {
    const d = dOf(n.id);
    if (d !== lastD) { lastD = d; L.push(D(`  stage ${d}${d ? '' : '  (no dependencies, parallel)'}`)); }
    const st = (n.status || 'todo').toLowerCase(), col = stCol[st] || D;
    const ch = byNode(n.id), pass = ch.filter((c) => /pass/i.test(c.verdict)).length, fail = ch.filter((c) => /fail/i.test(c.verdict)).length, unr = ch.filter((c) => /unresolved/i.test(c.verdict)).length;
    const ag = live.get(n.id);
    L.push(`  ${col(stIc[st] || '·')} ${Wh(n.id.padEnd(14).slice(0, 14))} ${n.job || ''}${n.needs && n.needs !== '-' ? D('  ← ' + n.needs) : ''}`);
    const meta = [col(st), +n.attempts ? (+n.attempts >= 3 ? R : D)(`attempt ${n.attempts}/3`) : '', ch.length ? `${G(pass + '✓')} ${R(fail + '✗')} ${Y(unr + '?')}` : '', n.check ? D('check: ' + n.check) : '', ag ? O(`agent ${ag.status} ${ag.start ? fmtDur((ag.end || Date.now()) - ag.start) : ''}`) : ''].filter(Boolean);
    L.push('      ' + meta.join(D(' · ')));
    for (const c of ch.filter((c) => !/pass/i.test(c.verdict))) L.push('      ' + (/fail/i.test(c.verdict) ? R('✗ ') : Y('? ')) + c.requirement + (c.evidence ? D('  ' + c.evidence) : ''));
  }
  if (lp.dead.length) { L.push('', R('dead ends') + D(`  ${lp.dead.length} logged, never retried without a new reason`)); for (const d of lp.dead.slice(-8)) L.push(`  ${R('✗')} ${Wh(d.node || '')} ${d.tried || ''}${d.why ? D('  · ' + d.why) : ''}`); }
  if (lp.rules.length) { L.push('', G('rules learned')); for (const r of lp.rules.slice(-8)) wrap(r, w - 4).forEach((l, i) => L.push((i ? '    ' : '  • ') + l)); }
  return L;
}


// ---------------- timeline (swimlanes on one time axis) ----------------
function timelineLines(w) {
  const vis = visibleNodes().filter((n) => n.start);
  if (!vis.length) return [D('No agents with a start time yet.')];
  const now = Date.now();
  const t0 = Math.min(...vis.map((n) => n.start)), t1 = Math.max(now, ...vis.map((n) => n.end || now));
  const LBL = Math.min(30, Math.max(14, Math.floor(w * 0.3))), DUR = 8, lane = Math.max(10, w - LBL - DUR - 3);
  const x = (t) => Math.max(0, Math.min(lane - 1, Math.floor((t - t0) / Math.max(1, t1 - t0) * (lane - 1))));
  const col = { running: O, waiting: Y, done: G, error: R, idle: D, yours: B };
  const L = [];
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ pos: Math.round(f * (lane - 1)), label: clock(t0 + f * (t1 - t0)) }));
  let axis = ' '.repeat(lane);
  for (const t of ticks) { const p = Math.min(t.pos, lane - 5); axis = axis.slice(0, p) + t.label + axis.slice(p + 5); }
  L.push(D(' '.repeat(LBL + 1) + axis.slice(0, lane)));
  L.push(D(' '.repeat(LBL + 1) + ticks.reduce((a, t) => { const p = t.pos; return a.slice(0, p) + '┬' + a.slice(p + 1); }, '─'.repeat(lane))));
  const live = vis.filter((n) => n.status === 'running' || n.status === 'waiting').length;
  for (const n of vis) {
    const a = x(n.start), b = Math.max(a, x(n.end || now));
    const c = col[n.status] || D;
    const isLive = !n.end;
    let bar = ' '.repeat(a) + c((n.kind === 'session' ? '═' : '━').repeat(Math.max(0, b - a)) + (isLive ? (n.status === 'running' ? SPIN[frameNo % 4] : '◷') : n.status === 'error' ? '✗' : '●'));
    const pad = Math.max(0, lane - b - 1);
    bar += ' '.repeat(pad);
    const name = (n.kind === 'session' ? '● ' : '  '.repeat(Math.max(0, n.depth - 1))) + n.title;
    const label = n.key === ui.sel ? O('▌') + Wh(fit(name, LBL - 1)) : ' ' + fit(name, LBL - 1);
    const row = `${label} ${bar} ${D(fmtDur((n.end || now) - n.start).padStart(DUR))}`;
    L.push(n.key === ui.sel ? selBg(row) : row);
  }
  L.push('', D(`${vis.length} lanes · ${live} live · span ${fmtDur(t1 - t0)} · `) + [O('━ running'), Y('━ waiting'), G('━ done'), R('━ failed'), D('═ session')].join(D(' · ')));
  return L;
}

// ---------------- frame ----------------
const pendingOf = () => nodes.filter((n) => n.kind === 'session' && n.T?.live).flatMap((n) => n.T.live.pending.map((p) => ({ ...p, n })));
function attentionBar() {
  const items = [];
  for (const p of pendingOf()) items.push(Y(`◆ ${p.tool} ${clean(p.summary).slice(0, 40)}`) + ' ' + Y(`waiting ${fmtDur(Date.now() - p.since)}`));
  for (const n of nodes) {
    if (n.status === 'error') items.push(R('✗ ' + n.title) + ' ' + D(firstLine(n.call?.noteText || n.call?.step.result || 'failed').slice(0, 40)));
    else if (n.status === 'yours') items.push(B('? ' + n.title.slice(0, 30)) + ' ' + D('waiting for your reply'));
  }
  for (const r of mergeRows()) if (r.state === 'ready') items.push(G('✓ ⎇ ' + r.ref) + ' ' + D('ready to merge'));
  const lp = loopState();
  if (lp?.status === 'awaiting-approval') items.push(O('◆ loop graph awaiting your approval'));
  for (const r of lp?.nodes || []) if (r.status === 'blocked') items.push(R('■ node ' + r.id) + ' ' + D('blocked'));
  const waiting = nodes.filter((n) => n.status === 'waiting').length;
  if (waiting) items.push(Y(`◷ ${waiting} waiting on agents`));
  return O(bold('needs you ')) + (items.length ? items.join(D('   ')) : D('nothing right now'));
}
// Who a message typed in the TUI goes to: the selected session's main chat, or the selected subagent.
function chatTarget(n = selNode()) {
  if (!n) return null;
  let root = n; while (root.parent) root = root.parent;
  const sessionId = root.T?.id;
  if (!sessionId) return null;
  if (n.kind === 'session') return { sessionId, agentId: null, title: n.title };
  const agentId = n.T?.id?.replace(/^agent-/, '') || n.call?.step?.tur?.agentId || null;
  return agentId ? { sessionId, agentId, title: n.title } : null;
}
// Messages for a session go to its inbox file; that session's switchyard mod delivers them.
const INBOX_DIR = path.join(CACHE, 'inbox');
function sendChat(target, text) {
  if (!target || !text.trim()) return R('nothing to send');
  try {
    fs.mkdirSync(INBOX_DIR, { recursive: true });
    fs.appendFileSync(path.join(INBOX_DIR, target.sessionId + '.jsonl'), JSON.stringify({ to: target.agentId || 'main', text, ts: Date.now() }) + '\n');
    return G(`sent to ${target.agentId ? target.title : 'the main chat'}`) + D(' (delivered by that session\'s switchyard pane)');
  } catch (e) { return R('could not send: ' + e.message); }
}
// A long or multi-line paste shows as one chip; the whole text is still sent.
const shownInput = (t) => { const nl = t.split('\n').length; return t.length > 200 ? D(`[pasted ${nl} lines · ${t.length} chars] `) + t.split('\n').at(-1).slice(-60) : t.split('\n').join(D(' ↵ ')); };
function frame(W, H) {
  const lines = [];
  const main = nodes.find((n) => n.kind === 'session');
  const cnt = (s) => nodes.filter((n) => n.kind === 'agent' && n.status === s).length;
  const agents = nodes.filter((n) => n.kind === 'agent').length;
  const lv = main?.T?.live;
  const ctxPct = lv?.context?.pct != null ? Math.min(100, Math.round(lv.context.pct)) : main?.T?.ctx ? Math.min(100, Math.round(main.T.ctx / ctxWindow(main.T) * 100)) : null;
  const usd = lv?.cost?.usd ?? main?.T?.costUsd;
  const limits = (lv?.limits || []).map((l) => `${({ five_hour: '5h', seven_day: '7d' })[l.kind] || l.kind} ${(l.pct >= 90 ? R : l.pct >= 70 ? Y : (x) => x)(Math.round(l.pct) + '%')}` + (l.resetsAt ? D(' ↻' + fmtDur(Date.parse(l.resetsAt) - Date.now())) : '')).join(D(' · '));
  const repo = path.basename(worktrees()[0]?.path || ROOT);
  lines.push([O(bold('✻ switchyard')), main?.T?.model ? main.T.model.replace(/^claude-/, '') : '', repo + ' ' + P(baseBranch()),
    `${nodes.filter((n) => n.kind === 'session').length} sessions · ${worktrees().length || 1} worktrees`,
    ctxPct != null ? 'ctx ' + (ctxPct >= 85 ? R : ctxPct >= 65 ? Y : O)('█'.repeat(Math.round(ctxPct / 10))) + D('░'.repeat(10 - Math.min(10, Math.round(ctxPct / 10))) + ` ${ctxPct}%`) : '',
    usd != null ? O('$' + usd.toFixed(2)) + (lv ? '' : D(' (transcript)')) : '',
    limits,
    `${O(cnt('running') + ' working')} ${D('·')} ${Y(cnt('waiting') + ' waiting')} ${D('·')} ${G(cnt('done') + ' done')} ${D('·')} ${R(cnt('error') + ' failed')} ${D(`/ ${agents}`)}`,
    D(scope === 'repo' ? 'scope: repo' : 'scope: current') + (aiBusy ? O(' · haiku ' + SPIN[frameNo % 4]) : '')].filter(Boolean).join(D(' │ ')));
  lines.push(attentionBar());
  const bodyH = H - 5;
  const LW = ui.zoom ? 0 : Math.max(28, Math.min(52, Math.round(W * 0.3)));
  const RW = W - LW - (LW ? 3 : 1);
  lines.push(D('─'.repeat(W)));
  // left: tree
  const vis = visibleNodes();
  if (!vis.find((n) => n.key === ui.sel) && vis[0]) ui.sel = vis[0].key;
  const left = [], leftKeys = [];
  let lastWt = null;
  const selRowIdx = { i: 0 };
  for (const n of vis) {
    const wk = n.wt?.path || '-';
    if (ui.group === 'wt' && wk !== lastWt) {
      lastWt = wk;
      const inW = vis.filter((x) => (x.wt?.path || '-') === wk);
      left.push(P('⎇ ' + wtLabel(n.wt)) + D(`  ${inW.filter((x) => x.status === 'running').length}/${inW.length} live`)); leftKeys.push(null);
    }
    const el = n.start ? D(' ' + fmtDur((n.end || Date.now()) - n.start)) : '';
    const ind = n.kind === 'session' ? '' : '  '.repeat(Math.max(0, n.depth - 1)) + D('└ ');
    const ic = n.kind === 'session' ? (n.status === 'running' ? O('●') : n.status === 'yours' ? B('●') : D('●')) : icon(n);
    const label = n.kind === 'session' ? Wh(n.title) : n.title;
    const row = `${ind}${ic} ${label}${n.call?.iso ? P(' ⎇') : ''}${el}`;
    leftKeys.push(n.key);
    if (n.key === ui.sel) { selRowIdx.i = left.length; left.push(selBg(fit(O('▌') + row, LW))); }
    else if (ui.hover && ui.hover.key === n.key) left.push(selBg(fit(D('▏') + row, LW)));
    else left.push(' ' + row);
  }
  if (!vis.length) left.push(D(ui.filter || ui.attention ? ' no matches' : ' no sessions'));
  ui.treeTop = Math.min(Math.max(0, ui.treeTop || 0), Math.max(0, left.length - bodyH));
  if (selRowIdx.i < ui.treeTop) ui.treeTop = selRowIdx.i;
  if (selRowIdx.i >= ui.treeTop + bodyH) ui.treeTop = selRowIdx.i - bodyH + 1;
  const leftShown = left.slice(ui.treeTop, ui.treeTop + bodyH);
  ui.hit = { LW, treeKeys: leftKeys.slice(ui.treeTop, ui.treeTop + bodyH), top: 3 }; // for clicks and hover
  // right: tabs + content
  const n = selNode();
  const tabs = VIEWS.map((v, i) => v === ui.view ? O(bold(`[${i + 1} ${v}]`)) : D(` ${i + 1} ${v} `)).join(' ');
  const right = [tabs + '  ' + D(n ? (n.kind === 'session' ? 'session' : n.call?.type || 'agent') + ' · ' : '') + Wh(n?.title || '')];
  const cw = RW - 1;
  let content, idx = null;
  if (ui.view === 'summary') content = summaryLines(n, cw);
  else if (ui.view === 'trace') { const t = traceLines(n, cw); content = t.L; idx = t.idx; }
  else if (ui.view === 'diff') content = diffLines(n, cw);
  else if (ui.view === 'merge') content = mergeLines(cw);
  else if (ui.view === 'graph') content = graphLines(cw);
  else content = timelineLines(cw);
  const bar = ui.view === 'trace' ? chatTarget(n) : null; // the message bar under a chat
  const ch = bodyH - 1 - (bar ? 3 : 0);
  const maxScroll = Math.max(0, content.length - ch);
  if (ui.view === 'trace' && ui.follow) ui.scroll.trace = maxScroll;
  if (ui.view === 'trace' && idx && ui.cursor.trace >= 0 && ui.ensureCursor) {
    const first = idx.indexOf(ui.cursor.trace), last = idx.lastIndexOf(ui.cursor.trace);
    if (first >= 0) { if (first < ui.scroll.trace) ui.scroll.trace = first; else if (last >= ui.scroll.trace + ch) ui.scroll.trace = Math.min(first, last - ch + 1); }
    ui.ensureCursor = false;
  }
  ui.scroll[ui.view] = Math.max(0, Math.min(ui.scroll[ui.view], maxScroll));
  ui.maxScroll = maxScroll; ui.pageH = ch;
  const shown = content.slice(ui.scroll[ui.view], ui.scroll[ui.view] + ch);
  right.push(...shown);
  if (bar) {
    while (right.length < 1 + ch) right.push('');
    const label = `message ${bar.agentId ? 'agent "' + bar.title.slice(0, 40) + '"' : 'the main chat'}`;
    const hint = ' · click or press i, then type below';
    right.push(O('╭' + '─'.repeat(Math.max(0, cw - 2)) + '╮'), O('│ ') + fit(O(bold('› ')) + Wh(label) + D(hint), Math.max(0, cw - 4)) + O(' │'), O('╰' + '─'.repeat(Math.max(0, cw - 2)) + '╯'));
    ui.chatRow = 1 + ch;
  } else ui.chatRow = -1;
  const pct = maxScroll ? D(` ${Math.round(ui.scroll[ui.view] / maxScroll * 100)}%`) : '';
  for (let i = 0; i < bodyH; i++) {
    const l = LW ? fit(leftShown[i] || '', LW) + D(' │ ') : ' ';
    lines.push(l + fit(right[i] || '', RW));
  }
  lines.push(D('─'.repeat(Math.max(0, W - vlen(pct) - 1))) + pct);
  if (ui.input?.kind === 'chat') lines.push(O(bold(`message ${ui.input.target.agentId ? ui.input.target.title.slice(0, 40) : 'main chat'} › `)) + shownInput(ui.input.text) + '█' + D('   enter send · esc cancel'));
  else if (ui.input != null) lines.push(O(ui.input.kind === 'filter' ? 'filter agents › ' : 'search trace › ') + ui.input.text + '█' + D('   enter apply · esc cancel'));
  else if (ui.hover?.hint) lines.push(O('click ') + D(ui.hover.hint));
  else if (ui.confirm) lines.push(Y(ui.confirm.text) + D('  y / n'));
  else if (ui.msg) lines.push(ui.msg);
  else {
    const k = (a, b) => O(a) + ' ' + D(b);
    // full screen in Claude Code: the chat box below has the keys until the TUI is clicked
    if (ui.wasFull) { lines.push(O('click here') + D(' to go back to full screen · ') + [k('↑↓', 'select'), k('1-6', 'view'), k('i', 'message')].join('  ')); return lines.slice(0, H); }
    if (ui.chatbox) { lines.push([k('click', 'a session or agent to open its chat'), k('double-click', 'a file to open it'), k('click', 'the TUI for its keys, the box to type'), k('Esc', 'dock beside the chat')].join('  ')); return lines.slice(0, H); }
    lines.push([k('i', 'message'), k('↑↓', 'select'), k('1-6/tab', 'view'), k('[ ]', 'step'), k('enter', 'expand'), k('t', ui.tools ? 'hide tools' : 'show tools'), k('f', ui.follow ? 'follow on' : 'follow off'), k('s', 'summarize'), k('a', ui.attention ? 'all' : 'attention'), k('/', 'filter'), k('?', 'search'), k('w', 'group'), k('S', 'scope'), k('z', 'zoom'), k('esc', 'main'), k('q', 'quit')].join('  '));
  }
  return lines.slice(0, H);
}

// ---------------- run loop ----------------
let pending = false;
function schedule() { if (ONCE || pending) return; pending = true; setImmediate(() => { pending = false; draw(); }); }
// Redraw only the lines that changed since the last frame; clearScreen() forces a full redraw.
let prevFrame = [];
function clearScreen() { prevFrame = []; process.stdout.write('\x1b[2J'); }
// One frame line as styled runs: [[text, styleIndex], ...] against a shared style table [[fg, bold, dim, inverse, href?]];
// href is an OSC 8 link's target, which the pane draws as a Link so Cmd+click opens the file.
function toRuns(lines) {
  const styles = [], ids = new Map();
  const sid = (st) => { const k = st.join('|'); if (!ids.has(k)) { ids.set(k, styles.length); styles.push(st); } return ids.get(k); };
  const out = lines.map((l) => {
    let fgc = null, b = false, d = false, inv = false, href = ''; const runs = [];
    for (const part of l.split(/(\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b]*\x1b\\)/)) {
      const o = part.match(/^\x1b\]8;;([^\x1b]*)\x1b\\$/);
      if (o) { href = o[1]; continue; }
      const m = part.match(/^\x1b\[([0-9;]*)m$/);
      if (!m) { if (part) { const id = sid(href ? [fgc, b, d, inv, href] : [fgc, b, d, inv]); const last = runs.at(-1); if (last && last[1] === id) last[0] += part; else runs.push([part, id]); } continue; }
      const c = m[1].split(';').map(Number);
      for (let i = 0; i < c.length; i++) {
        const x = c[i] || 0;
        if (x === 0) { fgc = null; b = d = inv = false; }
        else if (x === 1) b = true; else if (x === 2) d = true; else if (x === 22) b = d = false;
        else if (x === 7) inv = true; else if (x === 27) inv = false; else if (x === 39) fgc = null;
        else if (x === 38 && c[i + 1] === 2) { fgc = '#' + c.slice(i + 2, i + 5).map((v) => v.toString(16).padStart(2, '0')).join(''); i += 4; }
      }
    }
    return runs;
  });
  return { styles, lines: out };
}
function draw() {
  if (SERVE) {
    const drawn = frame(serveSize.W, serveSize.H).map((l) => fit(l, serveSize.W));
    ui.lastText = drawn.map(strip);
    const f = toRuns(drawn);
    let msg = JSON.stringify({ t: 'frame', ...f, sel: chatTarget() });
    if (msg.length > 90000) msg = JSON.stringify({ t: 'frame', styles: [[null, false, false, false]], lines: f.lines.map((r) => [[r.map((x) => x[0]).join(''), 0]]) }); // the pane's 100k limit
    if (msg !== prevFrame[0]) { prevFrame = [msg]; process.stdout.write(msg + '\n'); }
    return;
  }
  const W = process.stdout.columns || 120, H = process.stdout.rows || 40;
  const lines = frame(W, H).map((l) => fit(l, W) + '\x1b[0m');
  let out = '';
  for (let i = 0; i < lines.length; i++) if (lines[i] !== prevFrame[i]) out += `\x1b[${i + 1};1H` + lines[i];
  if (lines.length < prevFrame.length) out += `\x1b[${lines.length + 1};1H\x1b[J`;
  prevFrame = lines;
  if (out) process.stdout.write(out);
  if (ui.view === 'summary') { const n = selNode(); if (n && n.T) maybeSummarize(n, false); }
}
// Parsing runs in a worker thread so keys never wait on it; the main thread keeps a copy of each transcript
// state (sent again only when it changed) and rebuilds the node links from keys.
let parser = null;
const tcache = new Map();
function applyTree(m) {
  for (const [f, T] of m.ts) tcache.set(f, T);
  const list = m.nodes.map((n) => ({ ...n, T: n.tf ? tcache.get(n.tf) || null : null }));
  const by = new Map(list.map((n) => [n.key, n]));
  for (const n of list) { n.parent = n.pk ? by.get(n.pk) : undefined; n.children = n.ck.map((k) => by.get(k)).filter(Boolean); }
  nodes = list; byKey = by;
}
function serializeTree(sent) {
  const ts = [];
  for (const n of nodes) {
    if (!n.T) continue;
    const v = `${n.T.rev}:${n.T.mtime}:${n.T.live?.updatedAt || 0}`;
    if (sent.get(n.T.file) !== v) { sent.set(n.T.file, v); ts.push([n.T.file, n.T]); }
  }
  const slim = nodes.map((n) => ({ key: n.key, kind: n.kind, call: n.call, title: n.title, depth: n.depth, wt: n.wt, status: n.status, start: n.start, end: n.end,
    inferred: n.inferred, liveAgent: n.liveAgent, tf: n.T?.file, pk: n.parent?.key, ck: n.children.map((c) => c.key) }));
  return { ts, nodes: slim, sig: slim.map((n) => `${n.key}:${n.status}:${n.inferred}:${n.end}`).join('|') };
}
function runParser() {
  const sent = new Map();
  let lastSig = '', builds = 0, timer = null;
  const build = () => {
    timer = null;
    WATCH.sweep = ++builds % 30 === 0;
    buildTree();
    WATCH.sweep = false;
    watchDirs([...new Set(nodes.filter((n) => n.kind === 'session').map((n) => path.dirname(n.T.file)))], kick);
    const m = serializeTree(sent);
    if (m.ts.length || m.sig !== lastSig) { lastSig = m.sig; parentPort.postMessage(m); }
  };
  const kick = () => { if (!timer) timer = setTimeout(build, 50); };
  parentPort.on('message', (msg) => {
    if (msg.scope) scope = msg.scope;
    if (msg.refresh) { wtCache.ts = 0; WATCH.sweep = true; }
    sent.clear(); lastSig = ''; kick();
  });
  build();
  setInterval(kick, 1000); // statuses depend on time even when no file changes
}
function startParser() {
  try {
    parser = new Worker(fileURLToPath(import.meta.url), { workerData: { role: 'parser' }, argv: process.argv.slice(2) });
    parser.on('message', (m) => { applyTree(m); if (!byKey.has(ui.sel)) ui.sel = nodes.find((n) => n.kind === 'session')?.key; schedule(); });
    parser.on('error', () => { parser = null; }); // fall back to parsing on the main thread
  } catch { parser = null; }
}
function rebuild(msg = {}) { if (parser) parser.postMessage(msg); else buildTree(); }
function tick() { frameNo++; if (!parser) buildTree(); draw(); }

// Message the selected chat: in the pane, for a chat of its own session, Claude Code's prompt is the box
// (the pane fills it with @agent); otherwise the TUI's own input line, delivered through the inbox.
function chatAction() {
  const target = chatTarget();
  if (!target) { ui.msg = Y('select a session or agent to message'); return; }
  ui.view = 'trace';
  if (SERVE && target.sessionId === OWN_SESSION) { process.stdout.write(JSON.stringify({ t: 'compose', target }) + '\n'); ui.msg = O('type your message below, Enter sends'); return; }
  ui.input = { kind: 'chat', text: '', target };
}
// A click at cell (x, y) of the last frame: a tree row opens that session's or agent's chat (trace);
// a tab label switches to that tab.
function clickAt(x, y) {
  const h = ui.hit; if (!h) return;
  const row = y - h.top;
  if (row < 0) return;
  if (ui.chatRow >= 0 && row >= ui.chatRow && row <= ui.chatRow + 2 && x > h.LW) { chatAction(); return; }
  if (h.LW && x < h.LW) {
    const key = h.treeKeys[row]; if (!key) return;
    ui.sel = key; ui.view = 'trace'; ui.follow = true; ui.cursor.trace = -1; ui.scroll.summary = 0; ui.scroll.diff = 0;
    return;
  }
  if (row === 0) {
    let pos = h.LW ? h.LW + 3 : 1;
    for (const v of VIEWS) { const len = v.length + 4; if (x >= pos && x < pos + len) { ui.view = v; return; } pos += len + 1; }
  }
}
function hoverAt(x, y) {
  const h = ui.hit; ui.hover = null; if (!h) return;
  const row = y - h.top;
  if (row < 0) return;
  if (ui.chatRow >= 0 && row >= ui.chatRow && row <= ui.chatRow + 2 && x > h.LW) { ui.hover = { hint: 'write a message to this chat' }; return; }
  if (h.LW && x < h.LW) {
    const key = h.treeKeys[row], n = key && byKey.get(key);
    if (n) ui.hover = { key, hint: `open the chat of ${n.kind === 'session' ? 'session' : 'agent'} "${n.title.slice(0, 50)}" · ${stLabel(n)}${n.start ? ' · ' + fmtDur((n.end || Date.now()) - n.start) : ''}` };
    return;
  }
  if (row === 0) {
    let pos = h.LW ? h.LW + 3 : 1;
    for (const v of VIEWS) { const len = v.length + 4; if (x >= pos && x < pos + len) { ui.hover = { hint: `${v} tab` }; return; } pos += len + 1; }
  }
}
const IS_MAIN = isMainThread && (() => { try { return fs.realpathSync(process.argv[1] || '') === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
export { orderGroups, fileAt, link, editorUrl, toRuns, clickAt, hoverAt, chatTarget, sendChat, redact, clean, fit, wrap, vlen, strip, newT, ingest, todosOf, isBgLaunch, isBgStep, ctxWindow, projectDirs, computeStatus, readLive, mdTables, humanize, argSummary, fmtDur, slug };
if (IS_MAIN) {
  if (ONCE) {
    buildTree();
    const vis = visibleNodes();
    const sel = +opt('--select', 0); if (vis[sel]) ui.sel = vis[sel].key;
    ui.view = opt('--view', 'summary');
    ui.follow = !flag('--no-follow');
    if (flag('--hide-tools')) ui.tools = false;
    if (opt('--expand')) { const n = selNode(); if (n?.T) ui.expanded.add(n.T.file + ':' + opt('--expand')); ui.cursor.trace = +opt('--expand'); }
    const W = +opt('--width', 140), H = +opt('--height', 40);
    const out = frame(W, H).map((l) => fit(l, W) + '\x1b[0m').join('\n');
    process.stdout.write((flag('--plain') ? strip(out) : out) + '\n');
    process.exit(0);
  }
  if (!SERVE && !process.stdin.isTTY) { console.error('switchyard watch needs an interactive terminal (or use --once).'); process.exit(1); }
  process.on('SIGINT', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
  process.stdin.setEncoding('utf8');
  if (SERVE) {
    // ClientKeyEvent names to the raw keys onKey reads
    const KEYS = { up: '\x1b[A', down: '\x1b[B', left: '\x1b[D', right: '\x1b[C', pageup: '\x1b[5~', pagedown: '\x1b[6~', return: '\r', enter: '\r', tab: '\t', backspace: '\x7f', delete: '\x7f', escape: '\x1b', space: ' ' };
    let buf = '';
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      const parts = buf.split('\n'); buf = parts.pop();
      for (const line of parts) {
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.size) {
          serveSize.W = Math.max(40, m.size[0] | 0); serveSize.H = Math.max(10, m.size[1] | 0);
          // with a chat box (full screen), a much narrower region means a prompt moved the pane aside
          if (ui.chatbox) { ui.maxW = Math.max(ui.maxW || 0, serveSize.W); ui.wasFull = serveSize.W < ui.maxW * 0.8; }
          prevFrame = []; draw();
        }
        if ('chatbox' in m) { ui.chatbox = !!m.chatbox; ui.wasFull = false; ui.maxW = serveSize.W; draw(); }
        if (Array.isArray(m.click)) { ui.hover = null; clickAt(m.click[0] | 0, m.click[1] | 0); draw(); }
        if (Array.isArray(m.hover)) { hoverAt(m.hover[0] | 0, m.hover[1] | 0); draw(); }
        if (m.leave) { ui.hover = null; draw(); }
        // a line from the pane (a command's error or output) where the full TUI hides the transcript; it fades after 8s
        if (typeof m.note === 'string') { const note = (m.isError ? R : O)(m.note); ui.msg = note; draw(); setTimeout(() => { if (ui.msg === note) { ui.msg = ''; draw(); } }, 8000); }
        if (Array.isArray(m.open)) { // double-click or modifier-click in the pane: open the file under the pointer
          const hit = fileAt(ui.lastText?.[m.open[1] | 0], m.open[0] | 0);
          if (hit) { process.stdout.write(JSON.stringify({ t: 'open', ...hit, editor: EDITOR }) + '\n'); ui.msg = O('opening ') + path.basename(hit.path); }
          else ui.msg = D('no file there');
          draw();
        }
        if (typeof m.key === 'string') {
          const k = m.ctrl && m.key.length === 1 ? String.fromCharCode(m.key.toLowerCase().charCodeAt(0) - 96) : m.shift && m.key === 'tab' ? '\x1b[Z' : KEYS[m.key] ?? m.key;
          onKey(k);
        }
      }
    });
    process.stdin.on('end', () => process.exit(0)); // the pane went away
  } else {
    const restore = () => { process.stdout.write('\x1b[?2004l\x1b[?25h\x1b[?1049l'); try { process.stdin.setRawMode(false); } catch {} };
    process.on('exit', restore);
    process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[?2004h'); clearScreen(); // 2004: bracketed paste
    process.stdin.setRawMode(true);
    process.stdout.on('resize', () => { clearScreen(); draw(); });
  }

  function moveSel(d) {
    const vis = visibleNodes(); if (!vis.length) return;
    let i = vis.findIndex((n) => n.key === ui.sel); i = Math.max(0, Math.min(vis.length - 1, (i < 0 ? 0 : i) + d));
    ui.sel = vis[i].key; ui.cursor.trace = -1; ui.scroll.summary = 0; ui.scroll.diff = 0; ui.follow = true;
  }
  function stepCursor(d) {
    if (ui.view === 'merge') { const r = mergeRows(); ui.cursor.merge = Math.max(0, Math.min(r.length - 1, ui.cursor.merge + d)); return; }
    const n = selNode(); if (!n?.T) return;
    const ok = n.T.steps.map((s, i) => [s, i]).filter(([s]) => ui.tools || s.role !== 'tool').map(([, i]) => i);
    if (!ok.length) return;
    let p = ok.indexOf(ui.cursor.trace);
    p = p < 0 ? (d > 0 ? 0 : ok.length - 1) : Math.max(0, Math.min(ok.length - 1, p + d));
    ui.cursor.trace = ok[p]; ui.follow = false; ui.ensureCursor = true; if (ui.view !== 'trace') ui.view = 'trace';
  }
  function scrollBy(d) { ui.scroll[ui.view] = Math.max(0, (ui.scroll[ui.view] || 0) + d); if (ui.view === 'trace') ui.follow = ui.scroll.trace + d >= ui.maxScroll && d > 0; }

  if (!SERVE) process.stdin.on('data', onKey);
  function onKey(key) {
    ui.msg = '';
    if (key.startsWith('\x1b[200~') || ui.pasting) { // bracketed paste, possibly split across reads; newlines kept
      if (!ui.input) { const target = chatTarget(); if (!target) { ui.msg = Y('select a session or agent to message'); ui.pasting = !key.includes('\x1b[201~'); return draw(); } ui.input = { kind: 'chat', text: '', target }; }
      ui.pasting = !key.includes('\x1b[201~');
      ui.input.text += key.replace('\x1b[200~', '').replace('\x1b[201~', '').replace(/\r\n?/g, '\n');
      return draw();
    }
    if (ui.input) {
      const inp = ui.input;
      if (inp.kind === 'chat') { // the same editing keys as Claude Code's prompt
        if (key === '\x1b\r' || key === '\x1b[13;2u' || key === '\x1b[27;2;13~' || key === '\n') { inp.text += '\n'; return draw(); } // Shift/Alt+Enter: new line
        if (key === '\r' && inp.text.endsWith('\\')) { inp.text = inp.text.slice(0, -1) + '\n'; return draw(); } // \ then Enter: new line
        if (key === '\x17' || key === '\x1b\x7f' || key === '\x08') { inp.text = inp.text.replace(/\S+\s*$|\s+$/, ''); return draw(); } // delete a word
        if (key === '\x15') { inp.text = inp.text.replace(/[^\n]*$/, ''); return draw(); } // clear the line (Cmd+Backspace in most Mac terminals)
      }
      if (key === '\r' && inp.kind === 'chat') {
        ui.input = null;
        if (SERVE) { process.stdout.write(JSON.stringify({ t: 'send', target: inp.target, text: inp.text }) + '\n'); ui.msg = D('sending…'); } // the pane delivers it
        else ui.msg = sendChat(inp.target, inp.text);
        return draw();
      }
      if (key === '\r') { if (inp.kind === 'filter') ui.filter = inp.text; else { ui.traceQ = inp.text; jumpSearch(1); } ui.input = null; }
      else if (key === '\x1b') ui.input = null;
      else if (key === '\x7f' || key === '\b') inp.text = inp.text.slice(0, -1);
      else if (key === '\x03') process.exit(0);
      else if (key >= ' ' && !key.startsWith('\x1b')) inp.text += key;
      if (inp.kind === 'filter' && ui.input) ui.filter = inp.text;
      return draw();
    }
    if (ui.confirm) {
      const c = ui.confirm; ui.confirm = null;
      if (key === 'y' || key === 'Y') ui.msg = c.run();
      else ui.msg = D('cancelled');
      return draw();
    }
    switch (key) {
      case 'q': case '\x03': process.exit(0); break;
      case '\x1b[A': case 'k': moveSel(-1); break;
      case '\x1b[B': case 'j': moveSel(1); break;
      case '\x1b[5~': case '\x15': scrollBy(-(ui.pageH || 20)); break;
      case '\x1b[6~': case '\x04': case ' ': scrollBy(ui.pageH || 20); break;
      case '\x1b[C': case 'l': scrollBy(3); break;
      case '\x1b[D': case 'h': scrollBy(-3); break;
      case 'g': ui.scroll[ui.view] = 0; ui.follow = false; break;
      case 'G': ui.scroll[ui.view] = 1e9; if (ui.view === 'trace') ui.follow = true; break;
      case '1': case '2': case '3': case '4': case '5': case '6': ui.view = VIEWS[+key - 1]; break;
      case '\t': ui.view = VIEWS[(VIEWS.indexOf(ui.view) + 1) % VIEWS.length]; break;
      case '\x1b[Z': ui.view = VIEWS[(VIEWS.indexOf(ui.view) + VIEWS.length - 1) % VIEWS.length]; break;
      case ']': case 'J': stepCursor(1); break;
      case '[': case 'K': stepCursor(-1); break;
      case '\r': {
        if (ui.view === 'merge') {
          const r = mergeRows()[ui.cursor.merge];
          if (r) ui.confirm = r.state === 'ready' ? { text: `merge ${r.ref} into ${baseBranch()} (--no-ff)?`, run: () => doMerge(r) } : null;
          if (r && !ui.confirm) ui.msg = Y(`${r.ref} is ${r.state}, not ready to merge`);
        } else {
          const n = selNode();
          if (n?.T && ui.cursor.trace >= 0) { const k = n.T.file + ':' + ui.cursor.trace; ui.expanded.has(k) ? ui.expanded.delete(k) : ui.expanded.add(k); ui.view = 'trace'; ui.ensureCursor = true; }
          else ui.view = 'trace';
        }
        break;
      }
      case 't': ui.tools = !ui.tools; break;
      case 'f': ui.follow = !ui.follow; break;
      case 'z': ui.zoom = !ui.zoom; clearScreen(); break;
      case 'w': ui.group = ui.group === 'wt' ? 'tree' : 'wt'; break;
      case 'a': ui.attention = !ui.attention; break;
      case 'S': scope = scope === 'repo' ? 'current' : 'repo'; rebuild({ scope }); break;
      case 's': { const n = selNode(); if (!AI) ui.msg = Y('AI summaries are off (SWITCHYARD_AI=0)'); else if (aiMissing) ui.msg = R('claude CLI not found on PATH'); else if (aiBusy) ui.msg = D('a summary is already running'); else if (n?.T) { ui.view = 'summary'; maybeSummarize(n, true); } break; }
      case '/': ui.input = { kind: 'filter', text: ui.filter }; break;
      case 'i': chatAction(); break;
      case '?': ui.input = { kind: 'search', text: ui.traceQ }; ui.view = 'trace'; break;
      case 'n': jumpSearch(1); break;
      case 'N': jumpSearch(-1); break;
      case 'r': wtCache.ts = 0; mergeCache.ts = 0; diffCache.ts = 0; rebuild({ refresh: true }); break;
      case '\x1b': {
        if (ui.filter) { ui.filter = ''; break; }
        if (ui.traceQ) { ui.traceQ = ''; break; }
        const m = nodes.find((x) => x.kind === 'session'); if (m) ui.sel = m.key;
        ui.view = 'trace'; ui.follow = true; ui.cursor.trace = -1; ui.attention = false; break;
      }
    }
    draw();
  }
  function jumpSearch(dir) {
    const n = selNode(); if (!n?.T || !ui.traceQ) return;
    const q = ui.traceQ.toLowerCase(), S = n.T.steps;
    const txt = (s) => (s.text || '') + ' ' + (s.name || '') + ' ' + (s.input ? JSON.stringify(s.input) : '') + ' ' + (s.result || '');
    for (let k = 1; k <= S.length; k++) {
      const i = ((ui.cursor.trace < 0 ? (dir > 0 ? -1 : 0) : ui.cursor.trace) + dir * k + S.length * 2) % S.length;
      if (txt(S[i]).toLowerCase().includes(q)) { ui.cursor.trace = i; ui.follow = false; ui.ensureCursor = true; ui.view = 'trace'; if (S[i].role === 'tool') ui.tools = true; return; }
    }
    ui.msg = Y(`no match for "${ui.traceQ}"`);
  }

  if (!flag('--no-worker')) startParser();
  if (!parser) buildTree();
  const first = nodes.find((n) => n.kind === 'session');
  if (first) ui.sel = first.key;
  draw();
  setInterval(tick, 1000);
}
if (!isMainThread && workerData?.role === 'parser') runParser();
