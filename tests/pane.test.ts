import { expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import { fromRaster, rasterColors } from '../hooks/grid'
import { agent } from './agents'

const PANE = {
  plugin: 'agent-dock',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'agent-dock',
  props: {
    title: 'Agents',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
  viewport: { columns: 120, rows: 40, isFullscreen: true },
} as const

const RAW_WORDS = ['TodoWrite', 'general-purpose', 'superpowers:', 'Bash', 'code-reviewer']

type Probe = {
  agents: AgentInfo[]
  /** What the engine answers for every tool call (default: it succeeded). */
  toolResult: unknown
  /** The model id agent.spawn resolves to. */
  model: string
  listCalls: number
  notes: string[]
  /** The tools the plugin registered for the model. */
  tools: { name: string; isDeferred?: unknown }[]
}

/** What the engine itself answers beneath the plugin: nothing runs, all is reported. */
const engine = (on: On, agents: AgentInfo[] = []): Probe => {
  const probe: Probe = { agents, toolResult: { result: {} }, model: 'claude-haiku-5-5', listCalls: 0, notes: [], tools: [] }
  on('agent.list', () => {
    probe.listCalls += 1

    return { value: probe.agents }
  })
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000, percent: 12 }, rateLimits: [] },
  }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }) as never)
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => probe.toolResult as never)
  on('agent.spawn', (_$, e) => ({ model: probe.model, agentId: e.description === 'review it' ? 'a2' : 'a1' }))
  on('command.register', () => ({ value: { command: 'agent-dock' } }))
  on('tool.register', (_$, e) => {
    probe.tools.push({ name: e.name, isDeferred: e.isDeferred })

    return { value: { tool: `mcp__agent-dock__${e.name}` } } as never
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.notify', (_$, e) => {
    probe.notes.push(`${e.title ?? ''}|${e.text}`)

    return { value: { isSent: true, channel: 'auto' } as never }
  })

  return probe
}

const boot = async ($: Engine) => {
  await $.session.start({ cwd: 'C:/work', surface: 'terminal', isInteractive: true })
}

type Found = { text?: string; props?: Record<string, unknown> }
type Finder = {
  find: (q: { type: string }) => Promise<Found | undefined>
  findAll: (q: { type: string }) => Promise<readonly Found[]>
}

/** The text rows of the pane's Raster, decoded from its cells. */
const lines = async (ui: Finder) => {
  const raster = await ui.find({ type: 'Raster' })
  if (raster === undefined) {
    return []
  }

  return fromRaster(String(raster.props?.cells), Number(raster.props?.columns)).map(l =>
    l.replace(/^\d (?=[?◇◆!+] )/, ''),
  )
}
const textsOf = async (ui: Finder) => (await lines(ui)).join('\n')

const spawn = (description: string, subagentType: string) => ({
  tool_use_id: `toolu_${description}`,
  prompt: 'look',
  description,
  subagentType,
  provider: { plugin: 'engine', tier: 'core' },
  parentModel: 'sonnet',
  background: false,
  fork: false,
}) as const

/** Claude recording a finding with the dock's own tool. */
const note = (kind: string, text: string) => ({ tool: 'mcp__agent-dock__note_finding', kind, text }) as never

const done = (turnId: string, extra: Record<string, unknown> = {}) =>
  ({ answer: 'ok', durationMs: 1000, isAborted: false, turnId, reason: 'answer', ...extra }) as never

test('an idle pane is a black panel that says so', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  const ui = await $.ui.mount(PANE)

  const root = await ui.find({ type: 'Box' })
  expect(root?.props.backgroundColor).toBe('#000000')
  expect(root?.props.minHeight).toBe(30)
  expect(root?.props.width).toBe(40)

  // the whole body is one Raster: every character is a cell, there are no Text rows
  const raster = await ui.find({ type: 'Raster' })
  expect(raster?.key).toBe('dock')
  expect(raster?.props.columns).toBe(40)
  expect(Number(raster?.props.rows)).toBeGreaterThan(8)
  expect(await ui.findAll({ type: 'Text' })).toHaveLength(0)
  expect(await ui.findAll({ type: 'Raster' })).toHaveLength(1)

  const shown = await textsOf(ui)
  expect(shown).toContain('Idle')
  expect(shown).toContain('HELPERS')
  expect(shown).toContain('No helpers right now')
  expect(shown).toContain('CONTEXT')
  expect(shown).toContain('Context 12% full')
  expect(shown).toContain('KEY FINDINGS')
  expect(shown).toContain('Nothing yet - Claude notes assumptions')
  expect(shown).toContain('and design hints here.')
  await ui.unmount()
})

