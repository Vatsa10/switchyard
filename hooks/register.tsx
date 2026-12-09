// switchyard pane: watches the session and draws a compact band above the prompt, a docked pane,
// and a live file per session for the TUI. It only observes: every hook passes `e` on unchanged and
// returns what `next` answered; its own work runs after, unawaited, and any failure turns the
// drawing off instead of reaching Claude Code.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { SwitchyardChatTarget, SwitchyardLive, SwitchyardMerge, SwitchyardTuiFrame } from '../types'
import {
  HEARTBEAT_MS,
  ago,
  createWriter,
  headline,
  initState,
  matchCommands,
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
const tuiSel = atom({ plugin: 'switchyard', key: 'tuiSel' } as const, null)
const chatNonce = atom({ plugin: 'switchyard', key: 'chatNonce' } as const, 0)
const chatRows = atom({ plugin: 'switchyard', key: 'chatRows' } as const, 1)
const attachments = atom({ plugin: 'switchyard', key: 'attachments' } as const, [])
// the box's text while it starts with `/` (for the typeahead), and the text a new box starts with after a completion
const chatText = atom({ plugin: 'switchyard', key: 'chatText' } as const, '')
const chatValue = atom({ plugin: 'switchyard', key: 'chatValue' } as const, '')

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
  sessionId: '',
  tuiFull: false,
  os: '' as '' | 'mac' | 'linux' | 'windows',
  clipSig: null as string | null,
  clipBusy: false,
  cacheDir: '',
  cmds: [] as { name: string; description: string }[],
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
  S.sessionId = await $.session.id()
  S.cacheDir = (await $.env.get('XDG_CACHE_HOME')) || `${(await $.env.get('HOME')) || ''}/.cache`
  S.state = reduce(S.state, { t: 'session', sessionId: S.sessionId, cwd })
  await update($, live, () => S.state)
  if (S.liveFile) await startLiveFile($)
  $.clock.every(5000, () => quiet(() => refreshMerges($)))
  $.clock.every(1000, () => quiet(() => drainInbox($)))
  $.clock.every(1500, () => quiet(() => watchClipboard($)))
  $.clock.every(1000, () => {
    if (S.state.pending.length || S.state.agents.some(a => a.status === 'running' || a.status === 'waiting')) safe($, () => update($, tick, n => n + 1))
  })
  quiet(() => refreshMerges($))
  quiet(() => refreshUsage($))
  if (S.watchOnStart && isInteractive) await openTui($, false)
  else if (S.openOnStart && isInteractive) await $.ui.open({ id: PANE, title: 'switchyard pane', backgroundColor: BG })
}

// The full TUI: scripts/switchyard.mjs --serve runs as a child for the session's life; its frames
// (JSON lines) go to the full-window pane, and the pane's keys and size go back on its stdin.
async function startTui($: Eng) {
  if (S.tui) return
  const { token } = await $.process.open({ argv: ['node', `${$.plugin.root}/scripts/switchyard.mjs`, '--serve', '--session', S.sessionId], cwd: await $.session.cwd() })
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
      for (const l of parts.filter(x => x.startsWith('{"t":"open"'))) {
        const m = JSON.parse(l) as { path: string; line: number | null; editor: string }
        void openInEditor($, m.path, m.line, m.editor).catch(err => $.ui.log(`switchyard open: ${String(err)}`, { to: 'debug' }))
      }
      for (const l of parts.filter(x => x.startsWith('{"t":"compose"'))) {
        const m = JSON.parse(l) as { target: SwitchyardChatTarget }
        void compose($, m.target).catch(err => $.ui.log(`switchyard compose: ${String(err)}`, { to: 'debug' }))
      }
      for (const l of parts.filter(x => x.startsWith('{"t":"send"'))) {
        const m = JSON.parse(l) as { target: SwitchyardChatTarget; text: string }
        void deliverChat($, m.target, m.text, true).catch(err => $.ui.log(`switchyard send: ${String(err)}`, { to: 'debug' }))
      }
      const last = parts.reverse().find(l => l.startsWith('{"t":"frame"'))
      if (last) {
        const m = JSON.parse(last) as { styles: unknown; lines: unknown; sel?: SwitchyardChatTarget }
        await update($, tuiFrame, () => ({ styles: m.styles, lines: m.lines }) as SwitchyardTuiFrame)
        if (JSON.stringify(m.sel ?? null) !== JSON.stringify(await read($, tuiSel))) await update($, tuiSel, () => m.sel ?? null)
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
  // docked, it asks for the widest dock Claude Code allows (45% of the terminal)
  const r = await $.ui.open({ id: TUI, title: 'switchyard', backgroundColor: BG, ...(isFull ? { placement: 'full' as const } : { columns: 400 }) })
  S.tuiFull = r.isPlaced && isFull
  S.clipSig = null
  if (S.tui) void $.process.send({ token: S.tui, text: JSON.stringify({ chatbox: S.tuiFull }) + '\n' }).catch(() => {})
  if (r.isPlaced) await update($, tuiOpen, () => true)
  return r.isPlaced
}

async function stopTui($: Eng) {
  const token = S.tui
  if (token) await $.process.close({ token })
  await update($, tuiOpen, () => false)
  await $.ui.close({ id: TUI })
}

// ---------- chat: the main chat, subagents, other sessions, @agent mentions ----------
const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)

