import { expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import { fromRaster, rasterColors } from '../hooks/grid'
import { agent } from './agents'

/**
 * Realistic flows, driven through the real hooks. The engine beneath the plugin
 * is stubbed (nothing runs); time only moves with mock.clock. The pane body is
 * one Raster, so every assertion decodes its cells back to text rows (and, where
 * colour matters, reads the cell colours with rasterColors).
 *
 * Subagent tool calls: $.tool.call accepts an `agentId`, which the real hook
 * treats as a helper's call. A subagent's final answer is $.turn.complete with
 * an `agentId`. Whether a helper is live comes from the stubbed agent.list.
 */

const pane = (columns: number, rows = 30) =>
  ({
    plugin: 'agent-dock',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'agent-dock',
    props: {
      title: 'Agents',
      isFocused: false,
      bodyColumns: columns,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: rows },
      view: {},
    },
    viewport: { columns: 120, rows: 40, isFullscreen: true },
  }) as const

const RAW_WORDS = [
  'Explore agent',
  'general-purpose',
  'superpowers:',
  'code-reviewer',
  'TodoWrite',
  'agentId',
  'claude-haiku',
  'claude-sonnet',
  'claude-opus',
]
const SPINNER_ROW = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] \S/
const MUTED = 0x8a8f98
const ICONS = ['?', '◇', '◆', '!', '+']
/** Findings start with their reference number ("1 ✓ ..."); most checks look at the rest. */
const unnumber = (row: string): string => row.replace(/^\d (?=[?◇◆!+] )/, '')

type Probe = {
  agents: AgentInfo[]
  /** What the engine answers for every tool call (default: it succeeded). */
  toolResult: unknown
}

type Spawned = { id: string; model: string }

/** What the engine itself answers beneath the plugin: nothing runs, all is reported. */
const engine = (on: On, agents: AgentInfo[] = [], spawned: Record<string, Spawned> = {}): Probe => {
  const probe: Probe = { agents, toolResult: { result: {} } }
  on('agent.list', () => ({ value: probe.agents }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000, percent: 37 }, rateLimits: [] },
  }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }) as never)
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => probe.toolResult as never)
  on('agent.spawn', (_$, e) => ({
    model: spawned[e.description]?.model ?? 'claude-haiku-5-5',
    agentId: spawned[e.description]?.id ?? 'a1',
  }))
  on('command.register', () => ({ value: { command: 'agent-dock' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'auto' } as never }))

  return probe
}

const boot = async ($: Engine) => {
  await $.session.start({ cwd: 'C:/work', surface: 'terminal', isInteractive: true })
}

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

/** The Raster of a mounted pane, decoded. */
type Snap = {
  rows: string[]
  text: string
  cells: string
  columns: number
  height: number
  root: { backgroundColor?: unknown; width?: unknown; minHeight?: unknown }
  textCount: number
  rasterCount: number
}

/** Mounts the pane at a size, decodes what it draws, and unmounts it again. */
const snap = async ($: Engine, columns = 40, bodyRows = 30): Promise<Snap> => {
  const ui = await $.ui.mount(pane(columns, bodyRows))
  const raster = await ui.find({ type: 'Raster' })
  const box = await ui.find({ type: 'Box' })
  const cells = String(raster?.props?.cells ?? '')
  const width = Number(raster?.props?.columns ?? 0)
  const rows = fromRaster(cells, width).map(unnumber)
  const out: Snap = {
    rows,
    text: rows.join('\n'),
    cells,
    columns: width,
    height: Number(raster?.props?.rows ?? 0),
    root: (box?.props ?? {}) as Snap['root'],
    textCount: (await ui.findAll({ type: 'Text' })).length,
    rasterCount: (await ui.findAll({ type: 'Raster' })).length,
  }
  await ui.unmount()

  return out
}

/** The rows from the first one that starts with `heading` to the end. */
const after = (rows: readonly string[], heading: string): string[] => {
  const at = rows.findIndex(l => l.startsWith(heading))

  return at < 0 ? [] : rows.slice(at + 1)
}

/** One finding (its icon row plus indented continuation), joined into a single line of text. */
const finding = (rows: readonly string[], icon: string, contains = ''): string | undefined => {
  const start = rows.findIndex(l => l.startsWith(`${icon} `) && l.includes(contains))
  if (start < 0) {
    return undefined
  }

  const parts = [rows[start]?.slice(2).trim() ?? '']
  for (let i = start + 1; i < rows.length; i++) {
    const l = rows[i] ?? ''
    if (!l.startsWith('  ') || l.trim() === '') {
      break
    }
    parts.push(l.trim())
  }

  return parts.join(' ')
}

/** The colour of one cell of a snapshot or blit. */
const colorAt = (cells: string, columns: number, row: number, col: number) =>
  rasterColors(cells)[row * columns + col]

const rgb = (n: number): [number, number, number] => [(n >> 16) & 255, (n >> 8) & 255, n & 255]

