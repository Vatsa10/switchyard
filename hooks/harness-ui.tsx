// The learning harness drawn: the pane (now, lessons waiting, kept, trend) and the two-line status band.
// Pure: each takes the element table `$.ui.resolve(e)` gave and the data, and returns an element.
import type { Elements, RenderChildren } from 'claude-code'

import type { Goal, Harness, Lesson, SessionSummary, Trend, TurnRow } from './learn.mjs'
import type { headline } from './live.mjs'

type El = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button' | 'Input'>
const ORANGE = 'claude'

const KIND = {
  worked: { glyph: '✓', color: 'success' },
  failed: { glyph: '✗', color: 'error' },
  redirect: { glyph: '↻', color: 'warning' },
  decision: { glyph: '◆', color: 'suggestion' },
  open: { glyph: '⚠', color: 'claude' },
} as const

const cut = (t: string, n: number) => (t.length > n ? t.slice(0, Math.max(0, n - 1)) + '…' : t)

const progress = (goal: Goal) => {
  const total = goal.todos.length
  const done = goal.todos.filter(t => t.done).length
  const fill = total ? Math.round((done / total) * 10) : 0
  return { done, total, fill }
}

// a goal whose text is empty is no goal; one without todos has nothing to measure, so no bar and no 0/0
const goalOf = (g: Goal | null) => (g && g.text.trim() ? g : null)

function bar(el: El, fill: number) {
  const { Text } = el
  return (
    <Text>
      <Text color="success">{'█'.repeat(fill)}</Text>
      <Text dimColor>{'░'.repeat(10 - fill)}</Text>
    </Text>
  )
}

// One lesson, its whole text wrapped to the pane's width (nothing cut): kind beside the text where there is room,
// above it where the pane is narrow; a pending one's keep / drop on the row below.
const LABEL = 12
const stacked = (width: number) => width < LABEL + 16
function lessonRow(el: El, l: Lesson, width: number, buttons: RenderChildren, input: RenderChildren) {
  const { Box, Text } = el
  const k = KIND[l.kind]
  const label = <Text color={k.color}>{`${k.glyph} ${l.kind}`}</Text>
  const body = (
    <Box flexDirection="column" flexGrow={1} flexShrink={1}>
      <Text wrap="wrap">{l.text}</Text>
      {l.note ? <Text dimColor wrap="wrap">✎ {l.note}</Text> : null}
    </Box>
  )
  const indent = stacked(width) ? 0 : LABEL
  return (
    <Box key={`lesson-${l.id}`} flexDirection="column" width={width}>
      {stacked(width) ? (
        <Box flexDirection="column">
          {label}
          {body}
        </Box>
      ) : (
        <Box flexDirection="row">
          <Box width={LABEL} flexShrink={0}>{label}</Box>
          {body}
        </Box>
      )}
      {buttons ? <Box flexDirection="row" paddingLeft={indent} gap={1}>{buttons}</Box> : null}
      {input ? <Box paddingLeft={indent}>{input}</Box> : null}
    </Box>
  )
}
// How many rows a wrapped line of this length takes at this width.
const lines = (len: number, width: number) => Math.max(1, Math.ceil(len / Math.max(1, width)))
// How many rows a lesson takes at this width (text, note, button row, note input), to fit the lists to the pane.
const rowsOf = (l: Lesson, width: number, editing: boolean) => {
  const tw = stacked(width) ? width : width - LABEL
  return (stacked(width) ? 1 : 0) + lines(l.text.length, tw) + (l.note ? lines(l.note.length + 2, tw) : 0) + 1 + (editing ? 1 : 0)
}

const md = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const turnHead = (t: TurnRow, n: number) =>
  `#${n} ✗${t.errors} ↻${t.retries} ✎${t.edits} tests ${t.testsPass + t.testsFail ? `${t.testsPass}/${t.testsPass + t.testsFail}` : '—'}`