async function agentsByMention($: Eng) {
  const out = new Map<string, { id: string; description: string; type: string }>()
  for (const a of await $.agent.list()) {
    out.set(slugOf(a.description), a)
    if (a.type && a.type !== 'general-purpose' && !out.has(slugOf(a.type))) out.set(slugOf(a.type), a)
  }
  // finished agents leave $.agent.list soon after, and a resumed session starts with none: this session's
  // own subagent files name them all, and a message resumes them
  for (const a of await sessionAgents($).catch(() => [])) if (!out.has(slugOf(a.description))) out.set(slugOf(a.description), a)
  return out
}

async function sessionAgents($: Eng) {
  const dir = (await $.session.info()).transcriptPath.replace(/\.jsonl$/, '') + '/subagents'
  if (!(await $.fs.exists(dir))) return []
  const out: { id: string; description: string; type: string }[] = []
  for (const f of await $.fs.list(dir)) {
    if (!f.name.endsWith('.meta.json')) continue
    const m = JSON.parse(await $.fs.read(`${dir}/${f.name}`)) as { description?: string; agentType?: string }
    out.push({ id: f.name.replace(/^agent-/, '').replace(/\.meta\.json$/, ''), description: m.description || 'agent', type: m.agentType || 'agent' })
  }
  return out
}

// "@slug rest": the agent it names, and the text without the mention. `@agent-<id>` names one by id.
async function findMention($: Eng, text: string) {
  const known = await agentsByMention($)
  for (const m of text.matchAll(/(^|\s)@([a-z0-9][a-z0-9-]*)/gi)) {
    const byId = /^agent-([a-z0-9]{8,})$/i.exec(m[2] ?? '')
    const a = byId ? { id: byId[1] ?? '', description: `agent ${byId[1] ?? ''}`, type: 'agent' } : known.get(slugOf(m[2] ?? ''))
    if (a) return { agent: a, text: text.replace(m[0], m[1] ?? '').trim() }
  }
  return null
}