/** Any character that is not one printable width-1 BMP cell. */
// eslint-disable-next-line no-control-regex
const NOT_ONE_CELL = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/

const spawn = (description: string, subagentType: string) =>
  ({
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

const STEP = ['Read the scraper code', 'Fix the parser bug', 'Add a unit test', 'Run the full suite']
const STEP_ING = ['Reading the scraper code', 'Fixing the parser bug', 'Adding a unit test', 'Running the full suite']

const plan = (...status: string[]) => ({
  tool: 'TodoWrite' as const,
  todos: status.map((s, i) => ({
    content: STEP[i] ?? `Step ${i}`,
    status: s,
    activeForm: STEP_ING[i] ?? `Doing ${i}`,
  })) as never,
})

// ---------------------------------------------------------------------------
// 1. idle
// ---------------------------------------------------------------------------

test('scenario 1: an idle pane is black, says Idle, lists no helpers and never animates', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)

  const first = await snap($)
  expect(first.root.backgroundColor).toBe('#000000')
  expect(first.root.width).toBe(40)
  expect(first.root.minHeight).toBe(30)
  // the whole body is one Raster; there is not a single Text element
  expect(first.rasterCount).toBe(1)
  expect(first.textCount).toBe(0)
  expect(first.columns).toBe(40)

  expect(first.rows[0]).toBe('Idle')
  expect(first.text).toContain('HELPERS')
  expect(first.text).toContain('No helpers right now')
  expect(first.text).toContain('CONTEXT')
  expect(first.text).toContain('Context 37% full')
  expect(first.text).toContain('KEY FINDINGS')
  expect(first.text).toContain('Nothing yet')
  // no helper rows at all
  expect(first.rows.filter(l => SPINNER_ROW.test(l))).toHaveLength(0)
  // not a trace of an active turn
  expect(first.text).not.toContain('elapsed')
  expect(first.text).not.toContain('left (')
  expect(first.text).not.toContain('estimat')

  // every cell sits on a pure black background and every written cell has a colour
  const colors = rasterColors(first.cells)
  expect(colors).toHaveLength(first.columns * first.height)
  for (const c of colors) {
    expect(c.bg).toBe(0)
  }
  expect(first.rows.join('').length).toBeGreaterThan(20)
  first.rows.forEach((row, r) => {
    Array.from(row).forEach((ch, c) => {
      if (ch !== ' ') {
        expect(colorAt(first.cells, first.columns, r, c)?.fg ?? 0).not.toBe(0)
      }
    })
  })

  // time passing changes nothing: same cells, no blits, no writes
  seen.blits.length = 0
  seen.writes = 0
  for (const ms of [1_000, 3_000, 7_000, 30_000]) {
    await clock.advance(ms)
    expect((await snap($)).cells).toBe(first.cells)
  }
  expect(seen.blits).toHaveLength(0)
  expect(seen.writes).toBe(0)
})

// ---------------------------------------------------------------------------
// 2. main task flow
// ---------------------------------------------------------------------------

test('scenario 2: a four step task shows the active step, counts, an estimate and Finished steps', { timeoutMs: 120_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)
  await $.turn.start({ text: 'fix the parser bug in the scraper', turnId: 't1' })
  await $.tool.call(plan('in_progress', 'pending', 'pending', 'pending'))
  await clock.advance(20_000)

  // 0 of 4 done: the headline is the step in progress, there is no estimate yet
  let s = await snap($)
  expect(s.rows[0]).toBe('Reading the scraper code')
  expect(s.rows[1]).toBe('Doing: Updating the task list')
  expect(s.text).toContain('0/4  0%')
  expect(s.text).toContain('elapsed 20s')
  expect(s.text).toContain('estimating time left')
  expect(s.text).not.toContain('left (estimate)')
  expect(s.text).toContain('Nothing yet')

  // 1 of 4 done after a minute: the estimate appears, the first Finished step is a finding
  await clock.advance(40_000)
  await $.tool.call(plan('completed', 'in_progress', 'pending', 'pending'))
  s = await snap($)
  expect(s.rows[0]).toBe('Fixing the parser bug')
  expect(s.text).toContain('1/4  25%')
  expect(s.text).toContain('elapsed 1m00s')
  expect(s.text).toMatch(/about \d+ min left \(estimate\)/)
  expect(s.text).not.toContain('estimating time left')
  expect(after(s.rows, 'KEY FINDINGS').some(l => l.includes('Finished:'))).toBe(false)

  // 2 of 4 done after two minutes
  await clock.advance(60_000)
  await $.tool.call(plan('completed', 'completed', 'in_progress', 'pending'))
  s = await snap($)
  expect(s.rows[0]).toBe('Adding a unit test')
  expect(s.text).toContain('2/4  50%')
  expect(s.text).toContain('elapsed 2m00s')
  expect(s.text).toContain('about 2 min left (estimate)')
  const steps = after(s.rows, 'KEY FINDINGS').filter(l => l.startsWith('▸ '))
  expect(steps).toEqual([])
  for (const word of RAW_WORDS) {
    expect(s.text).not.toContain(word)
  }

  // the frame timer keeps the clock lines moving by itself, without a render or a write
  const ui = await $.ui.mount(pane(40))
  const raster = await ui.find({ type: 'Raster' })
  const columns = Number(raster?.props?.columns)
  seen.blits.length = 0
  seen.writes = 0
  await clock.advance(10_000)
  const last = seen.blits[seen.blits.length - 1]
  const live = fromRaster(last?.cells ?? '', columns).join('\n')
  expect(seen.blits.length).toBeGreaterThan(140)
  expect(seen.writes).toBe(0)
  expect(live).toContain('elapsed 2m10s')
  expect(live).toContain('Adding a unit test')
  expect(live).toMatch(/left \(estimate\)/)
  await ui.unmount()

  // the last two steps, then the turn ends
  await clock.advance(50_000)
  await $.tool.call(plan('completed', 'completed', 'completed', 'in_progress'))
  await $.tool.call(plan('completed', 'completed', 'completed', 'completed'))
  await $.turn.complete(done('t1'))
  s = await snap($)
  expect(s.rows[0]).toBe('All done')
  expect(s.text).toContain('4/4  100%')
  expect(s.text).toContain('last turn 3m00s')
  expect(s.text).not.toContain('elapsed')
  expect(s.text).not.toContain('left (')
  expect(after(s.rows, 'KEY FINDINGS').some(l => l.includes('Finished:'))).toBe(false)
})

