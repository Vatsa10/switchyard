import { expect, test } from 'claude-code/testing'

import { drawBand, drawPane } from './harness-ui'
import type { Goal, Harness, Lesson, SessionSummary, TurnRow } from './learn.mjs'

declare function setTimeout(fn: () => void, ms: number): unknown
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Beneath = (event: string, hook: (...args: any[]) => unknown) => unknown

const band = (maxRows = 5) =>
  ({
    plugin: 'switchyard',
    component: 'StatusLine',
    surface: 'terminal',
    props: { text: 'status line from another plugin', isManaged: false, isWorking: false, maxRows, columns: 120, scroll: { offset: 0, bodyRows: maxRows }, view: {} },
  }) as never

const pane = (surface: 'terminal' | 'desktop') =>
  ({
    plugin: 'switchyard',
    component: 'Pane',
    requestId: 'switchyard',
    surface,
    props: { title: 'switchyard', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
  }) as const

// The mod's own work runs after each event, unawaited, so a test lets it settle.
const settle = () => new Promise<void>(r => setTimeout(() => r(), 30))

const engine = (on: Beneath, usage: () => unknown) => {
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'S1' }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.after', () => ({ value: undefined }))
  on('session.usage', usage)
  on('env.get', () => ({ value: '/home/t' }))
  on('fs.list', () => ({ value: [] }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.rename', () => ({ value: undefined }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('tool.check', () => ({ decision: 'ask' }))
  on('tool.call', () => ({ result: {} }))
}

test('band shows usage and agent counts; pane shows the harness empty states', async ($, on) => {
  engine(on as Beneath, () => ({
    value: { startedAt: 0, context: { tokens: 84000, window: 200000, percent: 42 }, rateLimits: [{ kind: 'five_hour', percentUsed: 37 }], cost: { usd: 3.21 } },
  }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await settle()
  await $.tool.check({ tool: 'Bash', input: { command: 'npm publish' }, tool_use_id: 'tu1' })
  await settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    if (surface === 'terminal') {
      const ui = await $.ui.mount(band())
      expect((await ui.find({ type: 'Text', text: /42%/ }))?.text).toContain('ctx')
      expect((await ui.find({ type: 'Text', text: /\$3\.21/ }))?.text).toContain('$3.21')
      expect((await ui.find({ type: 'Text', text: /0 running/ }))?.text).toBeTruthy()
      expect(await ui.keepsBeneath()).toBe(false) // meant: the panel replaces the status line
      await ui.unmount()
    }
    const p = await $.ui.mount(pane(surface))
    // the pane is the learning harness now: no goal and no lessons yet
    expect((await p.find({ type: 'Text', text: /no goal yet/ }))?.text).toBeTruthy()
    expect((await p.find({ type: 'Text', text: /lessons appear after each turn/ }))?.text).toBeTruthy()
    await p.unmount()
  }
})

test('a failing usage read leaves the band drawing', async ($, on) => {
  engine(on as Beneath, () => {
    throw new Error('no usage yet')
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await settle()
  const ui = await $.ui.mount(band())
  expect((await ui.find({ type: 'Text', text: /agents/ }))?.text).toBeTruthy()
  expect(await ui.keepsBeneath()).toBe(false)
  await ui.unmount()
})

test('the panel takes the status line slot; /switchyard:panel off gives it back', async ($, on) => {
  engine(on as Beneath, () => ({ value: { startedAt: 0, context: { tokens: 1, window: 100, percent: 1 }, rateLimits: [], cost: { usd: 0 } } }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>status line from another plugin</Text>
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await settle()
  let ui = await $.ui.mount(band())
  expect(await ui.find({ type: 'Text', text: /status line/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /agents/ }))?.text).toBeTruthy()
  await ui.unmount()
  ui = await $.ui.mount(band(0))
  expect(await ui.find({ type: 'Text', text: /status line/ })).toBeTruthy()
  await ui.unmount()
  expect((await $.command.run({ command: 'switchyard:panel', args: 'off' } as never))?.text).toBe('switchyard panel off.')
  ui = await $.ui.mount(band())
  expect(await ui.find({ type: 'Text', text: /status line/ })).toBeTruthy()
  await ui.unmount()
  expect((await $.command.run({ command: 'switchyard:panel', args: '' } as never))?.text).toBe('switchyard panel on.')
})

test('@agent in the prompt goes to that agent and asks for a task', async ($, on) => {
  const sent: unknown[] = []
  on('agent.list', () => ({ value: [{ id: 'a7', description: 'Eval runner', type: 'eval', status: 'running' }] }) as never)
  on('session.send', (_: unknown, e: unknown) => (sent.push(e), { isDelivered: true }) as never)
  let seen = ''
  on('prompt.submit', (_: unknown, e: { text: string }) => ((seen = e.text), { text: e.text }) as never)
  await $.prompt.submit({ text: '@eval add the k^3 eval' } as never)
  expect(sent).toHaveLength(1)
  expect(JSON.stringify(sent[0])).toContain('add the k^3 eval')
  expect(seen).toContain('TaskCreate')
  expect(seen).toContain('Eval runner')
})

test('a prompt without a known @agent passes unchanged', async ($, on) => {
  on('agent.list', () => ({ value: [] }) as never)
  let seen = ''
  on('prompt.submit', (_: unknown, e: { text: string }) => ((seen = e.text), { text: e.text }) as never)
  await $.prompt.submit({ text: 'look at @src/app.ts please' } as never)
  expect(seen).toBe('look at @src/app.ts please')
})

// drawPane and drawBand are pure: a Pane the mod does not handle is drawn by the "engine" hook here, which calls them.
const L = (id: string, kind: Lesson['kind'], status: Lesson['status'], ts = 1): Lesson => ({ id, ts, sessionId: 'S1', kind, text: `${kind} lesson ${id}`, status })
const goal79: Goal = { text: 'slash typeahead', source: 'first-prompt', todos: Array.from({ length: 9 }, (_, i) => ({ text: `t${i}`, done: i < 7 })) }
const noop = { columns: 80, rows: 30, now: 0, editing: null, onKeep: () => {}, onDrop: () => {}, onMode: () => {}, onNoteStart: () => {}, onNote: () => {} }
const drawn = (on: Beneath, draw: (el: Parameters<typeof drawPane>[0]) => unknown) =>
  on('ui.render', ($: { ui: { resolve: (e: unknown) => Parameters<typeof drawPane>[0] } }, e: unknown) => draw($.ui.resolve(e)))
const other = { ...pane('terminal'), requestId: 'harness-test' } as const

test('pane: pending lessons get keep/drop in manual mode, dropped ones are hidden, goal bar 7/9', async ($, on) => {
  const hv: Harness = { goal: goal79, lessons: [L('a', 'failed', 'pending'), L('b', 'worked', 'kept'), L('c', 'decision', 'dropped')], trend: null, mode: 'manual' }
  drawn(on as Beneath, el => drawPane(el, hv, noop))
  const ui = await $.ui.mount(other)
  expect((await ui.find({ type: 'Text', text: /NOW/ }))?.text).toContain('7/9')
  expect(await ui.find({ key: 'keep-a' })).toBeTruthy()
  expect(await ui.find({ key: 'drop-a' })).toBeTruthy()
  expect(await ui.find({ key: 'keep-b' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /lesson c/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /waiting for you/ }))?.text).toContain('(1)')
  expect(await ui.find({ type: 'Text', text: /worked lesson b/ })).toBeTruthy()
  await ui.unmount()
})

test('pane: auto mode draws no keep/drop', async ($, on) => {
  const hv: Harness = { goal: null, lessons: [L('a', 'open', 'pending')], trend: null, mode: 'auto' }
  drawn(on as Beneath, el => drawPane(el, hv, noop))
  const ui = await $.ui.mount(other)
  expect(await ui.find({ key: 'keep-a' })).toBeUndefined()
  expect((await ui.find({ key: 'mode' }))?.text).toContain('auto')
  await ui.unmount()
})

test('pane: empty states say what will appear', async ($, on) => {
  drawn(on as Beneath, el => drawPane(el, { goal: null, lessons: [], trend: null, mode: 'manual' }, noop))
  const ui = await $.ui.mount(other)
  expect(await ui.find({ type: 'Text', text: /no goal yet · your first prompt sets it/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /lessons appear after each turn/ })).toBeTruthy()
  await ui.unmount()
})

test('band: two lines, usage on the first, goal, waiting lessons and agents on the second', async ($, on) => {
  const headline = { model: 'Opus', pct: 42, usd: '$3.21', limits: [], counts: [['running', 1], ['waiting', 0], ['done', 2], ['failed', 0]] as [string, number][] }
  drawn(on as Beneath, el => drawBand(el, { headline, goal: goal79, waiting: 2, counts: headline.counts, columns: 160 }))
  const ui = await $.ui.mount(other)
  expect((await ui.find({ type: 'Box' }))?.children).toHaveLength(2)
  expect((await ui.find({ type: 'Text', text: /42%/ }))?.text).toContain('$3.21')
  const two = (await ui.find({ type: 'Text', text: /lessons waiting/ }))?.text
  expect(two).toContain('2 lessons waiting')
  expect(two).toContain('7/9')
  expect(two).toContain('1 running')
  await ui.unmount()
})

const goalBare: Goal = { text: 'fix the band', source: 'first-prompt', todos: [] }
const hl0 = { model: 'Opus', pct: 42, usd: null, limits: [{ label: '7d', pct: 19, resets: '113h' }], counts: [] as [string, number][] }

test('band: effort and rate limit bars on line 1; a goal without todos has no bar and no 0/0', async ($, on) => {
  drawn(on as Beneath, el => drawBand(el, { headline: hl0, goal: goalBare, waiting: 0, counts: [], columns: 160, effort: 'high' }))
  const ui = await $.ui.mount(other)
  const one = (await ui.find({ type: 'Text', text: /42%/ }))?.text
  expect(one).toContain('effort high')
  expect(one).toContain('7d █░░░░ 19% ↻113h')
  const two = (await ui.find({ type: 'Text', text: /NOW/ }))?.text
  expect(two).toContain('fix the band')
  expect(two).not.toContain('0/0')
  expect(two).not.toContain('░')
  await ui.unmount()
})

test('band: an empty goal text is no goal', async ($, on) => {
  drawn(on as Beneath, el => drawBand(el, { headline: hl0, goal: { ...goalBare, text: '  ' }, waiting: 0, counts: [], columns: 160 }))
  const ui = await $.ui.mount(other)
  expect(await ui.find({ type: 'Text', text: /no goal/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /NOW/ })).toBeUndefined()
  await ui.unmount()
})

test('pane: a goal without todos has no 0/0; empty goal text reads as no goal; stale shows a warning', async ($, on) => {
  let hv: Harness = { goal: goalBare, lessons: [], trend: null, mode: 'manual', stale: 'todos unchanged for 6 turns' }
  drawn(on as Beneath, el => drawPane(el, hv, noop))
  let ui = await $.ui.mount(other)
  const now = (await ui.find({ type: 'Text', text: /NOW/ }))?.text
  expect(now).toContain('fix the band')
  expect(now).not.toContain('0/0')
  expect((await ui.find({ type: 'Text', text: /⚠/ }))?.text).toContain('todos unchanged for 6 turns')
  await ui.unmount()
  hv = { ...hv, goal: { ...goalBare, text: '' }, stale: null }
  ui = await $.ui.mount(other)
  expect(await ui.find({ type: 'Text', text: /no goal yet/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /⚠/ })).toBeUndefined()
  await ui.unmount()
})

test('pane: lessons get a note button, a note line, and an input while being noted', async ($, on) => {
  const noted = { ...L('b', 'worked', 'kept'), note: 'only on macOS' }
  const hv: Harness = { goal: null, lessons: [L('a', 'failed', 'pending'), noted], trend: null, mode: 'auto' }
  drawn(on as Beneath, el => drawPane(el, hv, { ...noop, editing: 'a' }))
  const ui = await $.ui.mount(other)
  expect(await ui.find({ key: 'note-a' })).toBeTruthy()
  expect(await ui.find({ key: 'note-b' })).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /✎/ }))?.text).toContain('only on macOS')
  expect(await ui.find({ key: 'note-input-a' })).toBeTruthy()
  expect(await ui.find({ key: 'note-input-b' })).toBeUndefined()
  await ui.unmount()
})

const T = (prompt: string, o: Partial<TurnRow> = {}): TurnRow =>
  ({ ts: 1, prompt, tools: 3, errors: 0, retries: 0, edits: 1, testsPass: 0, testsFail: 0, redirect: false, ...o }) as TurnRow
const S1: SessionSummary = {
  sessionId: 'S0',
  from: new Date(2026, 11, 9).getTime(),
  to: new Date(2026, 11, 9).getTime(),
  counts: { worked: 2, failed: 1, redirect: 3, decision: 1, open: 0 },
  top: [L('k', 'worked', 'kept')],
}

test('pane: turns (newest first) and sessions render from data and are omitted without it', async ($, on) => {
  let hv: Harness = {
    goal: null,
    lessons: [],
    trend: null,
    mode: 'auto',
    turns: [T('first'), T('second', { errors: 2, testsPass: 3, testsFail: 1, redirect: true })],
    sessions: [S1],
  }
  drawn(on as Beneath, el => drawPane(el, hv, noop))
  let ui = await $.ui.mount(other)
  expect(await ui.find({ type: 'Text', text: /^turns$/ })).toBeTruthy()
  const t2 = (await ui.find({ type: 'Text', text: /second/ }))?.text
  expect(t2).toContain('#2 ✗2 ↻0 ✎1 tests 3/4')
  expect(t2).toContain('↻ redirect')
  expect((await ui.find({ type: 'Text', text: /#1/ }))?.text).toContain('first')
  expect((await ui.find({ type: 'Text', text: /12-09/ }))?.text).toContain('✓2 ✗1 ↻3 ◆1 ⚠0')
  expect(await ui.find({ type: 'Text', text: /· worked lesson k/ })).toBeTruthy()
  await ui.unmount()
  hv = { ...hv, turns: undefined, sessions: [] }
  ui = await $.ui.mount(other)
  expect(await ui.find({ type: 'Text', text: /^turns$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^sessions$/ })).toBeUndefined()
  await ui.unmount()
})