test('an unknown context says so', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  const ui = await $.ui.mount(PANE)

  expect(await textsOf(ui)).toContain('Context ?')
  await ui.unmount()
})

test('a todo list draws progress, the active task and what Claude is doing', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  await $.turn.start({ text: 'refactor the scraper', turnId: 't1' })
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'Read code', status: 'completed', activeForm: 'Reading code' },
      { content: 'Write fix', status: 'in_progress', activeForm: 'Writing the fix' },
      { content: 'Run tests', status: 'pending', activeForm: 'Running tests' },
    ],
  })
  await clock.advance(30_000)

  const ui = await $.ui.mount(PANE)
  const shown = await textsOf(ui)

  expect(shown).toContain('Writing the fix')
  expect(shown).toContain('Doing: Updating the task list')
  expect(shown).toContain('1/3  33%')
  expect(shown).toContain('elapsed 30s')
  // the first step was already done in the plan's first write: that says nothing about pace
  expect(shown).toContain('estimating time left')
  expect(shown).not.toContain('left (estimate)')
  expect(shown).not.toContain('Finished: Read code')
  for (const word of RAW_WORDS) {
    expect(shown).not.toContain(word)
  }
  await ui.unmount()
})

test('with two items done the pane gives an estimate in minutes', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  await $.turn.start({ text: 'ship it', turnId: 't1' })
  const plan = (a: string, b: string, c: string, d: string) => ({
    tool: 'TodoWrite' as const,
    todos: [
      { content: 'One', status: a, activeForm: 'Doing one' },
      { content: 'Two', status: b, activeForm: 'Doing two' },
      { content: 'Three', status: c, activeForm: 'Doing three' },
      { content: 'Four', status: d, activeForm: 'Doing four' },
    ] as never,
  })
  await $.tool.call(plan('in_progress', 'pending', 'pending', 'pending'))
  await clock.advance(60_000)
  await $.tool.call(plan('completed', 'in_progress', 'pending', 'pending'))
  await clock.advance(60_000)
  await $.tool.call(plan('completed', 'completed', 'in_progress', 'pending'))

  const ui = await $.ui.mount(PANE)
  const shown = await textsOf(ui)

  expect(shown).toContain('about 2 min left (estimate)')
  await ui.unmount()
})

test('a running helper shows a plain role, its task, status and age', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(on, [agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'running' })])
  await boot($)
  await $.agent.spawn(spawn('map the auth flow', 'Explore'))
  await $.tool.call({ tool: 'Grep', pattern: 'login', agentId: 'a1' } as never)
  await clock.advance(64_000)

  const ui = await $.ui.mount(PANE)
  const shown = await textsOf(ui)

  expect(probe.listCalls).toBeGreaterThan(1)
  expect(shown).toContain('HELPERS  1 working')
  // 40 columns clips the task with an ellipsis; the status and age stay whole.
  expect(shown).toContain('Explorer Map the auth')
  // job, model and elapsed time, one line each
  expect(shown).toContain('\n  Haiku 5.5\n  working 1m04s')
  expect(shown).toContain('Searching code for')
  expect(shown).not.toContain('Explore ')
  await ui.unmount()
})

test('helpers read as plain english, live first, with finished ones summarised', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(on, [
    agent({ id: 'a1', type: 'general-purpose', description: 'fix the login bug', status: 'running' }),
    agent({ id: 'a2', type: 'superpowers:code-reviewer', description: 'review it', status: 'running' }),
  ])
  await boot($)
  await $.agent.spawn(spawn('fix the login bug', 'general-purpose'))
  await clock.advance(10_000)
  await $.agent.spawn(spawn('review it', 'superpowers:code-reviewer'))
  await clock.advance(10_000)

  let ui = await $.ui.mount(PANE)
  let shown = await lines(ui)
  expect(shown.join('\n')).toContain('HELPERS  2 working')
  const rows = shown.filter(l => /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] \S/.test(l))
  expect(rows).toHaveLength(2)
  // newest live helper first
  expect(rows[0]).toContain('Reviewer')
  expect(rows[1]).toContain('Helper Fix the login')
  await ui.unmount()

  probe.agents = [
    agent({ id: 'a1', type: 'general-purpose', description: 'fix the login bug', status: 'completed' }),
    agent({ id: 'a2', type: 'superpowers:code-reviewer', description: 'review it', status: 'running' }),
  ]
  await clock.advance(5_000)
  ui = await $.ui.mount(PANE)
  shown = await lines(ui)
  const text = shown.join('\n')
  expect(text).toContain('HELPERS  1 of 2 working')
  expect(text).toContain('✓ Helper')
  expect(text).toMatch(/done in \d+s/)
  for (const word of RAW_WORDS) {
    expect(text).not.toContain(word)
  }
  await ui.unmount()
})