// ---------------------------------------------------------------------------
// 3. no task list
// ---------------------------------------------------------------------------

test('scenario 3: without a task list the pane still shows elapsed time and a time-left line', { timeoutMs: 120_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)
  await $.turn.start({ text: 'think about it', turnId: 't1' })
  await clock.advance(4_000)

  // no plan and no history: elapsed plus an honest "no estimate"
  let s = await snap($)
  expect(s.rows[0]).not.toBe('Idle')
  expect(s.rows[0]).not.toBe('')
  expect(s.text).toContain('elapsed 4s')
  expect(s.text).toContain('no estimate yet (no task list)')
  expect(s.text).not.toContain('0/')

  // one finished turn is not enough to learn from
  await clock.advance(36_000)
  await $.turn.complete(done('t1'))
  await clock.advance(5_000)
  await $.turn.start({ text: 'again', turnId: 't2' })
  await clock.advance(40_000)
  s = await snap($)
  expect(s.text).toContain('elapsed 40s')
  expect(s.text).toContain('no estimate yet (no task list)')

  // two finished turns of 40 s teach it: the next one is "typical"
  await $.turn.complete(done('t2'))
  await clock.advance(5_000)
  await $.turn.start({ text: 'once more', turnId: 't3' })
  await clock.advance(10_000)
  s = await snap($)
  expect(s.text).toContain('elapsed 10s')
  expect(s.text).toContain('about 30s left (typical turn)')
  expect(s.text).not.toContain('no estimate yet')

  // the frame timer alone moves that line while no state is touched
  const ui = await $.ui.mount(pane(40))
  const columns = Number((await ui.find({ type: 'Raster' }))?.props?.columns)
  seen.blits.length = 0
  seen.writes = 0
  await clock.advance(15_000)
  let live = fromRaster(seen.blits[seen.blits.length - 1]?.cells ?? '', columns).join('\n')
  expect(live).toContain('elapsed 25s')
  expect(live).toContain('about 15s left (typical turn)')
  expect(seen.writes).toBe(0)

  // past the typical length it says so instead of counting below zero
  await clock.advance(25_000)
  live = fromRaster(seen.blits[seen.blits.length - 1]?.cells ?? '', columns).join('\n')
  expect(live).toContain('elapsed 50s')
  expect(live).toContain('taking longer than a typical turn (40s)')
  expect(live).not.toContain('left (typical turn)')
  await ui.unmount()

  // and it is the same after a re-render
  s = await snap($)
  expect(s.text).toContain('taking longer than a typical turn (40s)')
})

// ---------------------------------------------------------------------------
// 4. helpers
// ---------------------------------------------------------------------------

