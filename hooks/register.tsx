// switchyard pane: watches the session and draws a compact band above the prompt, a docked pane,
// and a live file per session for the TUI. It only observes: every hook passes `e` on unchanged and
// returns what `next` answered; its own work runs after, unawaited, and any failure turns the
// drawing off instead of reaching Claude Code.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { SwitchyardLive, SwitchyardMerge, SwitchyardTuiFrame } from '../types'
import {
  HEARTBEAT_MS,
  ago,
  createWriter,
  headline,
  initState,
  parseWorktrees,
  reduce,
  staleFiles,
  summarize,
} from './live.mjs'
import type { LiveEvent } from './live.mjs'

const PANE = 'switchyard'
const BG = '#000000'
const ORANGE = 'claude' // the theme's own Claude orange (#D77757 in the default themes)
const live = atom({ plugin: 'switchyard', key: 'live' } as const, null, { shape: 'live-1' })
const merges = atom({ plugin: 'switchyard', key: 'merges' } as const, [])
const tick = atom({ plugin: 'switchyard', key: 'tick' } as const, 0)
const broken = atom({ plugin: 'switchyard', key: 'broken' } as const, false)
const TUI = 'switchyard-tui'
const tuiFrame = atom({ plugin: 'switchyard', key: 'tui' } as const, null)
const tuiOpen = atom({ plugin: 'switchyard', key: 'tuiOpen' } as const, false)

type Eng = EngineInterface
type Options = { openOnStart?: boolean; liveFile?: boolean; watchOnStart?: boolean; hideStatusLine?: boolean }
type Data = { s: SwitchyardLive; ready: SwitchyardMerge[]; now: number }

// Module state: rebuilt from `$.state` at session.start after a reload.
const S = {
  state: initState() as SwitchyardLive,
  isBroken: false,
  writer: null as ReturnType<typeof createWriter> | null,
  liveFile: true,
  openOnStart: false,
  watchOnStart: false,
  hideStatusLine: true,
  tui: null as Awaited<ReturnType<Eng['process']['open']>>['token'] | null,
}

// Any failure of ours: draw nothing from then on, never throw into the engine.
function fail($: Eng) {
  if (S.isBroken) return
  S.isBroken = true
  void update($, broken, () => true).catch(() => {})
}

function safe($: Eng, fn: () => unknown) {
  if (S.isBroken) return
  try {
    const r = fn() as Promise<unknown> | undefined
    if (r && typeof r.catch === 'function') r.catch(() => fail($))
  } catch {
    fail($)
  }
}

// Best-effort reads (usage, git): a miss leaves the last values on screen and breaks nothing.
function quiet(fn: () => unknown) {
  try {
    const r = fn() as Promise<unknown> | undefined
    if (r && typeof r.catch === 'function') r.catch(() => {})
  } catch {
    // ignored on purpose
  }
}

function dispatch($: Eng, ev: LiveEvent) {
  safe($, () => {
    const next = reduce(S.state, { now: Date.now(), ...ev })
    if (next === S.state) return
    S.state = next
    S.writer?.push(S.state)
    return update($, live, () => S.state)
  })
}

async function refreshUsage($: Eng) {
  const u = await $.session.usage()
  const c = u.context
  dispatch($, {
    t: 'usage',
    tokens: c.tokens,
    window: c.window,
    pct: c.percent ?? (c.tokens != null && c.window ? (c.tokens / c.window) * 100 : undefined),
    usd: u.cost?.usd,
    limits: u.rateLimits.map(l => ({ kind: l.kind, pct: l.percentUsed, resetsAt: l.resetsAt })),
  })
}

async function git($: Eng, argv: string[], cwd?: string) {
  return $.process.run(['git', ...argv], { cwd, timeoutMs: 4000 })
}

// Worktrees ahead of the main branch with nothing uncommitted; the 5s timer is the cache.
async function refreshMerges($: Eng) {
  const wl = await git($, ['worktree', 'list', '--porcelain'])
  if (wl.exitCode !== 0) return
  const [main, ...rest] = parseWorktrees(wl.stdout)
  if (!main?.branch) return
  const ready: SwitchyardMerge[] = []
  for (const w of rest.slice(0, 12)) {
    if (!w.branch) continue
    const ahead = Number((await git($, ['rev-list', '--count', `${main.branch}..${w.branch}`])).stdout.trim()) || 0
    if (!ahead) continue
    if ((await git($, ['status', '--porcelain'], w.path)).stdout.trim()) continue
    ready.push({ path: w.path, branch: w.branch, ahead })
  }
  await update($, merges, () => ready)
}