test('a long helper run raises a notification in plain words', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(on, [agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'running' })])
  await boot($)
  await $.agent.spawn(spawn('map the auth flow', 'Explore'))
  await clock.advance(70_000)
  probe.agents = [agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'completed' })]
  await clock.advance(2_000)

  expect(probe.notes).toHaveLength(1)
  expect(probe.notes[0]).toContain('Helper finished')
  expect(probe.notes[0]).toContain('Explorer: Map the auth flow (done in')
})

test('the dock gives Claude a note_finding tool and tells it what a finding is', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const probe = engine(on)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' }] }) as never)
  await boot($)

  expect(probe.tools).toEqual([
    { name: 'note_finding', isDeferred: false },
    { name: 'chat_rule', isDeferred: false },
  ])
  const composed = await $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['terminal'],
    tools: [],
    outputStyle: null,
    traits: [],
  } as never)
  const ids = composed.sections.map(x => x.id)
  expect(ids).toEqual(['intro', 'agent-dock:findings', 'agent-dock:rules'])
  const section = composed.sections[1]
  expect(section?.scope).toBe('session')
  for (const words of ['mcp__agent-dock__note_finding', 'assumption', 'developed', 'surprising', 'Never note', 'errors']) {
    expect(section?.text).toContain(words)
  }
})

test('a helper that finishes does not leave a finding of its own', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on, [agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'completed' })])
  await boot($)
  await $.turn.complete(
    done('t9', {
      agentId: 'a1',
      answer: '## Summary\n\nThe auth flow starts in login.ts and ends in session.ts. More detail follows below.',
    }),
  )

  const ui = await $.ui.mount(PANE)
  const shown = await textsOf(ui)

  expect(shown).not.toContain('The auth flow starts in')
  expect(shown).toContain('Nothing yet')
  await ui.unmount()
})

test('edits, failed tests and commands are counted, never listed as findings', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const probe = engine(on)
  await boot($)
  await $.turn.start({ text: 'fix it', turnId: 't1' })
  await $.tool.call({ tool: 'Read', file_path: 'C:/work/a.ts' } as never)
  await $.tool.call({ tool: 'Grep', pattern: 'foo' } as never)
  await $.tool.call({ tool: 'Edit', file_path: 'C:/work/src/a.ts', old_string: 'a', new_string: 'b' } as never)
  await $.tool.call({ tool: 'Write', file_path: 'C:/work/src/b.ts', content: 'x' } as never)
  probe.toolResult = { isError: true, text: 'Exit code 1\n3 failed', result: 'Error: Exit code 1' }
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)

  const ui = await $.ui.mount(PANE)
  const shown = (await lines(ui)).join('\n')

  expect(shown).toContain('Nothing yet')
  expect(shown).not.toContain('Changed 2 files')
  expect(shown).not.toContain('Tests failed')
  expect(shown).toContain('Read 1 file, searched 1 time, made 2')
  expect(shown).toContain('edits, ran 1 command')
  expect(shown).not.toContain('error')
  for (const word of RAW_WORDS) {
    expect(shown).not.toContain(word)
  }
  await ui.unmount()
})

test('a note from Claude becomes a labelled finding, without a permission prompt', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  const check = await $.tool.check({ tool: 'mcp__agent-dock__note_finding', input: {} } as never)
  expect(check.decision).toBe('allow')

  const ran = (await $.tool.call(note('design', 'Departure modes belong in the race config, not the UI.'))) as {
    result?: unknown
  }
  expect(ran.result).toBe('Noted in KEY FINDINGS.')

  const ui = await $.ui.mount(PANE)
  const shown = await textsOf(ui)
  expect(shown).toContain('◇ Design: Departure modes belong in')
  expect(shown).not.toContain('Nothing yet')
  await ui.unmount()
})