// isPerson: typed by the person in this session's pane, so it may go in as their own words
async function deliverChat($: Eng, target: SwitchyardChatTarget, raw: string, isPerson: boolean) {
  const text = raw.trim()
  if (!text) return
  // a slash command or skill runs as one, as if typed at the prompt
  const cmd = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text)
  if (cmd && (!target || target.sessionId === S.sessionId)) {
    const [name = '', args = ''] = [cmd[1], cmd[2]?.trim()]
    // Claude Code never hands a plugin's own $.command.run back to that plugin's hooks, so its own commands run here
    if (name === 'switchyard:watch') return void (args === 'close' ? await stopTui($) : await openTui($, args !== 'dock'))
    if (name === 'switchyard:pane') return void (args === 'close' ? await $.ui.close({ id: PANE }) : await $.ui.open({ id: PANE, title: 'switchyard pane', backgroundColor: BG }))
    // the full TUI hides the transcript, so an error or a command's printed line shows as a toast
    const out = await $.command.run({ command: name, args }).catch((e: unknown) => {
      noteTui($, `/${name}: ${(e instanceof Error ? e.message : String(e)).replace(/^.*?\$\.command\.run: /, '')}`, true)
      return null
    })
    const first = out?.text?.split('\n').find(l => l.trim())
    if (first) noteTui($, `/${name}: ${first.trim().slice(0, 160)}`, false)
    return
  }
  const mention = await findMention($, text)
  if (mention) {
    await $.session.send({ to: { agentId: mention.agent.id }, text: mention.text })
    dispatch($, { t: 'note', text: `sent to @${slugOf(mention.agent.description)}` })
    return
  }
  if (target && target.sessionId !== S.sessionId) {
    // another session: its own switchyard pane delivers it
    const file = `${S.cacheDir}/switchyard/inbox/${target.sessionId}.jsonl`
    const old = (await $.fs.exists(file)) ? await $.fs.read(file) : ''
    await $.fs.write(file, old + JSON.stringify({ to: target.agentId || 'main', text, ts: Date.now() }) + '\n')
    return
  }
  if (target?.agentId) {
    await $.session.send({ to: { agentId: target.agentId }, text })
    dispatch($, { t: 'note', text: `sent to agent: ${target.title}` })
    return
  }
  // wait: false joins a running turn, as a prompt typed mid-turn does, instead of waiting for idle and being lost
  await $.prompt.submit(isPerson ? { text, asUser: true, wait: false } : { text: `Message from the switchyard TUI: ${text}`, wait: false })
}

// A file clicked in the TUI opens in the person's editor: VS Code-style editors jump to the line, anything
// else gets the path, and the system opener is the last resort.
async function openInEditor($: Eng, file: string, line: number | null, editor: string) {
  const jumps = ['code', 'cursor', 'windsurf', 'code-insiders'].includes(editor)
  const tries: string[][] = [jumps ? [editor, '-g', line ? `${file}:${line}` : file] : [editor, file], ['open', file], ['xdg-open', file]]
  for (const argv of tries) {
    try {
      if ((await $.process.run(argv, { timeoutMs: 8000 })).exitCode === 0) {
        $.ui.toast(`Opened ${file.split('/').pop()} in ${argv[0] === 'open' || argv[0] === 'xdg-open' ? 'its default app' : argv[0]}.`)
        return
      }
    } catch {
      // not installed: try the next one
    }
  }
  $.ui.toast(`Could not open ${file}: set SWITCHYARD_EDITOR to your editor's command.`)
}