async function startLiveFile($: Eng) {
  const home = (await $.env.get('HOME')) || ''
  const dir = `${(await $.env.get('XDG_CACHE_HOME')) || `${home}/.cache`}/switchyard/live`
  const file = `${dir}/${S.state.sessionId}.json`
  S.writer = createWriter({
    now: () => Date.now(),
    after: (ms, fn) => $.clock.after(ms, () => safe($, fn)),
    write: async (text: string) => {
      await $.fs.write(`${file}.tmp`, text)
      await $.fs.rename(`${file}.tmp`, file)
    },
  })
  S.writer.push(S.state)
  $.clock.every(HEARTBEAT_MS, () => safe($, () => S.writer?.touch(S.state)))
  try {
    for (const name of staleFiles(await $.fs.list(dir), Date.now())) await $.fs.remove(`${dir}/${name}`)
  } catch {
    // cleanup is best effort: another session may have removed the same file
  }
}

async function startSession($: Eng, cwd: string, isInteractive: boolean) {
  S.state = (await read($, live)) ?? initState()
  S.state = reduce(S.state, { t: 'session', sessionId: await $.session.id(), cwd })
  await update($, live, () => S.state)
  if (S.liveFile) await startLiveFile($)
  $.clock.every(5000, () => quiet(() => refreshMerges($)))
  $.clock.every(1000, () => {
    if (S.state.pending.length || S.state.agents.some(a => a.status === 'running' || a.status === 'waiting')) safe($, () => update($, tick, n => n + 1))
  })
  quiet(() => refreshMerges($))
  quiet(() => refreshUsage($))
  if (S.watchOnStart && isInteractive) await openTui($, false)
  else if (S.openOnStart && isInteractive) await $.ui.open({ id: PANE, title: 'switchyard', backgroundColor: BG })
}

// The full TUI: scripts/switchyard.mjs --serve runs as a child for the session's life; its frames
// (JSON lines) go to the full-window pane, and the pane's keys and size go back on its stdin.
async function startTui($: Eng) {
  if (S.tui) return
  const { token } = await $.process.open({ argv: ['node', `${$.plugin.root}/scripts/switchyard.mjs`, '--serve'], cwd: await $.session.cwd() })
  S.tui = token
  void pumpTui($, token).catch(() => {})
}

async function pumpTui($: Eng, token: NonNullable<typeof S.tui>) {
  let buf = ''
  try {
    for (;;) {
      const piece = await $.process.read({ token, as: 'text' })
      if ('exit' in piece) break
      if (!('text' in piece) || piece.stream !== 'stdout') continue
      buf += piece.text
      const parts = buf.split('\n')
      buf = parts.pop() ?? ''
      const last = parts.reverse().find(l => l.startsWith('{"t":"frame"'))
      if (last) {
        const m = JSON.parse(last) as { styles: unknown; lines: unknown }
        await update($, tuiFrame, () => ({ styles: m.styles, lines: m.lines }) as SwitchyardTuiFrame)
      }
    }
  } finally {
    S.tui = null
    await update($, tuiFrame, () => null)
    await update($, tuiOpen, () => false)
    await $.ui.close({ id: TUI })
  }
}

// Docked beside the chat, so the prompt stays Claude Code's own (copy, undo, image paste); `full` asks for the whole window.
async function openTui($: Eng, isFull: boolean) {
  await startTui($)
  const r = await $.ui.open({ id: TUI, title: 'switchyard', backgroundColor: BG, ...(isFull && { placement: 'full' as const }) })
  if (r.isPlaced) await update($, tuiOpen, () => true)
  return r.isPlaced
}

async function stopTui($: Eng) {
  const token = S.tui
  if (token) await $.process.close({ token })
  await update($, tuiOpen, () => false)
  await $.ui.close({ id: TUI })
}

async function rows($: Eng): Promise<Data | null> {
  if (await read($, broken)) return null
  await read($, tick)
  const s = await read($, live)
  if (!s) return null
  return { s, ready: await read($, merges), now: Date.now() }
}