test('scenario 4: helpers get a plain job, a model and their own clock, and their answers stay out of the findings', { timeoutMs: 120_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(
    on,
    [
      agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'running' }),
      agent({ id: 'a2', type: 'superpowers:code-reviewer', description: 'review the parser changes', status: 'running' }),
    ],
    {
      'map the auth flow': { id: 'a1', model: 'claude-haiku-5-5' },
      'review the parser changes': { id: 'a2', model: 'claude-sonnet-5-5' },
    },
  )
  await boot($)
  await $.turn.start({ text: 'investigate the login flow', turnId: 't1' })
  await $.agent.spawn(spawn('map the auth flow', 'Explore'))
  await clock.advance(20_000)
  await $.agent.spawn(spawn('review the parser changes', 'superpowers:code-reviewer'))
  await $.tool.call({ tool: 'Grep', pattern: 'login', agentId: 'a1' } as never)
  await $.tool.call({ tool: 'Read', file_path: 'C:/work/src/parser.ts', agentId: 'a2' } as never)
  await clock.advance(44_000)

  let s = await snap($)
  expect(s.text).toContain('HELPERS  2 working')
  const jobs = s.rows.map((l, i) => ({ l, i })).filter(r => SPINNER_ROW.test(r.l))
  expect(jobs).toHaveLength(2)

  // newest live helper first; each helper is exactly three lines: job, model, status
  const reviewer = jobs[0]
  const explorer = jobs[1]
  expect(reviewer?.l).toMatch(/^\S Reviewer Review the/)
  expect(s.rows[(reviewer?.i ?? 0) + 1]).toBe('  Sonnet 5.5')
  expect(s.rows[(reviewer?.i ?? 0) + 2]).toMatch(/^ {2}working 44s - Reading parser\.ts$/)
  expect(explorer?.l).toMatch(/^\S Explorer Map the auth/)
  expect(s.rows[(explorer?.i ?? 0) + 1]).toBe('  Haiku 5.5')
  expect(s.rows[(explorer?.i ?? 0) + 2]).toMatch(/^ {2}working 1m04s - Searching code for/)
  expect(s.rows[(explorer?.i ?? 0) + 3]).not.toMatch(/^ {2}\S/)
  for (const word of RAW_WORDS) {
    expect(s.text).not.toContain(word)
  }
  expect(s.text).not.toContain('Explore ')

  // The explorer finishes with a long markdown final answer.
  probe.agents = [
    agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'completed' }),
    agent({ id: 'a2', type: 'superpowers:code-reviewer', description: 'review the parser changes', status: 'running' }),
  ]
  await clock.advance(2_000)
  await $.turn.complete(
    done('t1', {
      agentId: 'a1',
      answer: [
        '## Summary',
        '',
        "Sure, here's what I found:",
        '',
        '**The auth flow** starts in `login.ts` and ends in `session.ts`. Everything else is a thin wrapper.',
        '',
        '| file | role |',
        '| --- | --- |',
        '| login.ts | entry |',
        '',
        '```ts',
        'const x = 1',
        '```',
        '',
        '- more detail follows in this list',
      ].join('\n'),
    }),
  )
  s = await snap($)
  expect(s.text).toContain('HELPERS  1 of 2 working')
  // a helper's answer is Claude's to weigh: it never becomes a finding by itself
  expect(after(s.rows, 'KEY FINDINGS').join('\n')).not.toContain('auth flow starts')
  for (const bad of ['**', '`', '##', '|', 'Sure', 'Everything else', 'more detail']) {
    expect(s.text).not.toContain(bad)
  }
  // the finished explorer reads done, with its model and its own total time kept
  const finished = s.rows.findIndex(l => l.startsWith('✓ Explorer'))
  expect(finished).toBeGreaterThan(0)
  expect(s.rows[finished + 1]).toBe('  Haiku 5.5')
  expect(s.rows[finished + 2]).toMatch(/^ {2}done in 1m0[4-6]s$/)
  for (const word of RAW_WORDS) {
    expect(s.text).not.toContain(word)
  }

  // The reviewer ends too, with a chatty first sentence.
  probe.agents = [
    agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'completed' }),
    agent({ id: 'a2', type: 'superpowers:code-reviewer', description: 'review the parser changes', status: 'completed' }),
  ]
  await clock.advance(2_000)
  await $.turn.complete(
    done('t1', { agentId: 'a2', answer: 'I found that the parser change looks correct but lacks a test for empty input.' }),
  )
  s = await snap($)
  expect(s.text).toContain('HELPERS  2 finished')
  expect(s.text).not.toContain('parser change looks correct')
  expect(s.text).toContain('Nothing yet')
  // an ended helper stops counting: its time is frozen however long we wait
  const frozen = s.rows.find(l => l.startsWith('  done in'))
  await clock.advance(30_000)
  expect((await snap($)).text).toContain(frozen ?? 'never')
})

// ---------------------------------------------------------------------------
// 5. findings
// ---------------------------------------------------------------------------