// The chat box takes text only, and a plugin's prompt carries no pictures: a pasted image is saved to a file
// and its path goes with the message, which Claude opens with its Read tool.
async function pasteImage($: Eng, isQuiet = false) {
  // the session's scratchpad is readable without a permission prompt; the cache is the fallback
  const scratch = (await $.session.info().catch(() => null))?.scratchpadDir
  const dir = scratch ? `${scratch}/switchyard-images` : `${S.cacheDir}/switchyard/attachments`
  const file = `${dir}/image-${Date.now()}.png`
  await $.process.run(['mkdir', '-p', dir]).catch(() => null)
  const tries: string[][] = [
    ['osascript', '-e', `set f to open for access POSIX file "${file}" with write permission`, '-e', 'write (the clipboard as «class PNGf») to f', '-e', 'close access f'],
    ['powershell', '-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms; $i=[Windows.Forms.Clipboard]::GetImage(); if ($i) { $i.Save('${file}') } else { exit 1 }`],
    ['sh', '-c', `(wl-paste -t image/png || xclip -selection clipboard -t image/png -o) > '${file}' 2>/dev/null && [ -s '${file}' ]`],
  ]
  for (const argv of tries) {
    try {
      if ((await $.process.run(argv, { timeoutMs: 8000 })).exitCode === 0 && (await $.fs.exists(file))) {
        await update($, attachments, list => [...list, file])
        await update($, chatNonce, x => x + 1)
  await $.ui.focus({ requestId: TUI, key: `chat-${await read($, chatNonce)}` }).catch(() => null) // back to typing
        return
      }
    } catch {
      // that platform's tool is not here: try the next
    }
  }
  if (!isQuiet) $.ui.toast('No image on the clipboard. Copy an image first, or drag an image file into the box to paste its path.')
}

// Claude Code hands no paste event to a plugin, so Cmd+V of an image cannot reach the chat box. Instead, while the
// full-screen TUI is open, an image newly copied to the clipboard is attached (a chip with ✕), as a paste would.
async function clipboardSignature($: Eng) {
  if (!S.os) {
    const u = await $.process.run(['uname'], { timeoutMs: 3000 }).catch(() => null)
    S.os = u?.stdout.startsWith('Darwin') ? 'mac' : u && u.exitCode === 0 ? 'linux' : 'windows'
  }
  const argv = S.os === 'mac' ? ['osascript', '-e', 'clipboard info']
    : S.os === 'linux' ? ['sh', '-c', 'wl-paste --list-types 2>/dev/null || xclip -selection clipboard -t TARGETS -o 2>/dev/null']
      : ['powershell', '-NoProfile', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; $i=[Windows.Forms.Clipboard]::GetImage(); if ($i) { "image $($i.Width)x$($i.Height)" }']
  // shortcut: on Windows a new image of the same size as the last one is not noticed; hash the pixels if that bites
  const r = await $.process.run(argv, { timeoutMs: 5000 })
  const out = r.stdout.trim()
  return { sig: out, hasImage: /PNGf|TIFF|image\/png|^image /i.test(out) }
}

async function watchClipboard($: Eng) {
  if (!S.tuiFull || !S.tui || S.clipBusy) return
  S.clipBusy = true
  try {
    const { sig, hasImage } = await clipboardSignature($)
    const first = S.clipSig === null
    if (sig !== S.clipSig) {
      S.clipSig = sig
      if (!first && hasImage) await pasteImage($, true) // what was already on the clipboard at open is not attached
    }
  } finally {
    S.clipBusy = false
  }
}

// The pane's message bar: Claude Code's own prompt is the box (paste, images, undo, copy all native).
// Every slash command, skill and plugin command the person can run now, read when they start a `/`.
async function loadCommands($: Eng) {
  // one row a name (a plugin's command and its skill can share one), descriptions as plain text
  const plain = (t: string) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  const seen = new Set<string>()
  S.cmds = (await $.command.list().catch(() => []))
    .filter(c => !seen.has(c.name) && !!seen.add(c.name))
    .map(c => ({ name: c.name, description: plain(c.description ?? '').replace(/\s+/g, ' ').trim() }))
}

// A line for the TUI's footer: in full screen the transcript, and a toast, are hidden behind it.
function noteTui($: Eng, note: string, isError: boolean) {
  if (!S.tui) return $.ui.toast(note)
  void $.process.send({ token: S.tui, text: JSON.stringify({ note, isError }) + '\n' }).catch(() => {})
}

// Fill the box with `/name `, as Tab or Enter on a typeahead row does in Claude Code's prompt.
async function completeCommand($: Eng, name: string) {
  const text = `/${name} `
  await $.ui.focus({ requestId: TUI, key: 'paste-image' }).catch(() => null)
  await update($, chatValue, () => text)
  await update($, chatText, () => text)
  await $.ui.focus({ requestId: TUI, key: `chat-${await read($, chatNonce)}` }).catch(() => null)
}

async function compose($: Eng, target: SwitchyardChatTarget) {
  if (S.tuiFull) {
    await $.ui.focus({ requestId: TUI, key: `chat-${await read($, chatNonce)}` })
    return
  }
  if (!target?.agentId) {
    $.ui.toast('Type in the prompt below: it goes to the main chat.')
    return
  }
  const id = target.agentId
  const slug = [...(await agentsByMention($))].find(([, a]) => a.id === id)?.[0] ?? `agent-${id}`
  await $.prompt.fill({ text: `@${slug} `, mode: 'replace' })
  $.ui.toast(`Type your message in the prompt: it goes to agent "${target.title}".`)
}

// The standalone TUI (another terminal) writes here; this session delivers what is for it.
async function drainInbox($: Eng) {
  const file = `${S.cacheDir}/switchyard/inbox/${S.sessionId}.jsonl`
  if (!(await $.fs.exists(file))) return
  const work = `${file}.work`
  await $.fs.rename(file, work)
  const text = await $.fs.read(work)
  await $.fs.remove(work)
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const m = JSON.parse(line) as { to: string; text: string }
    await deliverChat($, { sessionId: S.sessionId, agentId: m.to === 'main' ? null : m.to, title: m.to }, m.text, false)
  }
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
    const r = await $.ui.open({ id: PANE, title: 'switchyard pane', backgroundColor: BG })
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
    const isPlaced = await openTui($, e.args.trim() !== 'dock')
    return { text: isPlaced ? 'switchyard TUI open. Type in its chat box and press Enter to send to the selected chat; click the TUI for its keys and the box to type. /switchyard:watch dock puts it beside the chat.' : 'This surface cannot show the full TUI here; run node scripts/switchyard.mjs in a terminal.' }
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

  // @agent in the main prompt: typeahead of this session's agents, and on submit the message goes to that agent
  on('prompt.autocomplete', { token: /^@/ }, async ($, e, next) => {
    const r = await next(e)
    const q = slugOf(e.token.slice(1))
    const rows = [...(await agentsByMention($))]
      .filter(([slug]) => slug.startsWith(q))
      .slice(0, 8)
      .map(([slug, a]) => ({ text: `@${slug} `, label: `@${slug}`, description: `agent · ${a.type} · ${a.description}` }))
    return { suggestions: [...r.suggestions, ...rows] }
  })

  on('prompt.submit', async ($, e, next) => {
    let m: Awaited<ReturnType<typeof findMention>> = null
    try {
      m = e.text.includes('@') ? await findMention($, e.text) : null
      if (m) await $.session.send({ to: { agentId: m.agent.id }, text: m.text })
    } catch {
      m = null
    }
    if (!m) return next(e)
    const note = `\n\n[switchyard: the message above was delivered to agent "${m.agent.description}" (${m.agent.id}). Add it to your task list (TaskCreate, or TodoWrite if that is what you have), subject "${m.agent.description}: ${m.text.slice(0, 60).replace(/"/g, "'")}", so it is tracked. Do not send it again.]`
    return next({ ...e, text: e.text + note })
  }).catch(($, e, next) => next(e))

  on('ui.message', async ($, e, next) => {
    const token = S.tui
    if (token && e.element === 'tui') void $.process.send({ token, text: JSON.stringify(e.data) + '\n' }).catch(() => {})
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: TUI }, async ($, e, next) => {
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    const { Box, Button, Client, Input, Text } = $.ui.resolve(e)
    const frame = await read($, tuiFrame)
    const rows = e.props.scroll?.bodyRows ?? e.viewport?.rows ?? 30
    // a prompt can move a full pane aside while its placement still reads 'full': judge by the width it really has
    const isFull = e.props.placement === 'full'
    if (!isFull) {
      // docked beside the chat: Claude Code's own prompt is the chat box
      return <Client key="tui" module="./tui-client.tsx" props={frame} height={Math.max(8, rows)} autoFocus />
    }
    // the whole window: the TUI over Claude Code's own text field (Enter sends, new lines, paste and the
    // platform's editing keys as in the prompt), which has the keys first
    const sel = await read($, tuiSel)
    const nonce = await read($, chatNonce)
    const boxRows = await read($, chatRows)
    const files = await read($, attachments)
    const who = sel?.agentId ? `agent "${sel.title.slice(0, 40)}"` : 'the main chat'
    // the slash typeahead, as in Claude Code's prompt: matches below the box while the name is typed (Down walks
    // into them), the command in blue once known; nothing is drawn above the box, so its focus never moves
    const typed = await read($, chatText)
    const value = await read($, chatValue)
    const naming = /^\/[\w:.-]*$/.test(typed)
    const matches = naming ? matchCommands(S.cmds, typed) : []
    const known = S.cmds.find(c => c.name === /^\/([\w:.-]+)/.exec(typed)?.[1])
    const width = Math.max(20, e.props.bodyColumns - 4)
    const extra = matches.length + (known && !naming ? 1 : 0)
    return (
      <Box flexDirection="column" flexGrow={1}>
        <Client key="tui" module="./tui-client.tsx" props={frame} height={Math.max(8, rows - boxRows - 3 - (files.length ? 1 : 0) - extra)} />
        <Box key={`box-${nonce}`} borderStyle="round" borderColor={known || matches.length ? 'suggestion' : 'claude'} flexDirection="column">
          <Input
            key={`chat-${nonce}`}
            placeholder={`Message ${who}  ·  @agent sends to that agent  ·  / for commands and skills`}
            rows={boxRows}
            submitLabel={naming && matches.length && !matches.some(c => `/${c.name}` === typed) ? 'complete' : known ? 'run' : 'send'}
            autoFocus
            {...(value && { value })}
            onInput={text => {
              // what the typeahead reads: the first line while it starts with `/`
              const slash = text.startsWith('/') ? text.split('\n')[0] : ''
              if (slash && !S.cmds.length) void loadCommands($).then(() => update($, chatText, () => slash)).catch(() => {})
              else if (slash === '/' ) void loadCommands($).catch(() => {}) // fresh each time a command starts
              if (slash !== typed) void update($, chatText, () => slash).catch(() => {})
              // the box grows a row per line, as Claude Code's prompt does
              const width = Math.max(20, e.props.bodyColumns - 6)
              const need = Math.min(10, text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / width)), 0))
              if (need !== boxRows) void update($, chatRows, () => need).catch(() => {})
            }}
            onSubmit={text => {
              // Enter on a name still being typed completes it to the top match, as Tab does in Claude Code
              const name = /^\/([\w:.-]*)$/.exec(text.trim())?.[1]
              if (name !== undefined && !S.cmds.some(c => c.name === name)) {
                const top = matchCommands(S.cmds, `/${name}`)[0]
                if (top) return void completeCommand($, top.name).catch(() => {})
              }
              void update($, chatText, () => '').catch(() => {})
              void update($, chatValue, () => '').catch(() => {})
              const sent = files.length ? `${text}\n\n${files.map(f => `[Attached image: ${f}]`).join('\n')}` : text
              void deliverChat($, sel, sent, true).catch(err => $.ui.log(`switchyard send: ${String(err)}`, { to: 'debug' }))
              void update($, chatNonce, n => n + 1).catch(() => {})
              void update($, chatRows, () => 1).catch(() => {})
              void update($, attachments, () => []).catch(() => {})
            }}
          />
        </Box>
        {matches.map((c, i) => (
          <Button key={`cmd-${c.name}`} plain onPress={() => void completeCommand($, c.name).catch(() => {})}>
            <Text color="suggestion" bold={i === 0}>{`/${c.name}`.padEnd(Math.max(30, c.name.length + 3))}</Text>
            <Text dimColor>{c.description.slice(0, Math.max(0, width - Math.max(30, c.name.length + 3) - 2))}</Text>
          </Button>
        ))}
        {known && !naming ? (
          <Text>
            <Text color="suggestion" bold>{`/${known.name}`}</Text>
            <Text dimColor>{`  ${known.description}`.slice(0, Math.max(0, width - known.name.length - 1))}</Text>
          </Text>
        ) : null}
        <Box flexDirection="row" gap={2}>
          <Button key="paste-image" label="Paste image" onPress={() => void pasteImage($).catch(() => {})} />
          {files.map(f => (
            <Button key={`drop-${f}`} plain label={`▪ ${f.split('/').pop()} ✕`} onPress={() => void update($, attachments, list => list.filter(x => x !== f)).catch(() => {})} />
          ))}
        </Box>
      </Box>
    )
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
