// Pure state for the in-session pane and its live file. No imports beyond redact: the mods runtime
// has no Node, and node --test runs this file as is.
import { redact } from '../scripts/redact.mjs';

export const LIVE_VERSION = 1;
export const WRITE_MS = 500; // live file: at most twice per second
export const HEARTBEAT_MS = 120e3; // rewrite an unchanged file so readers know the session is alive
export const STALE_MS = 24 * 3600e3;
const RECENT = 20;
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

const line1 = (s, n = 80) => {
  const t = redact(String(s ?? '')).split('\n').find((l) => l.trim())?.trim() || '';
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const hhmm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

/** One short line saying what a tool call does, masked. */
export function summarize(tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  const v = i.command ?? i.file_path ?? i.notebook_path ?? i.url ?? i.pattern ?? i.description ?? i.prompt ?? i.query
    ?? Object.values(i).find((x) => typeof x === 'string');
  return line1(v ?? '', 80) || String(tool);
}

export function initState(sessionId = null, cwd = null) {
  return {
    v: LIVE_VERSION, sessionId, cwd, updatedAt: 0, model: null, effort: null, mode: null,
    context: { tokens: null, window: null, pct: null, compactions: 0 },
    cost: { usd: null }, limits: [], pending: [], agents: [],
    turn: { running: false, startedAt: null, edits: 0, errors: 0 }, recent: [],
  };
}

const log = (s, now, text) => ({ ...s, recent: [...s.recent, `${hhmm(now)} ${line1(text, 100)}`].slice(-RECENT) });
const setAgent = (s, match, fn) => ({ ...s, agents: s.agents.map((a) => (match(a) ? fn(a) : a)) });
const agentStatus = (s, agentId) => (s.pending.some((p) => p.agentId === agentId) ? 'waiting' : 'running');

/** Applies one observed event. Never throws on odd input; returns a new state. */
export function reduce(s, ev) {
  const now = ev.now ?? Date.now();
  switch (ev.t) {
    case 'session': return { ...s, sessionId: ev.sessionId ?? s.sessionId, cwd: ev.cwd ?? s.cwd };
    case 'mode': return ev.mode && ev.mode !== s.mode ? { ...s, mode: ev.mode } : s;
    case 'turn.start': return { ...s, turn: { running: true, startedAt: now, edits: 0, errors: 0 } };
    case 'turn.end': return log({ ...s, turn: { ...s.turn, running: false } }, now, `turn ${ev.reason || 'done'} · ${s.turn.edits} edits${s.turn.errors ? ` · ${s.turn.errors} errors` : ''}`);
    case 'step': {
      if (ev.agentId) return setAgent(s, (a) => a.agentId === ev.agentId, (a) => ({ ...a, steps: a.steps + 1, ctx: ev.ctx ?? a.ctx, out: a.out + (ev.out || 0) }));
      return { ...s, model: ev.model ?? s.model, effort: ev.effort ?? s.effort };
    }
    case 'usage': return {
      ...s,
      context: { ...s.context, tokens: ev.tokens ?? s.context.tokens, window: ev.window ?? s.context.window, pct: ev.pct ?? s.context.pct },
      cost: { usd: ev.usd ?? s.cost.usd },
      limits: Array.isArray(ev.limits) ? ev.limits.map((l) => ({ kind: String(l.kind), pct: l.pct, resetsAt: l.resetsAt ?? null })) : s.limits,
    };
    case 'compact': return ev.agentId ? s : log({ ...s, context: { ...s.context, compactions: s.context.compactions + 1 } }, now, 'context compacted');
    case 'ask': {
      if (s.pending.some((p) => p.id === ev.id)) return s;
      const p = { id: ev.id, tool: ev.tool, summary: line1(ev.summary, 80), since: now, ...(ev.agentId && { agentId: ev.agentId }) };
      const t = { ...s, pending: [...s.pending, p] };
      return log(ev.agentId ? setAgent(t, (a) => a.agentId === ev.agentId, (a) => ({ ...a, status: 'waiting' })) : t, now, `asks: ${ev.tool} ${p.summary}`);
    }
    case 'asked': case 'tool.end': {
      const p = s.pending.find((x) => x.id === ev.id);
      let t = p ? { ...s, pending: s.pending.filter((x) => x !== p) } : s;
      if (p?.agentId) t = setAgent(t, (a) => a.agentId === p.agentId && a.status === 'waiting', (a) => ({ ...a, status: agentStatus(t, a.agentId) }));
      if (ev.t === 'asked') return t;
      if (!ev.agentId && t.turn.running) t = { ...t, turn: { ...t.turn, edits: t.turn.edits + (EDIT_TOOLS.has(ev.tool) && !ev.isError ? 1 : 0), errors: t.turn.errors + (ev.isError ? 1 : 0) } };
      return ev.isError ? log(t, now, `✗ ${ev.tool}${ev.agentId ? ' (agent)' : ''}`) : t;
    }
    case 'spawn': {
      if (s.agents.some((a) => a.toolUseId === ev.toolUseId)) return s;
      const a = { toolUseId: ev.toolUseId, desc: line1(ev.desc, 60), type: ev.type || 'general-purpose', status: 'running', startedAt: now, ctx: 0, out: 0, steps: 0 };
      return log({ ...s, agents: [...s.agents, a] }, now, `agent started: ${a.desc}`);
    }
    case 'spawned': return ev.agentId
      ? setAgent(s, (a) => a.toolUseId === ev.toolUseId, (a) => ({ ...a, agentId: ev.agentId }))
      : log({ ...s, agents: s.agents.filter((a) => a.toolUseId !== ev.toolUseId) }, now, `agent refused: ${ev.reason || ''}`);
    case 'report': {
      const status = ev.status === 'completed' ? 'done' : 'failed';
      const a = s.agents.find((x) => x.agentId === ev.agentId);
      if (!a) return s;
      return log(setAgent(s, (x) => x === a, (x) => ({ ...x, status, endedAt: now })), now, `agent ${status === 'done' ? 'done' : ev.status}: ${a.desc}`);
    }
    case 'note': return log(s, now, ev.text);
    default: return s;
  }
}

/**
 * Throttled, change-only writer. `push(state)` writes at most once per `minMs`, the newest state
 * winning, and nothing when it equals the last state written. `touch()` rewrites an unchanged state
 * (heartbeat). `write(text)` is the caller's atomic write; its failures are the caller's to catch.
 */
export function createWriter({ now, after, write, minMs = WRITE_MS }) {
  let lastAt = -Infinity, lastKey = null, pending = null, waiting = false;
  const flush = () => {
    waiting = false;
    const st = pending; pending = null;
    if (!st) return;
    const key = JSON.stringify(st);
    if (key === lastKey) return;
    lastKey = key; lastAt = now();
    return write(JSON.stringify({ ...st, updatedAt: lastAt }));
  };
  return {
    push(st) {
      if (!waiting && JSON.stringify(st) === lastKey) return;
      pending = st;
      if (waiting) return;
      const wait = lastAt + minMs - now();
      if (wait <= 0) return flush();
      waiting = true;
      after(wait, flush);
    },
    touch(st) { if (!waiting) { lastKey = null; pending = st; return flush(); } },
  };
}

/** Names of live files to delete at session start. */
export const staleFiles = (entries, now) => entries.filter((x) => x.kind === 'file' && /\.json$/.test(x.name) && now - x.mtimeMs > STALE_MS).map((x) => x.name);

/** `git worktree list --porcelain` into `{ path, branch }`. */
export function parseWorktrees(out) {
  return String(out || '').split('\n\n').map((b) => {
    const path = (b.match(/^worktree (.+)$/m) || [])[1];
    const branch = (b.match(/^branch refs\/heads\/(.+)$/m) || [])[1];
    return path ? { path, branch: branch || null } : null;
  }).filter(Boolean);
}

/** Short time: 42s, 3m, 2h10m. */
export function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  return Math.floor(s / 3600) + 'h' + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + 'm';
}