test('scenario 5: routine work never becomes a finding; notes do, newest first, coloured by kind', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const probe = engine(on)
  await boot($)
  await $.turn.start({ text: 'fix everything', turnId: 't1' })

  for (const name of ['a.ts', 'b.ts', 'c.ts']) {
    await $.tool.call({ tool: 'Edit', file_path: `C:/work/src/${name}`, old_string: 'x', new_string: 'y' } as never)
  }
  await $.tool.call({ tool: 'Write', file_path: 'C:/work/src/d.ts', content: 'z' } as never)
  probe.toolResult = { isError: true, text: 'Exit code 1\n2 failed', result: 'Error: Exit code 1' }
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  await $.tool.call({ tool: 'Bash', command: 'node broken.js' } as never)
  probe.toolResult = { result: {} }
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)

  // edits, test runs and failed commands are not news: only the quiet counts line shows them
  let s = await snap($)
  let list = after(s.rows, 'KEY FINDINGS')
  expect(list[0]).toBe('Nothing yet - Claude notes assumptions')
  for (const noise of ['Changed', 'Tests failed', 'Tests passed', 'A command failed', 'error']) {
    expect(list.join('\n')).not.toContain(noise)
  }
  expect(list.join(' ').replace(/\s+/g, ' ')).toMatch(/[Mm]ade 4 edits, ran 3 commands$/)

  // Claude notes an assumption, then a risk: newest first, each with its label
  const answered = (await $.tool.call(note('assumption', 'Scores are summed per team, not per runner.'))) as { result?: unknown }
  expect(answered.result).toBe('Noted in KEY FINDINGS.')
  await $.tool.call(note('risk', 'The scraper breaks if the results page changes its table.'))
  s = await snap($)
  list = after(s.rows, 'KEY FINDINGS')
  expect(finding(list, '!')).toBe('Risk: The scraper breaks if the results page changes its table.')
  expect(finding(list, '?')).toBe('Assumed: Scores are summed per team, not per runner.')
  expect(list.findIndex(l => l.startsWith('! '))).toBeLessThan(list.findIndex(l => l.startsWith('? ')))

  // the risk icon is red, the assumption icon amber
  const riskRow = s.rows.findIndex(l => l.startsWith('! '))
  const [r, g, b] = rgb(colorAt(s.cells, s.columns, riskRow, 2)?.fg ?? 0)
  expect(r).toBeGreaterThan(g)
  expect(r).toBeGreaterThan(b)
  const assumedRow = s.rows.findIndex(l => l.startsWith('? '))
  const [ar, ag, ab] = rgb(colorAt(s.cells, s.columns, assumedRow, 2)?.fg ?? 0)
  expect(ar).toBeGreaterThan(ab)
  expect(ag).toBeGreaterThan(ab)

  // noting the same thing again moves it to the top instead of adding a copy
  await $.tool.call(note('assumption', 'scores are summed per team, not per runner'))
  s = await snap($)
  list = after(s.rows, 'KEY FINDINGS')
  expect(list.filter(l => l.includes('summed per team'))).toHaveLength(1)
  expect(list.findIndex(l => l.startsWith('? '))).toBeLessThan(list.findIndex(l => l.startsWith('! ')))

  // an empty note is refused, and nothing is added
  const refused = (await $.tool.call(note('idea', '  '))) as { deny?: string }
  expect(refused.deny).toContain('Nothing recorded')
  expect(after((await snap($)).rows, 'KEY FINDINGS').filter(l => ICONS.some(i => l.startsWith(`${i} `)))).toHaveLength(2)
  for (const word of RAW_WORDS) {
    expect(s.text).not.toContain(word)
  }
})

// ---------------------------------------------------------------------------
// 6. completion
// ---------------------------------------------------------------------------

test('scenario 6: finishing flashes in colour, settles to Idle and goes quiet; /clear empties the findings', { timeoutMs: 120_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)
  const ui = await $.ui.mount(pane(40))
  const columns = Number((await ui.find({ type: 'Raster' }))?.props?.columns)
  await $.turn.start({ text: 'work on it', turnId: 't1' })
  await $.tool.call(note('design', 'Race data should live in one store, not in each view.'))
  await clock.advance(45_000)
  await $.turn.complete(done('t1'))
  seen.blits.length = 0

  // just finished: the headline flashes in a colour that is neither black nor the idle grey
  await clock.advance(200)
  const frames = (): string[] => seen.blits.map(b => b.cells)
  expect(seen.blits.length).toBeGreaterThanOrEqual(3)
  const first = frames()[0] ?? ''
  expect(fromRaster(first, columns)[0]).toBe('Finished')
  expect(colorAt(first, columns, 0, 0)?.fg).not.toBe(0)
  expect(colorAt(first, columns, 0, 0)?.fg).not.toBe(MUTED)
  expect(fromRaster(first, columns).join('\n')).not.toContain('Finished in 45s')
  expect(fromRaster(first, columns).join('\n')).toContain('Design: Race data should')
  // the words hold still while the colour moves from frame to frame
  const flashColors = new Set(frames().map(f => colorAt(f, columns, 0, 0)?.fg))
  expect(flashColors.size).toBeGreaterThanOrEqual(3)
  for (const f of frames()) {
    expect(fromRaster(f, columns)[0]).toBe('Finished')
  }

  // it fades toward the idle grey as the flash runs out
  const away = (cells: string): number => {
    const [fr, fg, fb] = rgb(colorAt(cells, columns, 0, 0)?.fg ?? 0)
    const [mr, mg, mb] = rgb(MUTED)

    return Math.abs(fr - mr) + Math.abs(fg - mg) + Math.abs(fb - mb)
  }
  const early = frames().slice(0, 6).map(away)
  seen.blits.length = 0
  await clock.advance(3_500)
  const late = frames().slice(-6)
  for (const f of late) {
    expect(fromRaster(f, columns)[0]).toBe('Finished')
  }
  const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length
  expect(avg(late.map(away))).toBeLessThan(avg(early) * 0.6)

  // past the flash window it settles with one last Idle frame; findings stay
  await clock.advance(2_000)
  const settled = seen.blits.length
  const lastRows = fromRaster(seen.blits[settled - 1]?.cells ?? '', columns)
  expect(lastRows[0]).toBe('Idle')
  expect(lastRows.join('\n')).toContain('Design: Race data should')
  expect(lastRows.join('\n')).toContain('last turn 45s')

  // and then nothing at all: no blits, no state writes
  seen.writes = 0
  await clock.advance(15_000)
  expect(seen.blits).toHaveLength(settled)
  expect(seen.writes).toBe(0)
  await ui.unmount()
  const idle = await snap($)
  expect(idle.rows[0]).toBe('Idle')
  expect(idle.text).toContain('Design: Race data should')

  // /clear
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  const cleared = await snap($)
  expect(cleared.rows[0]).toBe('Idle')
  expect(cleared.text).toContain('Nothing yet')
  expect(cleared.text).toContain('Context ?')
  expect(cleared.text).not.toContain('Race data')
  expect(cleared.text).not.toContain('Finished in')
  expect(cleared.text).not.toContain('last turn')
})