function turnRow(el: El, t: TurnRow, n: number) {
  const { Box, Text } = el
  const all = t.testsPass + t.testsFail
  return (
    <Box key={`turn-${n}`}>
      <Text wrap="wrap">
        <Text dimColor>#{n} </Text>
        <Text color={t.errors > 0 ? 'error' : undefined} dimColor={!t.errors}>✗{t.errors}</Text>
        <Text dimColor> ↻{t.retries} ✎{t.edits} tests </Text>
        <Text color={t.testsFail ? 'error' : all ? 'success' : undefined} dimColor={!all}>{all ? `${t.testsPass}/${all}` : '—'}</Text>
        {t.redirect ? <Text color="warning"> ↻ redirect</Text> : null}
        <Text>  {t.prompt}</Text>
      </Text>
    </Box>
  )
}

function sessionRow(el: El, s: SessionSummary) {
  const { Box, Text } = el
  return (
    <Box key={`session-${s.sessionId}`} flexDirection="column">
      <Text wrap="wrap">
        <Text dimColor>{md(s.from)}</Text>
        {(Object.keys(KIND) as (keyof typeof KIND)[]).map(k => (
          <Text key={k} color={KIND[k].color}> {KIND[k].glyph}{s.counts[k] ?? 0}</Text>
        ))}
      </Text>
      {s.top.map(l => (
        <Text key={l.id} dimColor wrap="wrap">  · {l.text}</Text>
      ))}
    </Box>
  )
}

function trendLine(el: El, t: Trend | null, columns: number) {
  const { Text } = el
  if (!t) return <Text dimColor wrap="wrap">trend  shows after 4 turns</Text>
  // errors, redirects and retries going down (-1) is better; tests use the same sign
  const arrow = (d: -1 | 0 | 1) =>
    d < 0 ? <Text color="success">↓</Text> : d > 0 ? <Text color="error">↑</Text> : <Text dimColor>→</Text>
  const pass = t.recent.testsPass
  const all = pass + t.recent.testsFail
  return (
    <Text wrap="wrap">
      <Text dimColor>trend  errors </Text>
      {arrow(t.dir.errors)}
      <Text dimColor>  redirects </Text>
      {arrow(t.dir.redirects)}
      <Text dimColor>  retries </Text>
      {arrow(t.dir.retries)}
      <Text dimColor>  tests </Text>
      <Text color={t.dir.tests < 0 ? 'success' : t.dir.tests > 0 ? 'error' : undefined} dimColor={t.dir.tests === 0}>
        {all ? `${pass}/${all}` : '—'}
      </Text>
    </Text>
  )
}

