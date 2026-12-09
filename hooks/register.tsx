// switchyard pane: watches the session and draws a compact panel below the prompt, a docked pane,
// and a live file per session for the TUI. It only observes: every hook passes `e` on unchanged and
// returns what `next` answered; its own work runs after, unawaited, and any failure turns the
// drawing off instead of reaching Claude Code.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { SwitchyardChatTarget, SwitchyardLive, SwitchyardMerge, SwitchyardTuiFrame } from '../types'
import {
  HEARTBEAT_MS,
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
import { drawBand, drawPane } from './harness-ui'
import {
  addTool,
  goalText,
  feedText,
  fromJsonl,
  heuristicLessons,
  isRedirect,
  isNotable,
  createJsonlReader,
  sessionSummaries,
  staleTodos,
  turnRow,
  lessonsFromTranscript,
  isTrivial,
  modelPrompt,
  signalsOf,
  mergeLessons,
  mergeStore,
  newTurn,
  parseLessons,
  pointOf,
  toJsonl,
  todosFrom,
  trendOf,
} from './learn.mjs'
import type { Goal, Harness, Lesson, TrendPoint, TurnRow, TurnSignals } from './learn.mjs'

const PANE = 'switchyard'
const BG = '#000000'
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
// an image newly copied while the full TUI is open: offered for one press, never attached unasked
const noteEditing = atom({ plugin: 'switchyard', key: 'noteEditing' } as const, null) // the lesson being noted in the pane
const clipOffer = atom({ plugin: 'switchyard', key: 'clipOffer' } as const, false)
// the panel below the prompt: null until /switchyard:panel, then on or off (S.panel holds the userConfig default)
const panelOn = atom({ plugin: 'switchyard', key: 'panel' } as const, null)
// the learning harness as the pane draws it: goal, lessons, trend, mode
const harness = atom({ plugin: 'switchyard', key: 'harness' } as const, { goal: null, lessons: [], trend: null, mode: 'manual' } as Harness)

type Eng = EngineInterface
type Options = { openOnStart?: boolean; liveFile?: boolean; watchOnStart?: boolean; panel?: boolean; lessonsMode?: string }
type Data = { s: SwitchyardLive; ready: SwitchyardMerge[]; now: number }

// Module state: rebuilt from `$.state` at session.start after a reload.
const S = {
  state: initState() as SwitchyardLive,
  isBroken: false,
  writer: null as ReturnType<typeof createWriter> | null,
  liveFile: true,
  openOnStart: false,
  watchOnStart: false,
  panel: true,
  lessonsWaiting: 0,
  goal: null as Goal | null,
  sessionId: '',
  tuiFull: false,
  os: '' as '' | 'mac' | 'linux' | 'windows',
  clipSig: null as string | null,
  clipBusy: false,
  cacheDir: '',
  cmds: [] as { name: string; description: string }[],
  tui: null as Awaited<ReturnType<Eng['process']['open']>>['token'] | null,
  // learning harness: the store, the turn being watched, trend points (lessonsWaiting and goal are above)
  lessons: [] as Lesson[],
  lessonsMode: 'manual' as Harness['mode'],
  lessonsFile: '',
  lessonsLoad: null as Promise<void> | null,
  points: [] as TrendPoint[],
  pastPoints: [] as TrendPoint[],
  turns: [] as TurnRow[], // this session's turns, for the pane's per-turn rows
  todoTurns: 0, // turns since the todos last changed, for the stale nudge // every earlier session's turns, oldest first, from the transcript pass
  sig: null as TurnSignals | null,
  contextFed: false, // prompt.context has sent the kept lessons to this conversation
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
  S.lessonsLoad = loadLessons($, cwd, S.state.sessionId === S.sessionId).catch(() => {})
  void S.lessonsLoad.then(() => learnFromPast($, cwd)).catch(() => {})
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
    if (name === 'switchyard:panel') return void (await setPanel($, args))
    if (name === 'switchyard:learn') return void noteTui($, await setLessonsMode($, args), false)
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
  // Claude Code attaches an @file's content to a typed prompt but not to a plugin's, and a plugin's own prompt
  // reaches none of its own hooks: the content goes after the text in marked blocks, which the TUI's trace hides
  const files = await fileMentions($, text)
  const full = files.length ? `${text}\n\n${files.join('\n\n')}` : text
  if (target?.agentId) {
    await $.session.send({ to: { agentId: target.agentId }, text: full })
    dispatch($, { t: 'note', text: `sent to agent: ${target.title}` })
    return
  }
  // wait: false joins a running turn, as a prompt typed mid-turn does, instead of waiting for idle and being lost
  // a plugin's own prompt reaches none of its own hooks: the harness hears the box's message here, and kept
  // lessons not yet sent ride along in a marked block (the TUI's trace hides it, as it hides an @file's content)
  const feed = S.isBroken ? '' : harnessSubmit($, text, S.state.turn.running)
  if (!S.isBroken) quiet(() => publishHarness($))
  const lessons = feed ? `\n\n<switchyard-lessons>\n${feed}\n</switchyard-lessons>` : ''
  await $.prompt.submit(isPerson ? { text: full + lessons, asUser: true, wait: false } : { text: `Message from the switchyard TUI: ${full}`, wait: false })
}

// What Claude Code attaches for each `@path` of a typed prompt, which a plugin's prompt never gets: a file read
// by the Read tool itself (so the person's deny rules bind as they do for a mention, and the text is in Read's
// numbered form; `#L10-20` reads those lines), a folder as its listing. Relative to the session's folder,
// absolute or ~/; agents' @names and paths that aren't there stay plain text.
async function fileMentions($: Eng, text: string): Promise<string[]> {
  const cwd = await $.session.cwd()
  const home = (await $.env.get('HOME')) || ''
  const out: string[] = []
  for (const m of text.matchAll(/(?:^|\s)@((?:~\/|\/|\.{1,2}\/)?[\w.\-\/]*[\w\/])(?:#L(\d+)(?:-(\d+))?)?/g)) {
    const rel = m[1] ?? ''
    const p = (rel.startsWith('/') ? rel : rel.startsWith('~/') ? `${home}/${rel.slice(2)}` : `${cwd}/${rel}`).replace(/\/+$/, '')
    const from = m[2] ? Number(m[2]) : undefined
    const to = m[3] ? Number(m[3]) : from
    try {
      const st = await $.fs.stat(p)
      if (st.kind === 'dir') {
        const names = (await $.fs.list(p)).map(x => (x.kind === 'dir' ? `${x.name}/` : x.name)).sort()
        out.push(`<switchyard-file path="${p}/">\nListing of ${p}/:\n${names.map(n => `- ${n}`).join('\n')}\n</switchyard-file>`)
        continue
      }
      if (st.kind !== 'file') continue
      const input = { file_path: p, ...(from !== undefined && { offset: from, limit: Math.max(1, (to ?? from) - from + 1) }) }
      if ((await $.tool.check({ tool: 'Read', input })).decision === 'deny') continue // a deny rule: Claude Code attaches nothing either
      const r = await $.tool.call({ tool: 'Read', ...input })
      if ('deny' in r && r.deny) continue
      if (r.isError || !r.text) continue
      out.push(`<switchyard-file path="${p}${m[2] ? `#L${m[2]}${m[3] ? `-${m[3]}` : ''}` : ''}">\n${r.text}\n</switchyard-file>`)
    } catch {
      // not there: an agent's name or plain text
    }
    if (out.length >= 10) break
  }
  return out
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
// full-screen TUI is open, an image newly copied to the clipboard is offered as a button: copying text from a
// browser, Slack or Finder can put a picture on the clipboard too, and that must never ride along unasked.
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
      await update($, clipOffer, () => !first && hasImage) // what was already on the clipboard at open is not offered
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

// args 'on', 'off', or anything else toggles; returns the new state
async function setPanel($: Eng, args: string) {
  const a = args.trim()
  const v = a === 'on' ? true : a === 'off' ? false : !((await read($, panelOn)) ?? S.panel)
  await update($, panelOn, () => v)
  return v
}

// ---------- learning harness: lessons from each main turn, kept ones fed back to Claude ----------
// The store is one JSONL file per project, outside the repo so nothing gets committed by accident.
async function loadLessons($: Eng, cwd: string, isSameSession: boolean) {
  S.lessonsFile = `${S.cacheDir}/switchyard/lessons/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}.jsonl`
  S.lessons = (await $.fs.exists(S.lessonsFile)) ? fromJsonl(await $.fs.read(S.lessonsFile)) : []
  // after a reload the goal and mode survive in the atom; a new session starts without a goal
  const prev = await read($, harness)
  if (isSameSession) {
    // a goal kept from before the wrapper fix may clean to nothing: then there is none
    const text = prev.goal ? goalText(prev.goal.text) : ''
    S.goal = prev.goal && text ? { ...prev.goal, text } : null
    S.lessonsMode = prev.mode
  }
  S.contextFed = isSameSession
  await publishHarness($)
}

// Since day one: every earlier session of this project, oldest first, through the deterministic pass alone (no
// model reads history). A transcript unchanged since the last pass is not read again; this session is learned live.
async function learnFromPast($: Eng, cwd: string) {
  const home = (await $.env.get('HOME')) || ''
  const slug = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  const dir = `${(await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`}/projects/${slug}`
  if (!home || !(await $.fs.exists(dir))) return
  const seenFile = `${S.cacheDir}/switchyard/lessons/${slug}.seen.json`
  // per transcript: its size when last read and the trend points it gave, so an unchanged one is never read again
  const seen: Record<string, { size: number; points: TrendPoint[] }> = (await $.fs.exists(seenFile)) ? JSON.parse(await $.fs.read(seenFile).catch(() => '{}')) : {}
  const files = []
  for (const x of await $.fs.list(dir)) {
    if (x.kind !== 'file' || !x.name.endsWith('.jsonl') || x.name === `${S.sessionId}.jsonl`) continue
    const st = await $.fs.stat(`${dir}/${x.name}`).catch(() => null)
    if (st) files.push({ name: x.name, size: st.size, mtime: st.mtimeMs })
  }
  files.sort((a, b) => a.mtime - b.mtime)
  const points: TrendPoint[] = []
  let found: Lesson[] = []
  for (const f of files) {
    const was = seen[f.name]
    if (was && was.size === f.size) {
      points.push(...was.points)
      continue
    }
    // read in 4 MiB pieces, keeping only what the pass needs, so a transcript of any size fits in memory
    // shortcut: a character cut at a piece's edge reads as U+FFFD inside that line's text; read bytes if it matters
    const rd = createJsonlReader()
    const entries: object[] = []
    for (let at = 0; at < f.size; at += 4 * 1024 * 1024)
      entries.push(...rd.push(await $.fs.read(`${dir}/${f.name}`, { offset: at, length: 4 * 1024 * 1024 })))
    entries.push(...rd.end())
    const r = lessonsFromTranscript(entries, f.name.replace(/\.jsonl$/, ''))
    points.push(...r.points)
    found = [...found, ...r.lessons] // history is offered, never kept unasked
    seen[f.name] = { size: f.size, points: r.points.slice(-50) }
  }
  S.pastPoints = points.slice(-200)
  if (found.length) S.lessons = mergeLessons(S.lessons, found)
  await saveLessons($)
  await $.fs.write(seenFile, JSON.stringify(seen))
}

async function publishHarness($: Eng) {
  S.lessonsWaiting = S.lessons.filter(l => l.status === 'pending').length
  await update($, harness, () => ({ goal: S.goal, lessons: S.lessons, trend: trendOf([...S.pastPoints, ...S.points]), mode: S.lessonsMode,
    turns: S.turns, sessions: sessionSummaries(S.lessons), stale: staleTodos(S.goal, S.todoTurns) }))
}

async function saveLessons($: Eng) {
  // shortcut: read-merge-write, not locked; two sessions saving in the same instant can still lose one change
  if (S.lessonsFile && (await $.fs.exists(S.lessonsFile))) S.lessons = mergeStore(S.lessons, fromJsonl(await $.fs.read(S.lessonsFile)))
  await publishHarness($)
  if (S.lessonsFile) await $.fs.write(S.lessonsFile, toJsonl(S.lessons))
}

async function setLesson($: Eng, id: string, status: Lesson['status']) {
  S.lessons = S.lessons.map(l => (l.id === id ? { ...l, status } : l))
  await saveLessons($)
}

async function setNote($: Eng, id: string, text: string) {
  const note = text.replace(/\s+/g, ' ').trim().slice(0, 200)
  S.lessons = S.lessons.map(l => (l.id === id ? { ...l, note: note || undefined, notedAt: Date.now() } : l))
  await update($, noteEditing, () => null)
  await saveLessons($)
}

async function setLessonsMode($: Eng, arg: string) {
  const a = arg.trim()
  S.lessonsMode = a === 'auto' || a === 'manual' ? a : S.lessonsMode === 'auto' ? 'manual' : 'auto'
  await publishHarness($)
  return S.lessonsMode === 'auto' ? 'switchyard lessons: auto (new lessons are kept at once).' : 'switchyard lessons: manual (new lessons wait in the pane for keep or drop).'
}

// A main prompt starts a turn (one typed into a running turn joins it); kept lessons not yet sent go with it.
function harnessSubmit($: Eng, raw: string, isMidTurn: boolean) {
  const text = raw.replace(/<switchyard-file[\s\S]*?<\/switchyard-file>/g, '').trim()
  if (isMidTurn && S.sig) S.sig = { ...S.sig, redirect: S.sig.redirect || isRedirect(text) }
  else S.sig = newTurn(text)
  const goal = goalText(text)
  if (!S.goal && goal) S.goal = { text: goal, source: 'first-prompt', todos: [] }
  // the conversation's first prompt gets them all from prompt.context, which runs after this
  const fresh = S.contextFed ? S.lessons.filter(l => l.status === 'kept' && !l.fedAt) : []
  const feed = feedText(fresh)
  const now = Date.now()
  if (feed) S.lessons = S.lessons.map(l => (fresh.includes(l) ? { ...l, fedAt: now } : l))
  quiet(() => saveLessons($))
  return feed
}

async function harnessTool($: Eng, tool: string, input: unknown, isError: boolean) {
  if (S.sig) S.sig = addTool(S.sig, { tool, summary: summarize(tool, input), isError })
  if (S.goal && (tool === 'TodoWrite' || tool === 'TaskCreate' || tool === 'TaskUpdate')) {
    S.goal = { ...S.goal, todos: todosFrom(tool, input, S.goal.todos) }
    S.todoTurns = 0
    await publishHarness($)
  }
}

// After a main turn: the small fast model reads a digest of it; no answer or no lessons falls back to the signals.
async function learnTurn($: Eng, sig: TurnSignals) {
  S.points = [...S.points, pointOf(sig)].slice(-50)
  S.turns = [...S.turns, turnRow(sig, Date.now())].slice(-20)
  S.todoTurns++
  // deterministic first: the turn's facts and the rule-made drafts; the model only sees a turn that holds
  // something to learn from, and only to confirm, sharpen or drop those drafts
  const meta = { sessionId: S.sessionId, now: Date.now() }
  const drafts = heuristicLessons(sig, meta)
  if (!isTrivial(sig) && isNotable(signalsOf(sig))) {
    let found: Lesson[] = []
    try {
      const r = await $.model.complete({ model: 'haiku', prompt: modelPrompt(sig, drafts), timeoutMs: 60000 })
      if (r.isAnswered) found = parseLessons(r.text, meta)
    } catch {
      // no model (offline, cloud session, allowlist): the drafts below
    }
    if (!found.length) found = drafts
    if (S.lessonsMode === 'auto') found = found.map(l => ({ ...l, status: 'kept' as const }))
    S.lessons = mergeLessons(S.lessons, found)
  }
  await saveLessons($)
}

async function rows($: Eng): Promise<Data | null> {
  if (await read($, broken)) return null
  await read($, tick)
  const s = await read($, live)
  if (!s) return null
  return { s, ready: await read($, merges), now: Date.now() }
}

export const register: Register = (on, options) => {
  const opts = (options ?? {}) as Options
  S.liveFile = opts.liveFile !== false
  S.openOnStart = opts.openOnStart === true
  S.watchOnStart = opts.watchOnStart === true
  S.panel = opts.panel !== false

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    safe($, () => startSession($, e.cwd, e.isInteractive))
    return r
  })

  S.lessonsMode = opts.lessonsMode === 'auto' ? 'auto' : 'manual'

  // ---------- learning harness ----------
  on('command.run', { command: 'switchyard:learn' }, async ($, e) => ({ text: await setLessonsMode($, e.args) }))
    .catch(($, e, next) => next(e)) // our fault: the command file tells the model the hooks are not loaded

  // a new conversation in this project starts with the kept lessons
  on('prompt.context', async ($, e, next) => {
    const r = await next(e)
    await S.lessonsLoad
    const text = feedText(S.lessons, 30)
    const now = Date.now()
    S.contextFed = true
    // shortcut: past 30 kept lessons the oldest are marked sent though cut; rank them if stores grow that big
    S.lessons = S.lessons.map(l => (l.status === 'kept' && !l.fedAt ? { ...l, fedAt: now } : l))
    quiet(() => saveLessons($))
    return text ? { ...r, blocks: [...r.blocks, { name: 'switchyard-lessons', text }] } : r
  }).catch(($, e, next) => next(e)) // a fault of ours passes the event on as if we were not here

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
      const sig = S.sig && { ...S.sig, answer: e.answer ?? '' }
      S.sig = null
      if (sig && !S.isBroken) quiet(() => learnTurn($, sig)) // not awaited: the model call never holds the turn up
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
    if (!e.agentId && !S.isBroken) quiet(() => harnessTool($, e.tool, e, !!r.isError || 'deny' in r))
    return r
  }).catch(($, e, next) => next(e)) // a fault of ours passes the event on as if we were not here

  on('agent.spawn', async ($, e, next) => {
    dispatch($, { t: 'spawn', toolUseId: e.tool_use_id, desc: e.description, type: e.subagentType })
    // a subagent starts with the kept lessons
    const feed = S.isBroken ? '' : feedText(S.lessons)
    const r = await next(feed ? { ...e, prompt: `${feed}\n\n${e.prompt}` } : e)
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

  on('command.run', { command: 'switchyard:panel' }, async ($, e) => {
    return { text: `switchyard panel ${(await setPanel($, e.args)) ? 'on' : 'off'}.` }
  }).catch(($, e, next) => next(e)) // our fault: the command file tells the model the panel is not loaded

  // The panel takes the status line's slot under the prompt; off, or no row to spare, the person's own status line shows.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    try {
      if (e.props.maxRows < 1 || !((await read($, panelOn)) ?? S.panel)) return next(e)
      const d = await rows($)
      if (!d) return next(e)
      const el = $.ui.resolve(e)
      const hl = headline(d.s, d.now)
      const band = drawBand(el, { headline: hl, effort: S.state.effort == null ? null : String(S.state.effort), goal: S.goal, waiting: S.lessonsWaiting, counts: hl.counts, columns: e.props.columns })
      return e.props.maxRows < 2 ? <el.Box height={1} overflow="hidden" flexDirection="column">{band}</el.Box> : band
    } catch {
      fail($)
      return next(e)
    }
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
    if (!m) {
      // a main prompt (not a command): watch its turn, and send the kept lessons it has not had yet
      // only what a person typed is a turn of theirs: not a task notification, a schedule, a peer or a relay
      const isPerson = ['composer', 'bridge', 'sdk'].includes(e.origin?.kind ?? 'composer')
      const feed = e.command || e.isMeta || S.isBroken || !isPerson ? '' : harnessSubmit($, e.text, !!e.turnId)
      return next(feed ? { ...e, context: [...(e.context ?? []), feed] } : e)
    }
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
    const offer = await read($, clipOffer)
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
          {offer ? (
            <Button key="attach-clip" label="📎 attach copied image" onPress={() => void update($, clipOffer, () => false).then(() => pasteImage($)).catch(() => {})} />
          ) : (
            <Button key="paste-image" label="Paste image" onPress={() => void pasteImage($).catch(() => {})} />
          )}
          {files.map(f => (
            <Button key={`drop-${f}`} plain label={`▪ ${f.split('/').pop()} ✕`} onPress={() => void update($, attachments, list => list.filter(x => x !== f)).catch(() => {})} />
          ))}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    try {
      if (await read($, broken)) return next(e)
      const el = $.ui.resolve(e)
      const { Box } = el
      const quietly = (p: Promise<unknown>) => void p.catch(() => {})
      return (
        <Box flexDirection="column" backgroundColor={BG}>
          {drawPane(el, await read($, harness), {
            columns: e.props.bodyColumns,
            // everything is drawn and Claude Code scrolls the pane (wheel, arrows, page keys); fitting it to the
            // window would leave nothing to scroll
            rows: Number.MAX_SAFE_INTEGER,
            now: Date.now(),
            onKeep: id => quietly(setLesson($, id, 'kept')),
            onDrop: id => quietly(setLesson($, id, 'dropped')),
            onMode: () => quietly(setLessonsMode($, '')),
            editing: await read($, noteEditing),
            // the note's field takes the keys at once, or the typing would go to Claude Code's prompt
            onNoteStart: id => quietly(update($, noteEditing, () => id).then(() => $.ui.open({ id: PANE, title: 'switchyard pane', backgroundColor: BG, focus: true })).then(() => $.ui.focus({ requestId: PANE, key: `note-input-${id}` }))),
            onNote: (id, text) => quietly(setNote($, id, text)),
          })}
        </Box>
      )
    } catch {
      fail($)
      return next(e)
    }
  })
}