test('a rejected tool call is not counted as an error', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const probe = engine(on)
  await boot($)
  probe.toolResult = { isError: true, text: "The user doesn't want to proceed with this tool use.", result: 'x' }
  await $.tool.call({ tool: 'Edit', file_path: 'C:/work/a.ts', old_string: 'a', new_string: 'b' } as never)

  const ui = await $.ui.mount(PANE)
  const shown = await textsOf(ui)

  expect(shown).toContain('Nothing yet')
  expect(shown).not.toContain('hit 1 error')
  await ui.unmount()
})

test('findings keep to three lines and the width of the pane', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  await $.turn.start({ text: 'x', turnId: 't1' })
  await $.tool.call(note('risk', 'word '.repeat(60)))
  await $.tool.call(
    note('idea', 'Split python -m pytest tests/some/very/long/path/that/goes/on/and/on/forever/test_it.py into suites'),
  )

  const ui = await $.ui.mount(PANE)
  const all = await lines(ui)

  for (const l of all) {
    expect(l.length).toBeLessThanOrEqual(40)
  }
  const risk = all.findIndex(l => l.startsWith('! Risk: '))
  expect(risk).toBeGreaterThan(0)
  expect(all[risk + 1]?.startsWith('  ')).toBe(true)
  expect(all[risk + 2]?.startsWith('  ')).toBe(true)
  expect(all[risk + 3]?.startsWith('  ') ?? false).toBe(false)
  await ui.unmount()
})

test('a finished turn flashes, then settles back to idle', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  await $.turn.start({ text: 'do the thing', turnId: 't1' })
  await clock.advance(30_000)
  await $.turn.complete(done('t1'))

  let ui = await $.ui.mount(PANE)
  const rows = await lines(ui)
  const at = rows.indexOf('Finished')
  expect(at).toBeGreaterThanOrEqual(0)
  // the flash tints the headline: neither the idle grey nor black
  const raster = await ui.find({ type: 'Raster' })
  const columns = Number(raster?.props?.columns)
  const tint = rasterColors(String(raster?.props?.cells))[at * columns]
  expect(tint?.fg).not.toBe(0)
  expect(tint?.fg).not.toBe(0x8a8f98)
  expect(await textsOf(ui)).not.toContain('Finished in 30s')
  await ui.unmount()

  await clock.advance(5_000)
  ui = await $.ui.mount(PANE)
  const shown = await textsOf(ui)
  expect(shown).toContain('Idle')
  expect(shown).not.toContain('Stopped by an error')
  await ui.unmount()
})

test('a failed turn flashes as an alarm', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  await $.turn.start({ text: 'do the thing', turnId: 't1' })
  await $.turn.complete(done('t1', { reason: 'error' }))

  const ui = await $.ui.mount(PANE)

  expect(await textsOf(ui)).toContain('Stopped by an error')
  await ui.unmount()
})

test('nothing is polled while idle, and polling stops after the flash', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(on)
  await boot($)
  const atStart = probe.listCalls

  await clock.advance(10_000)
  expect(probe.listCalls).toBe(atStart)

  await $.turn.start({ text: 'work', turnId: 't1' })
  await clock.advance(3_000)
  expect(probe.listCalls).toBeGreaterThanOrEqual(atStart + 3)

  await $.turn.complete(done('t1'))
  await clock.advance(6_000)
  const settled = probe.listCalls
  await clock.advance(10_000)
  expect(probe.listCalls).toBe(settled)
})

test('clearing the session empties the pane', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  await $.tool.call(note('surprise', 'Two copies of the scoring code exist.'))
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)

  const ui = await $.ui.mount(PANE)
  const shown = await textsOf(ui)

  expect(shown).toContain('Nothing yet')
  expect(shown).toContain('Context ?')
  expect(shown).not.toContain('scoring code')
  await ui.unmount()
})

test('a plan with nothing done yet says it is estimating', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  await $.turn.start({ text: 'refactor the scraper', turnId: 't1' })
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'Read code', status: 'in_progress', activeForm: 'Reading code' },
      { content: 'Write fix', status: 'pending', activeForm: 'Writing the fix' },
    ],
  })
  await clock.advance(5_000)

  const ui = await $.ui.mount(PANE)
  const shown = await textsOf(ui)

  expect(shown).toContain('elapsed 5s')
  expect(shown).toContain('estimating time left')
  await ui.unmount()
})