test('scenario 6b: a failed turn flashes as an alarm, in red', { timeoutMs: 60_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  const seen = record(on)
  await boot($)
  const ui = await $.ui.mount(pane(40))
  const columns = Number((await ui.find({ type: 'Raster' }))?.props?.columns)
  await $.turn.start({ text: 'do the thing', turnId: 't1' })
  await clock.advance(5_000)
  await $.turn.complete(done('t1', { reason: 'error' }))
  seen.blits.length = 0
  await clock.advance(300)

  const cells = seen.blits[0]?.cells ?? ''
  expect(fromRaster(cells, columns)[0]).toBe('Stopped by an error')
  const [r, g, b] = rgb(colorAt(cells, columns, 0, 0)?.fg ?? 0)
  expect(r).toBeGreaterThan(g)
  expect(r).toBeGreaterThan(b)
  await ui.unmount()
})

// ---------------------------------------------------------------------------
// 7. layout invariants
// ---------------------------------------------------------------------------

const LONG_TASK = 'investigate the really long running flaky integration test suite'

for (const columns of [24, 40, 80]) {
  test(`scenario 7: ${columns} columns hold a busy pane without overflow and the size stays put`, { timeoutMs: 120_000 }, async ($, on) => {
    const clock = mock.clock(on, { now: 1_000_000 })
    const probe = engine(
      on,
      [
        agent({ id: 'a1', type: 'general-purpose', description: LONG_TASK, status: 'running' }),
        agent({ id: 'a2', type: 'superpowers:code-reviewer', description: 'review it', status: 'running' }),
        agent({ id: 'a3', type: 'Explore', description: 'map the auth flow', status: 'completed' }),
      ],
      {
        [LONG_TASK]: { id: 'a1', model: 'claude-opus-5-5' },
        'review it': { id: 'a2', model: 'claude-sonnet-4-5-20250929' },
        'map the auth flow': { id: 'a3', model: 'us.anthropic.claude-opus-4-1-v1:0' },
      },
    )
    const seen = record(on)
    await boot($)
    await $.turn.start({ text: 'a very long request that goes on and on about many different things to do', turnId: 't1' })
    await $.tool.call(plan('completed', 'in_progress', 'pending', 'pending'))
    await $.agent.spawn(spawn(LONG_TASK, 'general-purpose'))
    await $.agent.spawn(spawn('review it', 'superpowers:code-reviewer'))
    await $.agent.spawn(spawn('map the auth flow', 'Explore'))
    await $.tool.call({
      tool: 'Grep',
      pattern: 'a_really_long_search_pattern_that_will_not_fit_anywhere',
      agentId: 'a1',
    } as never)
    for (const name of [
      'alpha-one-with-a-long-name.ts',
      'beta-two-with-a-long-name.ts',
      'gamma-three-with-a-long-name.ts',
      'delta-four-with-a-long-name.ts',
    ]) {
      await $.tool.call({ tool: 'Edit', file_path: `C:/work/${name}`, old_string: 'a', new_string: 'b' } as never)
    }
    probe.toolResult = { isError: true, text: 'Exit code 2', result: 'Error: Exit code 2' }
    await $.tool.call({
      tool: 'Bash',
      command: 'python -m pytest tests/some/very/long/path/that/goes/on/and/on/forever/test_it.py',
    } as never)
    await $.turn.complete(done('t1', { agentId: 'a3', answer: 'word '.repeat(80) + 'and a final long sentence here.' }))

    await clock.advance(65_000)

    const first = await snap($, columns)
    expect(first.columns).toBe(columns)
    expect(first.height).toBeGreaterThan(14)
    expect(first.height).toBeLessThanOrEqual(60)
    expect(first.rows.length).toBe(first.height)
    expect(first.text).toContain('KEY FINDINGS')
    expect(first.text).toContain('HELPERS  2 of 3 working'.slice(0, columns))
    for (const word of RAW_WORDS) {
      expect(first.text).not.toContain(word)
    }
    // every cell is one printable width-1 character on black
    expect(first.rows.join('')).not.toMatch(NOT_ONE_CELL)
    for (const c of rasterColors(first.cells)) {
      expect(c.bg).toBe(0)
    }

    // each finding takes at most two lines: an icon line plus one continuation
    let run = 0
    let longest = 0
    for (const l of after(first.rows, 'KEY FINDINGS')) {
      if (ICONS.some(icon => l.startsWith(`${icon} `))) {
        run = 1
      } else if (run > 0 && l.startsWith('  ') && l.trim() !== '') {
        run += 1
      } else {
        run = 0
      }
      longest = Math.max(longest, run)
    }
    expect(longest).toBeLessThanOrEqual(2)

    // each helper is job, model, status, in that order
    const jobs = first.rows.map((l, i) => ({ l, i })).filter(r => SPINNER_ROW.test(r.l) || /^[✓✗○] \S/.test(r.l))
    expect(jobs.length).toBeGreaterThanOrEqual(3)
    for (const job of jobs.slice(0, 3)) {
      expect(first.rows[job.i + 1]).toMatch(/^ {2}(Opus|Sonnet) \d\.\d/)
      expect(first.rows[job.i + 2]).toMatch(/^ {2}(working|done|waiting|starting|failed|stopped)/)
    }

    // minutes of animation, the clock lines growing: the Raster size never changes
    seen.blits.length = 0
    for (const ms of [55_000, 3_000]) {
      await clock.advance(ms)
      const later = await snap($, columns)
      expect(later.columns).toBe(first.columns)
      expect(later.height).toBe(first.height)
      expect(later.rows.join('')).not.toMatch(NOT_ONE_CELL)
    }
    expect(seen.blits.length).toBeGreaterThan(750)
    for (const b of seen.blits) {
      expect(b.columns).toBe(first.columns)
      expect(b.rows).toBe(first.height)
    }
  })
}