export function drawPane(
  el: El,
  hv: Harness,
  o: {
    columns: number
    rows: number
    now: number
    editing: string | null
    onKeep(id: string): void
    onDrop(id: string): void
    onMode(): void
    onNoteStart(id: string): void
    onNote(id: string, text: string): void
  },
) {
  const { Box, Text, Button, Input } = el
  const w = Math.max(1, o.columns) // the pane's real width: a row wider than it spills past the edge
  const rule = <Text dimColor>{'─'.repeat(w)}</Text>
  const out: RenderChildren[] = []
  let above = 0 // rows drawn before the budgeted lists (lessons wrap)

  const goal = goalOf(hv.goal)
  if (goal) {
    const p = progress(goal)
    out.push(
      <Box key="goal">
        <Text wrap="wrap">
          <Text color={ORANGE} bold>NOW  </Text>
          <Text>{goal.text}</Text>
          {p.total ? <Text> </Text> : null}
          {p.total ? bar(el, p.fill) : null}
          {p.total ? <Text dimColor> {p.done}/{p.total}</Text> : null}
        </Text>
      </Box>,
    )
    above += lines(5 + goal.text.length + (p.total ? 16 : 0), w)
  } else {
    out.push(
      <Box key="goal">
        <Text dimColor wrap="wrap">NOW  no goal yet · your first prompt sets it</Text>
      </Box>,
    )
    above += lines(44, w)
  }
  if (typeof hv.stale === 'string') {
    out.push(
      <Box key="stale">
        <Text color="warning" wrap="wrap">⚠ {hv.stale}</Text>
      </Box>,
    )
    above += lines(hv.stale.length + 2, w)
  }
  out.push(<Box key="rule1">{rule}</Box>)
  above += 1

  const shown = hv.lessons.filter(l => l.status !== 'dropped')
  const pending = shown.filter(l => l.status === 'pending')
  const kept = shown.filter(l => l.status === 'kept').sort((a, b) => b.ts - a.ts)
  const manual = hv.mode === 'manual'
  const noteButton = (l: Lesson) => <Button key={`note-${l.id}`} onPress={() => o.onNoteStart(l.id)}>note</Button>
  const noteInput = (l: Lesson) =>
    o.editing === l.id ? (
      <Input key={`note-input-${l.id}`} placeholder="one line, Enter saves" autoFocus onSubmit={v => o.onNote(l.id, v)} />
    ) : null

  if (shown.length === 0) {
    out.push(
      <Box key="empty">
        <Text dimColor wrap="wrap">lessons appear after each turn: what worked, what failed, your redirects, decisions</Text>
      </Box>,
    )
    above += lines(82, w)
  } else {
    out.push(
      <Box key="waiting" flexDirection="row" justifyContent="space-between" flexWrap="wrap">
        <Text color={pending.length ? 'warning' : undefined} dimColor={!pending.length}>
          waiting for you ({pending.length})
        </Text>
        <Button key="mode" onPress={o.onMode}>
          {hv.mode}
        </Button>
      </Box>,
    )
    above += 1
    for (const l of pending) {
      out.push(
        lessonRow(
          el,
          l,
          w,
          manual
            ? [
                <Button key={`keep-${l.id}`} onPress={() => o.onKeep(l.id)}>keep</Button>,
                <Button key={`drop-${l.id}`} onPress={() => o.onDrop(l.id)}>drop</Button>,
                noteButton(l),
              ]
            : [noteButton(l)],
          noteInput(l),
        ),
      )
      above += rowsOf(l, w, o.editing === l.id)
    }
  }

  // rows left for the lists below: the pane's rows less what is drawn above and the 3 trailing rows (rule, trend,
  // resize hint); each list gets its header and what fits, keeping a row for "+n more"
  let room = Math.max(0, o.rows - above - 3)
  const section = (key: string, title: string, items: { node: RenderChildren; rows: number }[], none?: string) => {
    if (!items.length && !none) return
    out.push(
      <Box key={key}>
        <Text color={ORANGE} bold>{title}</Text>
      </Box>,
    )
    room -= 1
    if (!items.length) {
      out.push(
        <Box key={`${key}-none`}>
          <Text dimColor>{none}</Text>
        </Box>,
      )
      room -= 1
      return
    }
    let n = 0
    for (const it of items) {
      if (it.rows > room - (n < items.length - 1 ? 1 : 0)) break
      out.push(it.node)
      room -= it.rows
      n++
    }
    if (n < items.length) {
      out.push(
        <Box key={`${key}-more`}>
          <Text dimColor wrap="wrap">+{items.length - n} more · widen or scroll</Text>
        </Box>,
      )
      room -= 1
    }
  }

  if (shown.length)
    section(
      'kept',
      'kept',
      kept.map(l => ({ node: lessonRow(el, l, w, [noteButton(l)], noteInput(l)), rows: rowsOf(l, w, o.editing === l.id) })),
      'none yet',
    )
  const turns = hv.turns ?? []
  section(
    'turns',
    'turns',
    turns
      .map((t, i) => ({ t, n: i + 1 }))
      .slice(-5)
      .reverse()
      .map(({ t, n }) => ({
        node: turnRow(el, t, n),
        rows: lines(turnHead(t, n).length + (t.redirect ? 11 : 0) + 2 + t.prompt.length, w),
      })),
  )
  section(
    'sessions',
    'sessions',
    (hv.sessions ?? []).map(s => ({
      node: sessionRow(el, s),
      rows: lines(20, w) + s.top.reduce((n, l) => n + lines(l.text.length + 4, w), 0),
    })),
  )

  out.push(
    <Box key="rule2">{rule}</Box>,
    <Box key="trend">{trendLine(el, hv.trend, w)}</Box>,
    // Claude Code lets the person drag the dock's edge (and keeps the width); nothing says so unless we do
    <Box key="resize">
      <Text dimColor wrap="wrap">drag the │ edge to resize · wheel or ↑↓ to scroll</Text>
    </Box>,
  )
  return <Box flexDirection="column">{out}</Box>
}