test('a running turn without a plan always shows a time line', { timeoutMs: 60_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  await $.turn.start({ text: 'think about it', turnId: 't1' })
  await clock.advance(4_000)

  let ui = await $.ui.mount(PANE)
  let shown = await textsOf(ui)
  expect(shown).toContain('elapsed 4s')
  expect(shown).toContain('no estimate yet')
  await ui.unmount()

  // two finished turns teach the pane how long a turn usually takes
  await $.turn.complete(done('t1'))
  for (const id of ['t2', 't3']) {
    await $.turn.start({ text: 'again', turnId: id })
    await clock.advance(40_000)
    await $.turn.complete(done(id))
  }
  await $.turn.start({ text: 'once more', turnId: 't4' })
  await clock.advance(10_000)

  ui = await $.ui.mount(PANE)
  shown = await textsOf(ui)
  expect(shown).toContain('elapsed 10s')
  expect(shown).toContain('left (typical turn)')
  await ui.unmount()
})

test('a helper shows its job, its model and its own elapsed time', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(on, [agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'running' })])
  probe.model = 'claude-haiku-5-5'
  await boot($)
  await $.agent.spawn(spawn('map the auth flow', 'Explore'))
  await clock.advance(7_000)

  const ui = await $.ui.mount(PANE)
  const rows = await lines(ui)
  const job = rows.findIndex(l => l.includes('Explorer'))

  expect(job).toBeGreaterThanOrEqual(0)
  expect(rows[job + 1]).toBe('  Haiku 5.5')
  expect(rows[job + 2]).toContain('working 7s')
  await ui.unmount()
})

type Blit = { requestId: string; key: string; cells: string; columns?: number; rows?: number }

/** Records every blit that reaches the engine and every state write the plugin makes. */
const record = (on: On) => {
  const seen = { blits: [] as Blit[], writes: 0 }
  on('ui.blit', (_$, e) => {
    seen.blits.push(e as Blit)

    return { value: {} }
  })
  on('state.set', (_$, e, next) => {
    seen.writes += 1

    return next(e)
  })

  return seen
}

test('the frame timer blits about 15 times a second while a turn runs', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  await $.turn.start({ text: 'work work', turnId: 't1' })
  const raster = await ui.find({ type: 'Raster' })
  const columns = Number(raster?.props?.columns)
  const rows = Number(raster?.props?.rows)
  seen.blits.length = 0

  await clock.advance(1_000)

  expect(seen.blits.length).toBeGreaterThanOrEqual(14)
  expect(seen.blits.length).toBeLessThanOrEqual(16)
  for (const b of seen.blits) {
    expect(b.requestId).toBe('agent-dock')
    expect(b.key).toBe('dock')
    expect(b.columns).toBe(columns)
    expect(b.rows).toBe(rows)
    expect(b.cells).toMatch(/^[A-Za-z0-9+/]+={0,2}$/)
    // three u32 words per cell, standard padded base64
    expect(b.cells.length).toBe(4 * Math.ceil((columns * rows * 12) / 3))
  }
  // the colours move from frame to frame, the words stay put
  expect(new Set(seen.blits.map(b => b.cells)).size).toBeGreaterThan(10)
  expect(fromRaster(seen.blits[0]?.cells ?? '', columns)[0]).toBe(fromRaster(seen.blits[10]?.cells ?? '', columns)[0])
  await ui.unmount()
})

test('a frame touches no state: animation writes nothing', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  await $.turn.start({ text: 'work work', turnId: 't1' })
  await clock.advance(100)
  // the recorder does see writes: starting a turn made some
  expect(seen.writes).toBeGreaterThan(0)
  seen.writes = 0
  seen.blits.length = 0

  // 10 frames, none of them the once-a-second snapshot
  await clock.advance(660)

  expect(seen.blits.length).toBeGreaterThanOrEqual(9)
  expect(seen.writes).toBe(0)
  await ui.unmount()
})

test('the timer shows the elapsed time moving without a redraw', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  await $.turn.start({ text: 'work work', turnId: 't1' })
  const columns = Number((await ui.find({ type: 'Raster' }))?.props?.columns)

  await clock.advance(5_200)

  const last = seen.blits[seen.blits.length - 1]
  expect(fromRaster(last?.cells ?? '', columns).join('\n')).toContain('elapsed 5s')
  await ui.unmount()
})