test('scenario 7: a pane narrower than the minimum is drawn at 24 columns', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await boot($)

  const s = await snap($, 10)

  expect(s.columns).toBe(24)
  expect(s.rows[0]).toBe('Idle')
  expect(s.rows.join('')).not.toMatch(NOT_ONE_CELL)
})

test('scenario 7: hostile text (emoji, CJK, newlines, tabs) never breaks a cell or a row', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(
    on,
    [agent({ id: 'a1', type: 'Explore', description: 'map 🔥 the 日本語 flow\nsecond\tline', status: 'running' })],
    { 'map 🔥 the 日本語 flow\nsecond\tline': { id: 'a1', model: 'claude-haiku-5-5' } },
  )
  await boot($)
  await $.turn.start({ text: 'fix the 🔥 bug in 日本語\nand the second line\t!', turnId: 't1' })
  await $.agent.spawn(spawn('map 🔥 the 日本語 flow\nsecond\tline', 'Explore'))
  await $.tool.call({ tool: 'Grep', pattern: '日本語\n😀', agentId: 'a1' } as never)
  await $.tool.call({ tool: 'Edit', file_path: 'C:/work/😀日本語.ts', old_string: 'a', new_string: 'b' } as never)
  await $.tool.call({ tool: 'Edit', file_path: 'C:/work/e\u0301\u200bx.ts', old_string: 'a', new_string: 'b' } as never)
  probe.toolResult = { isError: true, text: 'Exit code 1', result: 'Error: Exit code 1' }
  await $.tool.call({ tool: 'Bash', command: 'echo "héllo 😀 日本\nrm -rf /"\t&& exit 1' } as never)
  probe.toolResult = { result: {} }
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'Fix 🔥 日本語\nbug', status: 'in_progress', activeForm: 'Fixing 🔥 日本語\nbug' },
      { content: 'Then \ud83d lone', status: 'pending', activeForm: 'Then \ud83d lone' },
    ] as never,
  })
  await clock.advance(5_000)
  probe.agents = [agent({ id: 'a1', type: 'Explore', description: 'map the flow', status: 'completed' })]
  await $.turn.complete(
    done('t1', { agentId: 'a1', answer: '日本語の答え 😀 first sentence.\nSecond line\twith a tab. A third sentence.' }),
  )

  for (const columns of [24, 40, 80]) {
    const s = await snap($, columns)

    expect(s.columns).toBe(columns)
    expect(s.rows.join('')).not.toMatch(NOT_ONE_CELL)
    expect(s.height).toBeLessThanOrEqual(60)
    expect(s.rows.length).toBe(s.height)
    // the replacement keeps the pane readable: the plain parts of the text survive
    expect(s.rows[0]).toMatch(/^Fixing/)
    expect(s.text).toContain('HELPERS')
    expect(s.text).toContain('KEY FINDINGS')
    // newlines and tabs made no extra rows: the helper is still job, model, status
    const job = s.rows.findIndex(l => /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Explorer/.test(l))
    expect(job).toBeGreaterThan(0)
    expect(s.rows[job + 1]).toBe('  Haiku 5.5')
    expect(s.rows[job + 2]).toMatch(/^ {2}working/)
    for (const c of rasterColors(s.cells)) {
      expect(c.bg).toBe(0)
    }
  }
})

