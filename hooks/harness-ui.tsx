// The learning harness drawn: the pane (now, lessons waiting, kept, trend) and the two-line status band.
// Pure: each takes the element table `$.ui.resolve(e)` gave and the data, and returns an element.
import type { Elements, RenderChildren } from 'claude-code'

import type { Goal, Harness, Lesson, Trend } from './learn.mjs'
import type { headline } from './live.mjs'

type El = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button'>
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

function bar(el: El, fill: number) {
  const { Text } = el
  return (
    <Text>
      <Text color="success">{'█'.repeat(fill)}</Text>
      <Text dimColor>{'░'.repeat(10 - fill)}</Text>
    </Text>
  )
}

function lessonRow(el: El, l: Lesson, width: number, buttons: RenderChildren) {
  const { Box, Text } = el
  const k = KIND[l.kind]
  const label = `${k.glyph} ${l.kind}`.padEnd(12)
  return (
    <Box key={`lesson-${l.id}`} flexDirection="row">
      <Text color={k.color}>{label}</Text>
      <Text>{cut(l.text, Math.max(4, width - 12))}</Text>
      {buttons}
    </Box>
  )
}

function trendLine(el: El, t: Trend | null, columns: number) {
  const { Text } = el
  if (!t) return <Text dimColor>{cut('trend  shows after 4 turns', columns)}</Text>
  // errors, redirects and retries going down (-1) is better; tests use the same sign
  const arrow = (d: -1 | 0 | 1) =>
    d < 0 ? <Text color="success">↓</Text> : d > 0 ? <Text color="error">↑</Text> : <Text dimColor>→</Text>
  const pass = t.recent.testsPass
  const all = pass + t.recent.testsFail
  return (
    <Text>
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
  o: { columns: number; rows: number; now: number; onKeep(id: string): void; onDrop(id: string): void; onMode(): void },
) {
  const { Box, Text, Button } = el
  const w = Math.max(20, o.columns)
  const rule = <Text dimColor>{'─'.repeat(w)}</Text>
  const out: RenderChildren[] = []

  if (hv.goal) {
    const p = progress(hv.goal)
    out.push(
      <Box key="goal">
        <Text>
          <Text color={ORANGE} bold>NOW  </Text>
          <Text>{cut(hv.goal.text, Math.max(4, w - 23))} </Text>
          {bar(el, p.fill)}
          <Text dimColor> {p.done}/{p.total}</Text>
        </Text>
      </Box>,
    )
  } else
    out.push(
      <Box key="goal">
        <Text dimColor>{cut('NOW  no goal yet · your first prompt sets it', w)}</Text>
      </Box>,
    )
  out.push(<Box key="rule1">{rule}</Box>)

  const shown = hv.lessons.filter(l => l.status !== 'dropped')
  const pending = shown.filter(l => l.status === 'pending')
  const kept = shown.filter(l => l.status === 'kept').sort((a, b) => b.ts - a.ts)

  if (shown.length === 0) {
    out.push(
      <Box key="empty">
        <Text dimColor>{cut('lessons appear after each turn: what worked, what failed, your redirects, decisions', w)}</Text>
      </Box>,
    )
  } else {
    const manual = hv.mode === 'manual'
    out.push(
      <Box key="waiting" flexDirection="row" justifyContent="space-between">
        <Text color={pending.length ? 'warning' : undefined} dimColor={!pending.length}>
          waiting for you ({pending.length})
        </Text>
        <Button key="mode" onPress={o.onMode}>
          {hv.mode}
        </Button>
      </Box>,
    )
    for (const l of pending)
      out.push(
        lessonRow(
          el,
          l,
          manual ? w - 16 : w,
          manual && (
            <Box flexDirection="row">
              <Button key={`keep-${l.id}`} onPress={() => o.onKeep(l.id)}>keep</Button>
              <Button key={`drop-${l.id}`} onPress={() => o.onDrop(l.id)}>drop</Button>
            </Box>
          ),
        ),
      )
    // 3 trailing rows: rule, trend, resize hint; 1 for the "kept" header
    const room = Math.max(0, o.rows - out.length - 4)
    out.push(
      <Box key="kept">
        <Text color={ORANGE} bold>kept</Text>
      </Box>,
    )
    if (!kept.length) out.push(
        <Box key="kept-none">
          <Text dimColor>none yet</Text>
        </Box>,
      )
    else if (kept.length > room && room > 0)
      out.push(
        ...kept.slice(0, room - 1).map(l => lessonRow(el, l, w, null)),
        <Box key="kept-more">
          <Text dimColor>+{kept.length - room + 1} more</Text>
        </Box>,
      )
    else out.push(...kept.slice(0, room).map(l => lessonRow(el, l, w, null)))
  }

  out.push(
    <Box key="rule2">{rule}</Box>,
    <Box key="trend">{trendLine(el, hv.trend, w)}</Box>,
    // Claude Code lets the person drag the dock's edge (and keeps the width); nothing says so unless we do
    <Box key="resize">
      <Text dimColor>{cut('drag the │ edge to resize', w)}</Text>
    </Box>,
  )
  return <Box flexDirection="column">{out}</Box>
}

export function drawBand(
  el: El,
  b: { headline: ReturnType<typeof headline>; goal: Goal | null; waiting: number; counts: [string, number][]; columns: number },
) {
  const { Box, Text } = el
  const hl = b.headline
  const w = Math.max(20, b.columns)
  const fill = hl.pct == null ? 0 : Math.round((hl.pct / 100) * 10)
  const ctxColor = hl.pct == null ? ORANGE : hl.pct >= 85 ? 'error' : hl.pct >= 65 ? 'warning' : ORANGE
  const c = Object.fromEntries(b.counts)
  const p = b.goal && progress(b.goal)
  // the goal text gets what the rest of line 2 leaves
  const tail =
    ` ██████████ 0/0` +
    (b.waiting > 0 ? ` · ${b.waiting} lessons waiting` : '') +
    ` · agents ${c.running ?? 0} running ${c.waiting ?? 0} waiting ${c.done ?? 0} done ${c.failed ?? 0} failed`
  return (
    <Box flexDirection="column">
      <Box key="l1" height={1} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color={ORANGE} bold>✻ {hl.model}</Text>
          <Text dimColor> · ctx </Text>
          <Text color={ctxColor}>{'█'.repeat(fill)}</Text>
          <Text dimColor>{'░'.repeat(10 - fill)} {hl.pct == null ? '—' : hl.pct + '%'}</Text>
          {hl.usd && <Text dimColor> · </Text>}
          {hl.usd && <Text color={ORANGE}>{hl.usd}</Text>}
          {hl.limits.map(l => (
            <Text>
              <Text dimColor> · {l.label} </Text>
              <Text color={l.pct >= 90 ? 'error' : l.pct >= 70 ? 'warning' : 'text'}>{l.pct}%</Text>
              {l.resets && <Text dimColor> ↻{l.resets}</Text>}
            </Text>
          ))}
        </Text>
      </Box>
      <Box key="l2" height={1} overflow="hidden">
        <Text wrap="truncate-end">
          {b.goal && p ? (
            <Text>
              <Text color={ORANGE} bold>NOW </Text>
              <Text>{cut(b.goal.text, Math.max(8, w - 4 - tail.length))} </Text>
              {bar(el, p.fill)}
              <Text dimColor> {p.done}/{p.total}</Text>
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