test('idle means no blits and no state writes at all', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(on)
  const seen = record(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  await clock.advance(100)
  seen.blits.length = 0
  seen.writes = 0
  const polled = probe.listCalls

  await clock.advance(10_000)

  expect(seen.blits).toHaveLength(0)
  expect(seen.writes).toBe(0)
  expect(probe.listCalls).toBe(polled)
  await ui.unmount()
})

test('after a turn the pane flashes, settles with one last blit, then goes quiet', { timeoutMs: 60_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  const columns = Number((await ui.find({ type: 'Raster' }))?.props?.columns)
  await $.turn.start({ text: 'do the thing', turnId: 't1' })
  await clock.advance(5_000)
  await $.turn.complete(done('t1'))
  await clock.advance(1_000)
  expect(fromRaster(seen.blits[seen.blits.length - 1]?.cells ?? '', columns)[0]).toBe('Finished')

  await clock.advance(5_000)
  const settled = seen.blits.length
  expect(fromRaster(seen.blits[settled - 1]?.cells ?? '', columns)[0]).toBe('Idle')

  seen.writes = 0
  await clock.advance(10_000)
  expect(seen.blits).toHaveLength(settled)
  expect(seen.writes).toBe(0)
  await ui.unmount()
})

test('before the pane has drawn, the timer has nothing to blit', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)
  await $.turn.start({ text: 'work work', turnId: 't1' })

  await clock.advance(2_000)

  expect(seen.blits).toHaveLength(0)
})

test('a helper is stamped with the model its spawn resolved', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(on, [agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'running' })])
  probe.model = 'claude-sonnet-4-5-20250929'
  await boot($)
  await $.agent.spawn(spawn('map the auth flow', 'Explore'))
  await clock.advance(1_000)

  const ui = await $.ui.mount(PANE)

  expect(await textsOf(ui)).toContain('Sonnet 4.5')
  await ui.unmount()
})

/** A clock like `mock.clock`, counting the timer dispatches that reach the engine: each one wakes the sandbox. */
const countedClock = (on: On, now: number) => {
  const seen = { wakeups: 0 }
  const counting = ((...args: unknown[]) => {
    const wrapped = args.map(a =>
      typeof a === 'function' && args[0] === 'clock.every'
        ? (...inner: unknown[]) => {
            seen.wakeups += 1

            return (a as (...x: unknown[]) => unknown)(...inner)
          }
        : a,
    )

    return (on as (...x: unknown[]) => unknown)(...wrapped)
  }) as On

  return { clock: mock.clock(counting, { now }), timers: seen }
}

test('nothing wakes the sandbox while idle: the frame timer runs only with activity', async ($, on) => {
  const { clock, timers } = countedClock(on, 1_000_000)
  engine(on)
  record(on)
  await boot($)
  await clock.advance(10_000)
  expect(timers.wakeups).toBe(0)

  await $.turn.start({ text: 'work', turnId: 't1' })
  await clock.advance(1_000)
  expect(timers.wakeups).toBeGreaterThanOrEqual(13)

  await $.turn.complete(done('t1'))
  await clock.advance(6_000)
  const quiet = timers.wakeups
  await clock.advance(10_000)

  expect(timers.wakeups).toBe(quiet)
})

test('a slow blit makes frames wait: at most one is in flight', { timeoutMs: 60_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const flight = { now: 0, max: 0, total: 0 }
  on('ui.blit', async () => {
    flight.now += 1
    flight.total += 1
    flight.max = Math.max(flight.max, flight.now)
    await clock.sleep(200)
    flight.now -= 1

    return { value: {} }
  })
  await boot($)
  const ui = await $.ui.mount(PANE)
  await $.turn.start({ text: 'work work', turnId: 't1' })

  await clock.advance(1_000)

  expect(flight.max).toBe(1)
  expect(flight.total).toBeGreaterThan(1)
  expect(flight.total).toBeLessThan(10)
  await ui.unmount()
})