// ---------------------------------------------------------------------------
// samples: the three requested states at 40 columns
// ---------------------------------------------------------------------------

test('samples: idle, mid task with two helpers, just finished', { timeoutMs: 120_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const probe = engine(on, [], {
    'map the auth flow': { id: 'a1', model: 'claude-haiku-5-5' },
    'review the parser changes': { id: 'a2', model: 'claude-sonnet-5-5' },
  })
  await boot($)

  // idle
  const idle = await snap($)
  expect(idle.rows).toEqual([
    'Idle',
    '────────────────────────────────────────',
    'CONTEXT',
    '█████████░░░░░░░░░░░░░░ Context 37% full',
    '────────────────────────────────────────',
    'HELPERS',
    'No helpers right now',
    '────────────────────────────────────────',
    'KEY FINDINGS',
    'Nothing yet - Claude notes assumptions',
    'and design hints here.',
  ])

  // mid task: a plan, two helpers, findings
  await $.turn.start({ text: 'fix the parser bug in the scraper', turnId: 't1' })
  await $.tool.call(plan('in_progress', 'pending', 'pending', 'pending'))
  await clock.advance(30_000)
  await $.tool.call(plan('completed', 'in_progress', 'pending', 'pending'))
  probe.agents = [
    agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'running' }),
    agent({ id: 'a2', type: 'superpowers:code-reviewer', description: 'review the parser changes', status: 'running' }),
  ]
  await $.agent.spawn(spawn('map the auth flow', 'Explore'))
  await clock.advance(4_000)
  await $.agent.spawn(spawn('review the parser changes', 'superpowers:code-reviewer'))
  await $.tool.call({ tool: 'Grep', pattern: 'login', agentId: 'a1' } as never)
  await $.tool.call({ tool: 'Read', file_path: 'C:/work/src/parser.ts', agentId: 'a2' } as never)
  await $.tool.call({ tool: 'Edit', file_path: 'C:/work/src/parser.ts', old_string: 'a', new_string: 'b' } as never)
  await $.tool.call({ tool: 'Edit', file_path: 'C:/work/src/lexer.ts', old_string: 'a', new_string: 'b' } as never)
  probe.toolResult = { isError: true, text: 'Exit code 1', result: 'Error: Exit code 1' }
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  probe.toolResult = { result: {} }
  await $.tool.call(note('surprise', 'The lexer and the parser each keep their own token list.'))
  await clock.advance(30_000)
  await $.turn.complete(
    done('t1', { agentId: 'a1', answer: 'The auth flow starts in login.ts and ends in session.ts. More follows.' }),
  )

  const mid = await snap($)
  const midText = mid.rows.map(l => l.replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/, '*')).join('\n')
  expect(mid.rows[0]).toBe('Fixing the parser bug')
  expect(mid.rows[1]).toBe('Doing: Running the tests')
  expect(midText).toContain('1/4  25%')
  expect(midText).toMatch(/elapsed 1m04s\n.*left \(estimate\)/)
  expect(midText).toContain('HELPERS  2 working')
  expect(midText).toMatch(/\* Reviewer Review the[^\n]*\n {2}Sonnet 5\.5\n {2}working 30s - Reading parser\.ts/)
  expect(midText).toMatch(/\* Explorer Map the auth[^\n]*\n {2}Haiku 5\.5\n {2}working 34s - Searching code for/)
  expect(midText).toContain('Context 37% full')
  expect(finding(after(mid.rows, 'KEY FINDINGS'), '◆')).toBe(
    'Noticed: The lexer and the parser each keep their own token list.',
  )
  expect(midText).not.toContain('Tests failed')
  expect(midText).not.toContain('Explorer: The auth flow')

  // just finished
  probe.agents = [
    agent({ id: 'a1', type: 'Explore', description: 'map the auth flow', status: 'completed' }),
    agent({ id: 'a2', type: 'superpowers:code-reviewer', description: 'review the parser changes', status: 'completed' }),
  ]
  await clock.advance(2_000)
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  await $.turn.complete(done('t1'))
  const fin = await snap($)
  expect(fin.rows[0]).toBe('Finished')
  expect(fin.text).toContain('HELPERS  2 finished')
  expect(fin.text).toContain('◆ Noticed: The lexer and the parser')
  expect(fin.text).not.toContain('Tests passed')
  expect(fin.text).not.toContain('Finished in 1m06s')
  expect(fin.text).not.toContain('elapsed')
})