// A rate limit as a 5-cell bar: ` · 7d ██░░░ 19% ↻113h`.
function limitBar(el: El, l: { label: string; pct: number; resets: string | null }) {
  const { Text } = el
  const fill = Math.min(5, Math.max(0, Math.round((l.pct / 100) * 5)))
  const color = l.pct >= 90 ? 'error' : l.pct >= 70 ? 'warning' : 'text'
  return (
    <Text key={`limit-${l.label}`}>
      <Text dimColor> · {l.label} </Text>
      <Text color={color}>{'█'.repeat(fill)}</Text>
      <Text dimColor>{'░'.repeat(5 - fill)} </Text>
      <Text color={color}>{l.pct}%</Text>
      {l.resets && <Text dimColor> ↻{l.resets}</Text>}
    </Text>
  )
}

export function drawBand(
  el: El,
  b: {
    headline: ReturnType<typeof headline>
    goal: Goal | null
    waiting: number
    counts: [string, number][]
    columns: number
    effort?: string | null
  },
) {
  const { Box, Text } = el
  const hl = b.headline
  const w = Math.max(20, b.columns)
  const fill = hl.pct == null ? 0 : Math.round((hl.pct / 100) * 10)
  const ctxColor = hl.pct == null ? ORANGE : hl.pct >= 85 ? 'error' : hl.pct >= 65 ? 'warning' : ORANGE
  const c = Object.fromEntries(b.counts)
  const goal = goalOf(b.goal)
  const p = goal && progress(goal)
  const measured = (p?.total ?? 0) > 0
  // the goal text gets what the rest of line 2 leaves
  const tail =
    (measured ? ` ██████████ ${p!.done}/${p!.total}` : '') +
    (b.waiting > 0 ? ` · ${b.waiting} lessons waiting` : '') +
    ` · agents ${c.running ?? 0} running ${c.waiting ?? 0} waiting ${c.done ?? 0} done ${c.failed ?? 0} failed`
  return (
    <Box flexDirection="column">
      <Box key="l1" height={1} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color={ORANGE} bold>✻ {hl.model}</Text>
          {b.effort ? <Text dimColor> · effort {b.effort}</Text> : null}
          <Text dimColor> · ctx </Text>
          <Text color={ctxColor}>{'█'.repeat(fill)}</Text>
          <Text dimColor>{'░'.repeat(10 - fill)} {hl.pct == null ? '—' : hl.pct + '%'}</Text>
          {hl.usd && <Text dimColor> · </Text>}
          {hl.usd && <Text color={ORANGE}>{hl.usd}</Text>}
          {hl.limits.map(l => limitBar(el, l))}
        </Text>
      </Box>
      <Box key="l2" height={1} overflow="hidden">
        <Text wrap="truncate-end">
          {goal && p ? (
            <Text>
              <Text color={ORANGE} bold>NOW </Text>
              <Text>{cut(goal.text, Math.max(8, w - 4 - tail.length))}</Text>
              {measured ? <Text> </Text> : null}
              {measured ? bar(el, p.fill) : null}
              {measured ? <Text dimColor> {p.done}/{p.total}</Text> : null}
            </Text>
          ) : (
            <Text dimColor>no goal</Text>
          )}
          {b.waiting > 0 && <Text color="warning"> · {b.waiting} lessons waiting</Text>}
          <Text dimColor> · agents </Text>
          <Text color={ORANGE}>{c.running ?? 0} running</Text>
          <Text color="warning"> {c.waiting ?? 0} waiting</Text>
          <Text color="success"> {c.done ?? 0} done</Text>
          <Text color="error"> {c.failed ?? 0} failed</Text>
        </Text>
      </Box>
    </Box>
  )
}