test('a denied blit stops the painting and asks for one redraw', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = { blits: 0, invalidations: 0 }
  on('ui.blit', () => {
    seen.blits += 1

    return { value: { deny: 'not mounted' } }
  })
  on('ui.invalidate', (_$, e, next) => {
    seen.invalidations += 1

    return next(e)
  })
  await boot($)
  const ui = await $.ui.mount(PANE)
  await $.turn.start({ text: 'work work', turnId: 't1' })

  await clock.advance(500)

  // the one redraw request mounts it afresh and the denial repeats once; then it waits for the next second
  expect(seen.blits).toBeLessThanOrEqual(2)
  expect(seen.invalidations).toBe(1)
  await ui.unmount()
})

test('a repeated session start does not double the frame rate', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)
  await boot($)
  const ui = await $.ui.mount(PANE)
  await $.turn.start({ text: 'work work', turnId: 't1' })
  seen.blits.length = 0

  await clock.advance(1_000)

  expect(seen.blits.length).toBeGreaterThanOrEqual(14)
  expect(seen.blits.length).toBeLessThanOrEqual(16)
  await ui.unmount()
})

test('a helper that only waits does not keep the frame timer awake', async ($, on) => {
  const { clock, timers } = countedClock(on, 1_000_000)
  engine(on, [agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'waiting' })])
  const seen = record(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  seen.blits.length = 0

  await clock.advance(10_000)

  expect(timers.wakeups).toBe(0)
  expect(seen.blits).toHaveLength(0)
  await ui.unmount()
})

test('"#2" in a prompt tells the model which finding it means; other prompts pass untouched', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  const sent: { text: string; context?: readonly string[] }[] = []
  on('prompt.submit', (_$, e) => {
    sent.push({ text: e.text, context: e.context })

    return { text: e.text } as never
  })
  await boot($)
  await $.turn.start({ text: 'x', turnId: 't1' })
  await $.tool.call(note('assumption', 'Times are local Finnish time.'))
  await $.tool.call(note('risk', 'Saved races have no backup.'))
  const ui = await $.ui.mount(PANE)
  const rows = await lines(ui)
  expect(rows.some(l => l.startsWith('! Risk: Saved races'))).toBe(true)
  await ui.unmount()

  await $.prompt.submit({ text: 'why did #1 happen, and what about #2?' } as never)
  await $.prompt.submit({ text: 'just a normal question' } as never)
  await $.prompt.submit({ text: 'what is #9' } as never)

  expect(sent[0]?.context?.join(' ')).toContain('#1 = "Saved races have no backup."')
  expect(sent[0]?.context?.join(' ')).toContain('#2 = "Times are local Finnish time."')
  expect(sent[1]?.context).toBeUndefined()
  expect(sent[2]?.context).toBeUndefined()
})

const press = async (ui: unknown, key: string) => {
  await (ui as { press: (q: { key: string }) => Promise<unknown> }).press({ key })
}

test('tabs: four buttons at the top, Main first, and pressing one changes the view', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(on)
  await boot($)
  await $.turn.start({ text: 'fix the scraper', turnId: 't1' })
  await $.tool.call({ tool: 'Read', file_path: 'C:/work/src/parser.ts' } as never)
  await $.tool.call({ tool: 'Edit', file_path: 'C:\\work\\src\\app.ts', old_string: 'a', new_string: 'b' } as never)
  probe.toolResult = { result: {}, isError: true, text: 'boom' }
  await $.tool.call({ tool: 'Edit', file_path: 'C:/work/src/never.ts', old_string: 'a', new_string: 'b' } as never)
  await clock.advance(100)

  const ui = await $.ui.mount(PANE)
  const buttons = await ui.findAll({ type: 'Button' })
  expect(buttons.slice(0, 4).map(b => b.key)).toEqual(['tab-main', 'tab-rules', 'tab-files', 'tab-usage'])
  expect(await textsOf(ui)).toContain('KEY FINDINGS')

  await press(ui, 'tab-rules')
  let shown = await textsOf(ui)
  expect(shown).toContain('No rules yet')
  expect(shown).not.toContain('KEY FINDINGS')

  await press(ui, 'tab-files')
  shown = await textsOf(ui)
  expect(shown).toContain('CHANGED  1 file')
  expect(shown).toContain('src/app.ts')
  expect(shown).toContain('READ ONLY  1 file')
  expect(shown).toContain('src/parser.ts')
  expect(shown).not.toContain('never.ts')

  await press(ui, 'tab-usage')
  shown = await textsOf(ui)
  expect(shown).toContain('LIMITS')
  expect(shown).toContain('12%')

  await press(ui, 'tab-main')
  expect(await textsOf(ui)).toContain('KEY FINDINGS')
  await ui.unmount()
})