function draw($: Eng, e: Parameters<Eng['ui']['resolve']>[0], d: Data, maxRows: number, columns: number) {
  const { Box, Text } = $.ui.resolve(e)
  const { s, ready, now } = d
  const hl = headline(s, now)
  const barW = 10
  const fill = hl.pct == null ? 0 : Math.round((hl.pct / 100) * barW)
  const ctxColor = hl.pct == null ? ORANGE : hl.pct >= 85 ? 'error' : hl.pct >= 65 ? 'warning' : ORANGE
  const cut = (t: string, n = columns - 2) => (t.length > n ? t.slice(0, Math.max(1, n - 1)) + '…' : t)
  const out = []
  out.push(
    <Text>
      <Text color={ORANGE} bold>✻ {hl.model}</Text>
      <Text dimColor> · ctx </Text>
      <Text color={ctxColor}>{'█'.repeat(fill)}</Text>
      <Text dimColor>{'░'.repeat(barW - fill)} {hl.pct == null ? '—' : hl.pct + '%'}</Text>
      {s.context.compactions > 0 && <Text dimColor> ⟳{s.context.compactions}</Text>}
      {hl.usd && <Text dimColor> · </Text>}
      {hl.usd && <Text color={ORANGE}>{hl.usd}</Text>}
      {hl.limits.map(l => (
        <Text>
          <Text dimColor> · {l.label} </Text>
          <Text color={l.pct >= 90 ? 'error' : l.pct >= 70 ? 'warning' : 'text'}>{l.pct}%</Text>
          {l.resets && <Text dimColor> ↻{l.resets}</Text>}
        </Text>
      ))}
    </Text>,
  )
  const c = Object.fromEntries(hl.counts)
  out.push(
    <Text>
      <Text dimColor>agents </Text>
      <Text color={ORANGE}>{c.running} running</Text>
      <Text dimColor> · </Text>
      <Text color="warning">{c.waiting} waiting</Text>
      <Text dimColor> · </Text>
      <Text color="success">{c.done} done</Text>
      <Text dimColor> · </Text>
      <Text color="error">{c.failed} failed</Text>
      {s.turn.running && <Text dimColor> · turn {ago(now - (s.turn.startedAt ?? now))}, {s.turn.edits} edits</Text>}
    </Text>,
  )
  const needs = [
    ...s.pending.map(p => (
      <Text color="warning">{cut(`◆ ${p.tool}  ${p.summary}  waiting ${ago(now - p.since)}${p.agentId ? '  (agent)' : ''}`)}</Text>
    )),
    ...s.agents.filter(a => a.status === 'failed').map(a => <Text color="error">{cut(`✗ ${a.desc}  failed`)}</Text>),
    ...ready.map(m => <Text color="success">{cut(`⎇ ${m.branch}  ready to merge (${m.ahead} ahead)`)}</Text>),
  ]
  const room = Math.max(0, maxRows - out.length)
  if (needs.length > room && room > 0) out.push(...needs.slice(0, room - 1), <Text dimColor>+{needs.length - room + 1} more</Text>)
  else out.push(...needs.slice(0, room))
  return { Box, Text, out }
}