/** Header pieces shared by band and pane. */
export function headline(s, now) {
  const kind = (k) => ({ five_hour: '5h', seven_day: '7d', seven_day_opus: '7d opus', seven_day_sonnet: '7d sonnet' })[k] || k.replace(/_/g, ' ');
  return {
    model: (s.model || '').replace(/^claude-/, '') || 'claude',
    pct: s.context.pct == null ? null : Math.max(0, Math.min(100, Math.round(s.context.pct))),
    usd: s.cost.usd == null ? null : '$' + s.cost.usd.toFixed(2),
    limits: s.limits.map((l) => ({ label: kind(l.kind), pct: Math.round(l.pct), resets: l.resetsAt ? ago(Date.parse(l.resetsAt) - now) : null })),
    counts: ['running', 'waiting', 'done', 'failed'].map((k) => [k, s.agents.filter((a) => a.status === k).length]),
  };
}

// The chat box's slash typeahead, as Claude Code's prompt orders it: names that start with what was typed first,
// then names with a part (after `:` or `-`) that starts with it, then names that contain it.
export function matchCommands(list, typed, max = 6) {
  const q = typed.replace(/^\//, '').toLowerCase();
  const rank = (n) => n.startsWith(q) ? 0 : n.split(/[:\-]/).some((p) => p.startsWith(q)) ? 1 : n.includes(q) ? 2 : 3;
  return list.map((c) => [rank(c.name.toLowerCase()), c]).filter(([r]) => r < 3)
    .sort((a, b) => a[0] - b[0] || a[1].name.length - b[1].name.length || a[1].name.localeCompare(b[1].name)).slice(0, max).map(([, c]) => c);
}