test('tabs: "#1" in a prompt still means the first finding while another tab is open', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  let context: unknown
  on('prompt.submit', (_$, e) => {
    context = e.context

    return { text: e.text } as never
  })
  await boot($)
  await $.tool.call(note('risk', 'The parser drops empty rows silently.'))
  const ui = await $.ui.mount(PANE)
  await press(ui, 'tab-files')
  await $.prompt.submit({ text: 'fix #1' } as never)
  expect(JSON.stringify(context)).toContain('drops empty rows')
  await ui.unmount()
})

test('CONTEXT comes above HELPERS', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  const shown = await textsOf(ui)
  expect(shown.indexOf('CONTEXT')).toBeGreaterThan(-1)
  expect(shown.indexOf('CONTEXT')).toBeLessThan(shown.indexOf('HELPERS'))
  await ui.unmount()
})

const rule = (input: Record<string, unknown>) => ({ tool: 'mcp__agent-dock__chat_rule', ...input }) as never

test('rules Claude records show on the Rules tab, change, go away, and /clear empties them', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)
  expect((await $.tool.check({ tool: 'mcp__agent-dock__chat_rule', input: {} } as never)).decision).toBe('allow')
  const ran = (await $.tool.call(rule({ action: 'add', text: 'Use at most 30% of the GPU.' }))) as { result?: unknown }
  expect(String(ran.result)).toContain('1. Use at most 30% of the GPU.')
  await $.tool.call(rule({ action: 'add', text: 'Answer in Finnish.' }))
  const ui = await $.ui.mount(PANE)
  await press(ui, 'tab-rules')
  let shown = await textsOf(ui)
  expect(shown).toContain('RULES  2 active')
  expect(shown).toContain('1 Use at most 30% of the GPU.')

  await $.tool.call(rule({ action: 'change', number: 1, text: 'Use at most 50% of the GPU.' }))
  await $.tool.call(rule({ action: 'remove', number: 2 }))
  shown = await textsOf(ui)
  expect(shown).toContain('RULES  1 active')
  expect(shown).toContain('50%')
  expect(shown).not.toContain('Finnish')

  const helper = (await $.tool.call(rule({ action: 'remove', number: 1, agentId: 'a1' }))) as { deny?: string }
  expect(helper.deny).toContain('Only the main agent')
  await $.session.end({ sessionId: 's', reason: 'clear' } as never)
  expect(await textsOf(ui)).toContain('No rules yet')
  await ui.unmount()
})

test('a compaction hands Claude the rules again, once; a helper\u2019s own does not', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  on('session.compact', (_$, e) => ({ messages: e.messages }) as never)
  await boot($)
  await $.tool.call(rule({ action: 'add', text: 'Never push to main.' }))
  const start = [{ role: 'user', text: 'Summary.', toolUses: [] }, { role: 'assistant', text: 'Working.', toolUses: [] }]
  const texts = (r: unknown) => ((r as { messages: { text: string }[] }).messages).map(m => m.text)
  const first = await $.session.compact({ trigger: 'auto', messages: start } as never)
  expect(texts(first)).toHaveLength(3)
  expect(texts(first)[1]).toContain('1. Never push to main.')
  const again = await $.session.compact({ trigger: 'auto', messages: (first as { messages: unknown }).messages } as never)
  expect(texts(again)).toEqual(texts(first))
  const helper = await $.session.compact({ trigger: 'auto', agentId: 'a1', messages: start } as never)
  expect(texts(helper)).toHaveLength(2)
})

test('"rule 1" in a prompt means the rule, not finding 1', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  let context: readonly string[] | undefined
  on('prompt.submit', (_$, e) => {
    context = e.context

    return { text: e.text } as never
  })
  await boot($)
  await $.tool.call(note('risk', 'Saved races have no backup.'))
  await $.tool.call(rule({ action: 'add', text: 'Answer in Finnish.' }))
  const ui = await $.ui.mount(PANE)
  await $.prompt.submit({ text: 'drop rule #1' } as never)
  expect(context?.join(' ')).toContain('rule 1 = "Answer in Finnish."')
  expect(context?.join(' ')).not.toContain('backup')
  await ui.unmount()
})