export const register: Register = (on, options) => {
  const opts = (options ?? {}) as Options
  S.liveFile = opts.liveFile !== false
  S.openOnStart = opts.openOnStart === true
  S.watchOnStart = opts.watchOnStart === true
  S.hideStatusLine = opts.hideStatusLine !== false

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    safe($, () => startSession($, e.cwd, e.isInteractive))
    return r
  })

  on('command.run', { command: 'switchyard:pane' }, async ($, e) => {
    if (e.args.trim() === 'close') {
      await $.ui.close({ id: PANE })
      return { text: 'switchyard pane closed.' }
    }
    const r = await $.ui.open({ id: PANE, title: 'switchyard', backgroundColor: BG })
    return { text: r.isPlaced ? 'switchyard pane opened.' : 'This surface has no room for a pane; the band above the prompt shows the same.' }
  }).catch(($, e, next) => next(e)) // our fault: the command file tells the model the pane is not loaded

  on('classic.UserPromptSubmit', async ($, e, next) => {
    const r = await next(e)
    dispatch($, { t: 'mode', mode: (e as { permission_mode?: string }).permission_mode })
    return r
  }).catch(($, e, next) => next(e)) // a fault of ours passes the event on as if we were not here

  on('turn.start', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) dispatch($, { t: 'turn.start' })
    return r
  })

  on('turn.step', async function* ($, e, next) {
    const r = yield* next(e)
    const u = r.usage
    dispatch($, {
      t: 'step',
      agentId: e.agentId,
      model: e.model,
      effort: e.effort,
      ctx: u ? (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) : undefined,
      out: u?.output_tokens ?? 0,
    })
    if (!e.agentId) quiet(() => refreshUsage($))
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!('agentId' in e && e.agentId)) {
      dispatch($, { t: 'turn.end', reason: e.reason })
      quiet(() => refreshUsage($))
    }
    return r
  })

  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    dispatch($, { t: 'compact', agentId: e.agentId })
    quiet(() => refreshUsage($))
    return r
  }).catch(($, e, next) => next(e)) // a fault of ours passes the event on as if we were not here

  on('tool.check', async ($, e, next) => {
    const r = await next(e)
    if (r.decision === 'ask' && e.tool_use_id) dispatch($, { t: 'ask', id: e.tool_use_id, tool: e.tool, summary: summarize(e.tool, e.input), agentId: e.agentId })
    return r
  }).catch(($, e, next) => next(e)) // a fault of ours passes the event on as if we were not here

  on('tool.run', async ($, e, next) => {
    dispatch($, { t: 'asked', id: e.tool_use_id })
    return next(e)
  }).catch(($, e, next) => next(e)) // a fault of ours passes the event on as if we were not here

  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    dispatch($, { t: 'tool.end', id: e.tool_use_id, tool: e.tool, isError: !!r.isError || 'deny' in r, agentId: e.agentId })
    return r
  }).catch(($, e, next) => next(e)) // a fault of ours passes the event on as if we were not here

  on('agent.spawn', async ($, e, next) => {
    dispatch($, { t: 'spawn', toolUseId: e.tool_use_id, desc: e.description, type: e.subagentType })
    const r = await next(e)
    dispatch($, { t: 'spawned', toolUseId: e.tool_use_id, agentId: r.agentId ?? r.teammateId, reason: r.deny })
    return r
  }).catch(($, e, next) => next(e)) // a fault of ours passes the event on as if we were not here

  on('agent.report', async ($, e, next) => {
    const r = await next(e)
    dispatch($, { t: 'report', agentId: e.agentId, status: e.status })
    return r
  }).catch(($, e, next) => next(e)) // a fault of ours passes the event on as if we were not here

  on('command.run', { command: 'switchyard:watch' }, async ($, e) => {
    if (e.args.trim() === 'close') {
      await stopTui($)
      return { text: 'switchyard TUI closed.' }
    }
    const isPlaced = await openTui($, e.args.trim() === 'full')
    return { text: isPlaced ? 'switchyard TUI open beside the chat. Click it for its keys (Esc gives them back to the prompt); /switchyard:watch full for the whole window.' : 'This surface cannot show the full TUI here; run node scripts/switchyard.mjs in a terminal.' }
  }).catch(($, e, next) => next(e)) // our fault: the command file prints how to run the TUI in a terminal

  on('ui.close', async ($, e, next) => {
    const r = await next(e)
    if (e.id === TUI) safe($, () => update($, tuiOpen, () => false))
    return r
  })

  // The status line (claude-hud or any other) is hidden while switchyard is loaded: the band shows the same.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    if (!S.hideStatusLine || (await read($, broken))) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

  // While the full TUI is open, no rows above the prompt: only the TUI shows.
  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    if (!(await read($, tuiOpen))) return next(e)
    return next({ ...e, props: { ...e.props, rows: [] } })
  })

  on('ui.message', async ($, e, next) => {
    const token = S.tui
    if (token && e.element === 'tui') void $.process.send({ token, text: JSON.stringify(e.data) + '\n' }).catch(() => {})
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: TUI }, async ($, e, next) => {
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    const { Client } = $.ui.resolve(e)
    const frame = await read($, tuiFrame)
    return <Client key="tui" module="./tui-client.tsx" props={frame} flexGrow={1} height="100%" autoFocus />
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    try {
      const d = await rows($)
      if (!d) return next(e)
      const max = Math.min(6, e.props.isCollapsed ? 1 : e.props.maxRows)
      const { Box, out } = draw($, e, d, max, e.props.bodyColumns)
      return (
        <Box flexDirection="column" backgroundColor={BG}>
          {out.slice(0, max)}
        </Box>
      )
    } catch {
      fail($)
      return next(e)
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    try {
      const d = await rows($)
      if (!d) return next(e)
      const { Box, Text, out } = draw($, e, d, 40, e.props.bodyColumns)
      const w = e.props.bodyColumns
      const icon = { running: '✻', waiting: '◷', done: '✓', failed: '✗' } as const
      const color = { running: ORANGE, waiting: 'warning', done: 'success', failed: 'error' } as const
      const k = (n: number) => (n >= 1000 ? (n / 1000).toFixed(n >= 1e5 ? 0 : 1) + 'k' : String(n))
      return (
        <Box flexDirection="column" backgroundColor={BG}>
          {out}
          <Text> </Text>
          <Text color={ORANGE} bold>agents</Text>
          {d.s.agents.length === 0 && <Text dimColor>none this session</Text>}
          {d.s.agents.slice(-12).map(a => (
            <Text>
              <Text color={color[a.status]}>{icon[a.status]} </Text>
              <Text>{a.desc.slice(0, Math.max(8, w - 24))}</Text>
              <Text dimColor> {k(a.ctx)} · {ago((a.endedAt ?? d.now) - a.startedAt)}</Text>
            </Text>
          ))}
          <Text> </Text>
          <Text color={ORANGE} bold>log</Text>
          {d.s.recent.slice(-8).map(l => (
            <Text dimColor>{l.slice(0, w - 1)}</Text>
          ))}
        </Box>
      )
    } catch {
      fail($)
      return next(e)
    }
  })
}
