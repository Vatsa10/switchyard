import { expect, test } from 'claude-code/testing'

import { drawBand, drawPane } from './harness-ui'
import type { Goal, Harness, Lesson } from './learn.mjs'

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
const noop = { columns: 80, rows: 30, now: 0, onKeep: () => {}, onDrop: () => {}, onMode: () => {} }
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
