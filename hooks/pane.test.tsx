import { expect, test } from 'claude-code/testing'

declare function setTimeout(fn: () => void, ms: number): unknown
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Beneath = (event: string, hook: (...args: any[]) => unknown) => unknown

const band = (surface: 'terminal' | 'desktop') =>
  ({
    plugin: 'switchyard',
    component: 'AbovePrompt',
    surface,
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: 120, scroll: { offset: 0, bodyRows: 6 }, view: {} },
  }) as const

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

test('band and pane show usage, a waiting permission check and agent counts', async ($, on) => {
  engine(on as Beneath, () => ({
    value: { startedAt: 0, context: { tokens: 84000, window: 200000, percent: 42 }, rateLimits: [{ kind: 'five_hour', percentUsed: 37 }], cost: { usd: 3.21 } },
  }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await settle()
  await $.tool.check({ tool: 'Bash', input: { command: 'npm publish' }, tool_use_id: 'tu1' })
  await settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount(band(surface))
    expect((await ui.find({ type: 'Text', text: /42%/ }))?.text).toContain('ctx')
    expect((await ui.find({ type: 'Text', text: /\$3\.21/ }))?.text).toContain('$3.21')
    expect((await ui.find({ type: 'Text', text: /◆ Bash {2}npm publish {2}waiting/ }))?.text).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /0 running/ }))?.text).toBeTruthy()
    await ui.unmount()
    const p = await $.ui.mount(pane(surface))
    expect((await p.find({ type: 'Text', text: /none this session/ }))?.text).toBeTruthy()
    await p.unmount()
  }
})

test('a failing usage read leaves the band drawing', async ($, on) => {
  engine(on as Beneath, () => {
    throw new Error('no usage yet')
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await settle()
  const ui = await $.ui.mount(band('terminal'))
  expect((await ui.find({ type: 'Text', text: /agents/ }))?.text).toBeTruthy()
  await ui.unmount()
})

test('the status line under the prompt is hidden while switchyard is loaded', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>status line from another plugin</Text>
  })
  const ui = await $.ui.mount({
    plugin: 'switchyard',
    component: 'StatusLine',
    surface: 'terminal',
    props: { text: 'status line from another plugin', isManaged: false, isWorking: false, maxRows: 3, scroll: { offset: 0, bodyRows: 3 }, view: {} },
  } as never)
  expect(await ui.find({ type: 'Text', text: /status line/ })).toBeUndefined()
  await ui.unmount()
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
