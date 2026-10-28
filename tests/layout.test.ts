import { expect, test } from 'claude-code/testing'

import type { Finding, TodoItem } from '../types'
import type { Seg } from '../hooks/fx'
import { EMPTY_MODEL, layout, layoutWithRefs } from '../hooks/layout'
import type { HelperInfo, Model, Size } from '../hooks/layout'

const T0 = 1_000_000

const todo = (id: string, status: TodoItem['status']): TodoItem => ({
  id,
  content: `step ${id}`,
  activeForm: `Doing step ${id}`,
  status,
})

const finding = (id: string, text: string, kind: Finding['kind'] = 'surprise'): Finding => ({
  id,
  kind,
  text,
  at: T0,
})

const helper = (id: string, patch: Partial<HelperInfo> = {}): HelperInfo => ({
  id,
  type: 'Explore',
  description: 'find the login code',
  status: 'running',
  model: 'claude-haiku-5-5',
  startedAt: T0 - 64_000,
  ...patch,
})

const text = (line: readonly Seg[]): string => line.map(s => s.text).join('')
const texts = (lines: readonly (readonly Seg[])[]): string[] => lines.map(text)

const rich: Model = {
  ...EMPTY_MODEL,
  todos: [todo('1', 'completed'), todo('2', 'in_progress'), todo('3', 'pending'), todo('4', 'pending')],
  planStartedAt: T0 - 120_000,
  todoTimes: [T0 - 60_000],
  isRunning: true,
  turnTitle: 'Fix the login bug in the settings page',
  turnStartedAt: T0 - 90_000,
  mainDetail: 'Reading auth.ts',
  helpers: [
    helper('a'),
    helper('b', { type: 'superpowers:code-reviewer', description: 'review the diff', model: 'claude-opus-5-5', status: 'waiting' }),
    helper('c', { status: 'completed', endedAt: T0 - 16_000, model: 'claude-sonnet-5-5' }),
    helper('d', { status: 'failed', endedAt: T0 - 52_000, model: undefined }),
  ],
  ctxPercent: 42,
  findings: [
    finding('f1', 'Session tokens never expire', 'surprise'),
    finding('f2', 'Login should go through one router guard instead of three page checks', 'design'),
    finding('f3', 'Users stay signed in across tabs', 'assumption'),
  ],
  stats: { reads: 12, searches: 3, edits: 2, commands: 4, failures: 1 },
  flashUntil: T0 + 2000,
  flashKind: 'done',
  turnHistory: [60_000, 90_000, 120_000],
}

const size = (columns: number, rows = 40): Size => ({ columns, rows })

const maxWidth = (lines: readonly (readonly Seg[])[]): number =>
  Math.max(0, ...lines.map(l => text(l).length))

const find = (lines: readonly (readonly Seg[])[], needle: string): number =>
  texts(lines).findIndex(l => l.includes(needle))

test('every line fits the width at 24, 40 and 80 columns', () => {
  for (const columns of [24, 40, 80]) {
    for (const model of [EMPTY_MODEL, rich, { ...rich, isRunning: false }]) {
      const lines = layout(model, 3.7, T0, size(columns))

      expect(lines.length).toBeGreaterThan(5)
      expect(maxWidth(lines)).toBeLessThanOrEqual(columns)
    }
  }
})

test('the line count never depends on anim or the clock', () => {
  const counts = new Set<number>()
  for (const columns of [24, 40, 80]) {
    const base = layout(rich, 0, T0, size(columns)).length
    for (const anim of [0, 0.33, 1.65, 7.1, 123.456, 99999]) {
      for (const now of [T0 - 500_000, T0 - 90_000, T0, T0 + 1500, T0 + 5000, T0 + 7_200_000]) {
        counts.add(layout(rich, anim, now, size(columns)).length - base)
      }
    }
  }

  expect([...counts]).toEqual([0])
})

test('the line count is stable for idle and finished models too', () => {
  const finished: Model = { ...rich, isRunning: false, turnEndedAt: T0, flashKind: null }
  for (const model of [EMPTY_MODEL, finished]) {
    const base = layout(model, 0, T0, size(40)).length
    for (const anim of [0, 2.5, 80]) {
      for (const now of [0, T0, T0 + 1e9]) {
        expect(layout(model, anim, now, size(40)).length).toBe(base)
      }
    }
  }
})

test('a rich model stays a sensible height', () => {
  expect(layout(rich, 0, T0, size(24)).length).toBeLessThanOrEqual(60)
  expect(layout(rich, 0, T0, size(80)).length).toBeLessThanOrEqual(60)
})

test('idle with no turn shows Idle, no time lines and no helpers', () => {
  const lines = texts(layout(EMPTY_MODEL, 0, T0, size(40)))

  expect(lines[0]).toBe('Idle')
  expect(lines.some(l => l.includes('elapsed'))).toBe(false)
  expect(lines.some(l => l.includes('last turn'))).toBe(false)
  expect(lines).toContain('No helpers right now')
  expect(lines.some(l => l.startsWith('Context ?') || l.endsWith('Context ?'))).toBe(true)
  expect(lines.some(l => l.includes('Nothing yet'))).toBe(true)
})

test('idle with a finished turn shows one last-turn line', () => {
  const model: Model = { ...EMPTY_MODEL, turnStartedAt: T0 - 192_000, turnEndedAt: T0 }
  const lines = texts(layout(model, 0, T0 + 99_000, size(40)))

  expect(lines.filter(l => l.startsWith('last turn')).length).toBe(1)
  expect(lines).toContain('last turn 3m12s')
  expect(lines.some(l => l.includes('elapsed'))).toBe(false)
})

test('a running turn shows elapsed and an estimate line, two lines always', () => {
  const lines = texts(layout({ ...rich, flashKind: null }, 0, T0, size(60)))
  const at = lines.findIndex(l => l.startsWith('elapsed'))

  expect(lines[at]).toBe('elapsed 1m30s')
  expect(lines[at + 1]).toMatch(/left|estimat|longer/)
})

test('elapsed grows with the clock', () => {
  const a = texts(layout(rich, 0, T0, size(60)))
  const b = texts(layout(rich, 0, T0 + 34_000, size(60)))

  expect(a).toContain('elapsed 1m30s')
  expect(b).toContain('elapsed 2m04s')
})

test('the estimate follows the plan when something is done', () => {
  const lines = texts(layout({ ...rich, flashKind: null }, 0, T0, size(60)))

  expect(lines).toContain('about 2 min left (estimate)')
})

test('the estimate says estimating while nothing in the plan is done', () => {
  const model: Model = { ...rich, todos: [todo('1', 'in_progress'), todo('2', 'pending')], todoTimes: [] }
  const lines = texts(layout(model, 0, T0, size(60)))

  expect(lines).toContain('estimating time left…')
})

test('without a plan the estimate uses typical turns', () => {
  const noPlan: Model = { ...rich, todos: [], todoTimes: [], planStartedAt: null, turnStartedAt: T0 - 20_000 }
  const lines = texts(layout(noPlan, 0, T0, size(60)))

  expect(lines).toContain('elapsed 20s')
  expect(lines).toContain('about 1 min left (typical turn)')
})

test('without a plan, running past the typical turn says so', () => {
  const noPlan: Model = { ...rich, todos: [], todoTimes: [], turnStartedAt: T0 - 300_000, turnHistory: [60_000, 60_000] }
  const lines = texts(layout(noPlan, 0, T0, size(60)))

  expect(lines).toContain('taking longer than a typical turn (1m00s)')
})

test('without a plan or history the estimate says none yet', () => {
  const model: Model = { ...rich, todos: [], todoTimes: [], planStartedAt: null, turnHistory: [] }
  const lines = texts(layout(model, 0, T0, size(60)))

  expect(lines).toContain('no estimate yet (no task list)')
})

test('long estimate lines are clipped, not wrapped', () => {
  const model: Model = { ...rich, todos: [], todoTimes: [], turnHistory: [] }
  const lines = texts(layout(model, 0, T0, size(24)))
  const at = lines.findIndex(l => l.startsWith('elapsed'))

  expect(lines[at + 1]?.length).toBeLessThanOrEqual(24)
  expect(lines[at + 1]?.endsWith('…')).toBe(true)
})

test('the headline shows the active step while running', () => {
  const lines = texts(layout(rich, 0, T0, size(40)))

  expect(lines[0]).toBe('Doing step 2')
  expect(lines[1]).toBe('Doing: Reading auth.ts')
})

test('the headline falls back to the task title, then to Working', () => {
  const noPlan: Model = { ...rich, todos: [], todoTimes: [], planStartedAt: null }

  expect(text(layout(noPlan, 0, T0, size(60))[0] ?? [])).toBe('Fix the login bug in the settings page')
  expect(text(layout({ ...noPlan, turnTitle: '' }, 0, T0, size(60))[0] ?? [])).toBe('Working…')
})

test('the progress bar shows done, total and percent', () => {
  const lines = texts(layout(rich, 0, T0, size(40)))

  expect(lines.some(l => l.endsWith('1/4  25%'))).toBe(true)
  expect(lines.find(l => l.endsWith('1/4  25%'))?.length).toBe(40)
})

test('the flash replaces the idle headline until it runs out', () => {
  const done: Model = { ...EMPTY_MODEL, flashKind: 'done', flashUntil: T0 + 3000 }
  const fail: Model = { ...EMPTY_MODEL, flashKind: 'fail', flashUntil: T0 + 3000 }
  const allDone: Model = { ...done, todos: [todo('1', 'completed')] }

  expect(text(layout(done, 0, T0, size(40))[0] ?? [])).toBe('Finished')
  expect(text(layout(fail, 0, T0, size(40))[0] ?? [])).toBe('Stopped by an error')
  expect(text(layout(allDone, 0, T0, size(40))[0] ?? [])).toBe('All done')
  expect(text(layout(done, 0, T0 + 3000, size(40))[0] ?? [])).toBe('Idle')
})

test('a finished plan reads All done', () => {
  const model: Model = { ...EMPTY_MODEL, todos: [todo('1', 'completed'), todo('2', 'completed')] }

  expect(text(layout(model, 0, T0, size(40))[0] ?? [])).toBe('All done')
})

test('each helper gets three lines: job, model, status', () => {
  const model: Model = { ...EMPTY_MODEL, helpers: [helper('a')] }
  const lines = texts(layout(model, 0, T0, size(60)))
  const at = lines.findIndex(l => l.includes('Explorer'))

  expect(lines[at]?.slice(2)).toBe('Explorer Find the login code')
  expect(lines[at + 1]).toBe('  Haiku 5.5')
  expect(lines[at + 2]).toBe('  working 1m04s')
})

test('the helper job line has a live spinner mark', () => {
  const model: Model = { ...EMPTY_MODEL, helpers: [helper('a')] }
  const lines = layout(model, 0, T0, size(60))
  const at = find(lines, 'Explorer')
  const first = lines[at]?.[0]

  expect(first?.text).toMatch(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] $/)
  expect(first?.color).toBe('#60a5fa')
  expect(lines[at]?.some(s => s.text === 'Explorer' && s.bold === true)).toBe(true)
})

test('a live helper line 3 adds its last action', () => {
  const model: Model = { ...EMPTY_MODEL, helpers: [helper('a', { lastDetail: 'Reading auth.ts' })] }
  const lines = texts(layout(model, 0, T0, size(60)))

  expect(lines).toContain('  working 1m04s - Reading auth.ts')
})

test('the last action is clipped so the line fits', () => {
  const model: Model = {
    ...EMPTY_MODEL,
    helpers: [helper('a', { lastDetail: 'Running the whole end to end test suite for the app' })],
  }
  for (const columns of [24, 40]) {
    const lines = texts(layout(model, 0, T0, size(columns)))
    const status = lines.find(l => l.startsWith('  working'))

    expect(status?.length).toBeLessThanOrEqual(columns)
    expect(status?.endsWith('…')).toBe(true)
  }
})

test('the last action is dropped when there is no room', () => {
  const model: Model = { ...EMPTY_MODEL, helpers: [helper('a', { lastDetail: 'Reading auth.ts', startedAt: T0 - 3_725_000 })] }
  const lines = texts(layout(model, 0, T0, size(24)))

  expect(lines.some(l => l.startsWith('  working 1h02m'))).toBe(true)
  expect(lines.some(l => l.includes('Reading'))).toBe(false)
})

test('a helper without a model has two lines, with one has three', () => {
  const withModel: Model = { ...EMPTY_MODEL, helpers: [helper('a')] }
  const without: Model = { ...EMPTY_MODEL, helpers: [helper('a', { model: undefined })] }
  const inherit: Model = { ...EMPTY_MODEL, helpers: [helper('a', { model: 'inherit' })] }
  const a = layout(withModel, 0, T0, size(40)).length
  const b = layout(without, 0, T0, size(40)).length
  const c = layout(inherit, 0, T0, size(40)).length

  expect(a - b).toBe(1)
  expect(c).toBe(b)
  expect(texts(layout(without, 0, T0, size(40))).some(l => l.includes('Haiku'))).toBe(false)
})

test('model names are readable in the second line', () => {
  const model: Model = {
    ...EMPTY_MODEL,
    helpers: [
      helper('a', { model: 'claude-opus-5-5' }),
      helper('b', { model: 'claude-sonnet-4-5-20250929' }),
      helper('c', { model: 'haiku' }),
    ],
  }
  const lines = texts(layout(model, 0, T0, size(40)))

  expect(lines).toContain('  Opus 5.5')
  expect(lines).toContain('  Sonnet 4.5')
  expect(lines).toContain('  Haiku')
})

test('ended helpers show a check or cross and how long they took', () => {
  const model: Model = {
    ...EMPTY_MODEL,
    helpers: [
      helper('ok', { type: 'Plan', status: 'completed', endedAt: T0 - 16_000 }),
      helper('bad', { type: 'general-purpose', status: 'failed', startedAt: T0 - 20_000, endedAt: T0 - 8000 }),
      helper('stop', { type: 'Explore', status: 'killed', startedAt: T0 - 5000, endedAt: T0 - 2000 }),
    ],
  }
  const lines = layout(model, 0, T0, size(60))
  const plain = texts(lines)

  expect(plain).toContain('  done in 48s')
  expect(plain).toContain('  failed after 12s')
  expect(plain).toContain('  stopped after 3s')
  expect(plain.find(l => l.includes('Planner'))?.startsWith('✓ ')).toBe(true)
  expect(plain.find(l => l.includes('Helper'))?.startsWith('✗ ')).toBe(true)
  expect(plain.find(l => l.includes('Explorer'))?.startsWith('✗ ')).toBe(true)
  expect(lines[find(lines, 'Planner') + 2]?.[0]?.color).toBe('#4ade80')
  expect(lines[find(lines, 'Helper') + 2]?.[0]?.color).toBe('#f87171')
})

test('ended helper timing stays put as the clock moves', () => {
  const model: Model = { ...EMPTY_MODEL, helpers: [helper('ok', { status: 'completed', endedAt: T0 - 16_000 })] }

  expect(texts(layout(model, 0, T0, size(60)))).toContain('  done in 48s')
  expect(texts(layout(model, 0, T0 + 600_000, size(60)))).toContain('  done in 48s')
})

test('pending and waiting helpers read starting and waiting', () => {
  const model: Model = {
    ...EMPTY_MODEL,
    helpers: [
      helper('p', { type: 'Plan', status: 'pending', startedAt: T0 }),
      helper('w', { type: 'Explore', status: 'waiting', startedAt: T0 - 12_000 }),
    ],
  }
  const lines = texts(layout(model, 0, T0, size(60)))

  expect(lines).toContain('  starting')
  expect(lines).toContain('  waiting 12s')
})

test('a helper with an unknown status gets a hollow circle', () => {
  const model: Model = { ...EMPTY_MODEL, helpers: [helper('x', { status: 'mystery' })] }
  const lines = texts(layout(model, 0, T0, size(60)))

  expect(lines.some(l => l.startsWith('○ '))).toBe(true)
  expect(lines).toContain('  idle')
})

test('elapsed is never negative', () => {
  const model: Model = { ...EMPTY_MODEL, helpers: [helper('a', { startedAt: T0 + 50_000 })] }
  const lines = texts(layout(model, 0, T0, size(60)))

  expect(lines).toContain('  working 0s')
  expect(lines.some(l => /-d/.test(l))).toBe(false)
})

test('helper timing without timestamps still renders', () => {
  const model: Model = {
    ...EMPTY_MODEL,
    helpers: [
      helper('a', { startedAt: undefined }),
      helper('b', { status: 'completed', startedAt: undefined, endedAt: undefined }),
    ],
  }
  const lines = texts(layout(model, 0, T0, size(60)))

  expect(lines).toContain('  working')
  expect(lines).toContain('  done')
})

test('the helper count heading reflects live and total', () => {
  const live = texts(layout({ ...EMPTY_MODEL, helpers: [helper('a'), helper('b')] }, 0, T0, size(60)))
  const mixed = texts(layout({ ...EMPTY_MODEL, helpers: [helper('a'), helper('b', { status: 'completed', endedAt: T0 })] }, 0, T0, size(60)))
  const none = texts(layout({ ...EMPTY_MODEL, helpers: [helper('b', { status: 'completed', endedAt: T0 })] }, 0, T0, size(60)))

  expect(live).toContain('HELPERS  2 working')
  expect(mixed).toContain('HELPERS  1 of 2 working')
  expect(none).toContain('HELPERS  1 finished')

  const idle = texts(layout({ ...EMPTY_MODEL, helpers: [helper('c', { status: 'idle' })] }, 0, T0, size(60)))
  const both = texts(
    layout({ ...EMPTY_MODEL, helpers: [helper('c', { status: 'idle' }), helper('d', { status: 'completed', endedAt: T0 })] }, 0, T0, size(60)),
  )

  expect(idle).toContain('HELPERS  1 idle')
  expect(both).toContain('HELPERS  1 finished, 1 idle')
})

test('helpers are capped at six with a plus-more line', () => {
  const many: HelperInfo[] = Array.from({ length: 9 }, (_, i) =>
    helper(`h${i}`, { description: `job number ${i}`, startedAt: T0 - 10_000 + i * 100 }),
  )
  const lines = texts(layout({ ...EMPTY_MODEL, helpers: many }, 0, T0, size(60)))

  expect(lines.filter(l => l.includes('Job number')).length).toBe(6)
  expect(lines).toContain('+3 more')
  expect(lines.some(l => l.includes('Job number 8'))).toBe(true)
  expect(lines.some(l => l.includes('Job number 0'))).toBe(false)

  const exact = texts(layout({ ...EMPTY_MODEL, helpers: many.slice(0, 6) }, 0, T0, size(60)))

  expect(exact.some(l => l.includes('more'))).toBe(false)
})

test('live helpers come first, newest first', () => {
  const model: Model = {
    ...EMPTY_MODEL,
    helpers: [
      helper('old-done', { description: 'old done', status: 'completed', endedAt: T0, startedAt: T0 - 1000 }),
      helper('old-live', { description: 'old live', startedAt: T0 - 50_000 }),
      helper('new-live', { description: 'new live', startedAt: T0 - 5000 }),
    ],
  }
  const lines = texts(layout(model, 0, T0, size(60)))
  const order = ['New live', 'Old live', 'Old done'].map(s => lines.findIndex(l => l.includes(s)))

  expect(order.every(i => i >= 0)).toBe(true)
  expect(order[0]).toBeLessThan(order[1] ?? 0)
  expect(order[1]).toBeLessThan(order[2] ?? 0)
})

test('the role name is friendly and the job is tidied', () => {
  const model: Model = {
    ...EMPTY_MODEL,
    helpers: [helper('a', { type: 'superpowers:code-reviewer', description: '"review the diff."' })],
  }
  const lines = texts(layout(model, 0, T0, size(60)))

  expect(lines.some(l => l.endsWith('Reviewer Review the diff'))).toBe(true)
})

test('the context bar colours follow how full it is', () => {
  const colorOf = (ctx: number | null): string | undefined => {
    const lines = layout({ ...EMPTY_MODEL, ctxPercent: ctx }, 0, T0, size(40))

    return lines[find(lines, 'Context ')]?.[0]?.color
  }

  expect(colorOf(20)).toBe('#4ade80')
  expect(colorOf(70)).toBe('#fbbf24')
  expect(colorOf(90)).toBe('#f87171')
  expect(colorOf(null)).toBe('#4b5058')
})

test('the context line is a full-width bar with a label', () => {
  const lines = texts(layout({ ...EMPTY_MODEL, ctxPercent: 42.4 }, 0, T0, size(40)))
  const line = lines.find(l => l.endsWith(' Context 42% full'))

  expect(line?.length).toBe(40)
  expect(texts(layout(EMPTY_MODEL, 0, T0, size(40)))).toContain('░'.repeat(30) + ' Context ?')
})

test('key findings list newest first with an icon and a kind label', () => {
  const lines = texts(layout(rich, 0, T0, size(60)))
  const at = lines.indexOf('KEY FINDINGS')
  const after = lines.slice(at + 1)

  expect(at).toBeGreaterThan(0)
  expect(after[0]).toBe('1 ? Assumed: Users stay signed in across tabs')
  expect(after[1]).toBe('2 ◇ Design: Login should go through one router guard instead')
  expect(after[2]).toBe('    of three page checks')
  expect(after[3]).toBe('3 ◆ Noticed: Session tokens never expire')
})

test('every kind has its own icon and label', () => {
  const kinds: [Finding['kind'], string][] = [
    ['assumption', '? Assumed: '],
    ['design', '◇ Design: '],
    ['surprise', '◆ Noticed: '],
    ['risk', '! Risk: '],
    ['idea', '+ Idea: '],
  ]
  for (const [kind, head] of kinds) {
    const lines = texts(layout({ ...EMPTY_MODEL, findings: [finding('x', 'Some thing', kind)] }, 0, T0, size(60)))
    expect(lines).toContain(`1 ${head}Some thing`)
  }
})

test('each kind label has its own colour, distinct from the text', () => {
  const kinds: Finding['kind'][] = ['assumption', 'design', 'surprise', 'risk', 'idea']
  const colours = kinds.map(kind => {
    const lines = layout({ ...EMPTY_MODEL, findings: [finding('x', 'Some thing', kind)] }, 0, T0, size(60))
    const row = lines[find(lines, 'Some thing')] ?? []

    expect(row[1]?.color).toBe(row[2]?.color)
    return row[2]?.color
  })

  expect(new Set(colours).size).toBe(5)
  expect(colours).not.toContain('#e6e6e6')
})

test('findings left over from the old mechanical kinds are not shown', () => {
  const stale = { id: 'old', kind: 'check', text: 'Tests passed', at: T0 } as unknown as Finding
  const lines = texts(layout({ ...EMPTY_MODEL, findings: [stale] }, 0, T0, size(60)))

  expect(lines.some(l => l.includes('Tests passed'))).toBe(false)
  expect(lines.some(l => l.startsWith('Nothing yet'))).toBe(true)
})

test('findings wrap to two lines and indent the continuation', () => {
  const lines = texts(layout(rich, 0, T0, size(30)))
  const at = lines.findIndex(l => /^\d ◇ /.test(l))

  expect(lines[at + 1]?.startsWith('  ')).toBe(true)
  expect(lines[at + 1]?.trim()).not.toBe('')
  expect(maxWidth(layout(rich, 0, T0, size(30)))).toBeLessThanOrEqual(30)
})

test('the newest finding is bold and carries its kind colour', () => {
  const lines = layout(rich, 0, T0, size(60))
  const at = find(lines, 'Users stay signed in')

  expect(lines[at]?.[1]?.color).toBe('#fbbf24')
  expect(lines[at]?.[2]).toEqual({ text: 'Assumed: ', color: '#fbbf24', bold: true })
  expect(lines[at]?.[3]?.bold).toBe(true)
  expect(lines[at + 1]?.[1]?.color).toBe('#60a5fa')
  expect(lines[at + 1]?.[3]?.bold).toBe(false)
})

test('findings are limited to eight and trimmed by the room left', () => {
  const lots = Array.from({ length: 20 }, (_, i) => finding(`f${i}`, `Finding number ${i}`))
  const model: Model = { ...EMPTY_MODEL, findings: lots }
  const roomy = texts(layout(model, 0, T0, size(60, 100)))
  const tight = texts(layout(model, 0, T0, size(60, 1)))

  expect(roomy.filter(l => l.includes('Finding number')).length).toBe(8)
  expect(roomy.some(l => l.includes('Finding number 19'))).toBe(true)
  expect(roomy.some(l => l.includes('Finding number 11'))).toBe(false)
  expect(tight.filter(l => l.includes('Finding number')).length).toBe(3)
})

test('the stats line closes the findings and leaves out errors', () => {
  const lines = texts(layout(rich, 0, T0, size(80)))

  expect(lines[lines.length - 1]).toBe('Read 12 files, searched 3 times, made 2 edits, ran 4 commands')
  expect(texts(layout(EMPTY_MODEL, 0, T0, size(80))).some(l => l.startsWith('Read '))).toBe(false)
})

test('headings shimmer while active and sit still when idle', () => {
  const idle = layout(EMPTY_MODEL, 2, T0, size(40))
  const busy = layout(rich, 2, T0, size(40))
  const idleHead = idle[find(idle, 'HELPERS')] ?? []
  const busyHead = busy[find(busy, 'HELPERS')] ?? []

  expect(idleHead[0]?.color).toBe('#8a8f98')
  expect(idleHead[0]?.bold).toBe(true)
  expect(busyHead.length).toBeGreaterThan(1)
  expect(busyHead.filter(s => s.bold === true).length).toBeGreaterThan(1)
  expect(new Set(busyHead.map(s => s.color)).size).toBeGreaterThan(2)
})

test('the KEY FINDINGS heading never shimmers, running or idle, at any frame', () => {
  for (const model of [rich, EMPTY_MODEL]) {
    const seen = new Set<string>()
    for (const frame of [0, 1.3, 4.7, 9.9, 123.4]) {
      const lines = layout(model, frame, T0, size(40))
      const head = lines[find(lines, 'KEY FINDINGS')] ?? []
      expect(head.length).toBe(1)
      expect(head[0]?.bold).toBe(true)
      seen.add(JSON.stringify(head))
    }
    expect(seen.size).toBe(1)
  }
})

test('animation changes colours but not text for an idle model', () => {
  const a = layout(EMPTY_MODEL, 0, T0, size(40))
  const b = layout(EMPTY_MODEL, 9.3, T0, size(40))

  expect(texts(a)).toEqual(texts(b))
})

test('animation moves the colours while running', () => {
  const a = JSON.stringify(layout(rich, 0, T0, size(40)))
  const b = JSON.stringify(layout(rich, 1.5, T0, size(40)))

  expect(a).not.toBe(b)
})

test('the same inputs always give the same lines', () => {
  expect(JSON.stringify(layout(rich, 4.2, T0, size(40)))).toBe(JSON.stringify(layout(rich, 4.2, T0, size(40))))
})

test('only theme-free hex colours are used', () => {
  for (const line of layout(rich, 3.3, T0, size(40))) {
    for (const seg of line) {
      expect(seg.color === undefined || /^#[0-9a-f]{6}$/.test(seg.color)).toBe(true)
    }
  }
})

test('hostile strings never break the widths', () => {
  const nasty = '😀😀 日本語のテキスト́‍\ttab\nnewline \u0000 ' + 'x'.repeat(200)
  const model: Model = {
    ...rich,
    turnTitle: nasty,
    todos: [],
    todoTimes: [],
    mainDetail: nasty,
    helpers: [
      helper('a', { type: nasty, description: nasty, model: nasty, lastDetail: nasty }),
      helper('b', { type: '', description: '', model: '[1m]', status: 'completed', endedAt: T0 }),
    ],
    findings: [finding('f', nasty, 'design'), finding('g', nasty, 'assumption')],
  }
  for (const columns of [24, 40, 80]) {
    const lines = layout(model, 1.1, T0, size(columns))

    expect(maxWidth(lines)).toBeLessThanOrEqual(columns)
    expect(lines.some(l => /[\n\t]/.test(text(l)))).toBe(false)
  }
})

test('a lone surrogate is never left at the cut', () => {
  const model: Model = { ...EMPTY_MODEL, findings: [finding('f', '😀'.repeat(60))] }
  const lines = texts(layout(model, 0, T0, size(25)))

  for (const l of lines) {
    expect(l.length).toBeLessThanOrEqual(25)
    expect(/[\ud800-\udbff]$/.test(l)).toBe(false)
  }
})

test('a tiny or odd size still lays out', () => {
  const tiny = layout(rich, 0, T0, { columns: 1, rows: 1 })
  const odd = layout(rich, Number.NaN, Number.NaN, { columns: 30.7, rows: Number.NaN })

  expect(maxWidth(tiny)).toBeLessThanOrEqual(1)
  expect(maxWidth(odd)).toBeLessThanOrEqual(30)
  expect(odd.length).toBeGreaterThan(5)
})

test('the empty model is the neutral starting point', () => {
  expect(EMPTY_MODEL.isRunning).toBe(false)
  expect(EMPTY_MODEL.helpers).toEqual([])
  expect(EMPTY_MODEL.ctxPercent).toBeNull()
  expect(EMPTY_MODEL.flashKind).toBeNull()
  expect(EMPTY_MODEL.turnHistory).toEqual([])
})

test('findings are numbered newest first, and layoutWithRefs lists them in that order', () => {
  const findings = [
    { id: 'a', kind: 'risk' as const, text: 'No backup of saved races', at: 1 },
    { id: 'b', kind: 'idea' as const, text: 'Cache the route lookups', at: 2 },
  ]
  const { lines, refs } = layoutWithRefs({ ...EMPTY_MODEL, findings }, 0, 0, { columns: 40, rows: 40 })
  const text = lines.map(l => l.map(s => s.text).join(''))
  expect(refs.map(f => f.id)).toEqual(['b', 'a'])
  expect(text.some(l => l.startsWith('1 + Idea: Cache the route lookups'))).toBe(true)
  expect(text.some(l => l.startsWith('2 ! Risk: No backup of saved races'))).toBe(true)
})

test('the context warning appears from 80% and gets stronger from 90%', () => {
  const at = (p: number): string =>
    layout({ ...EMPTY_MODEL, ctxPercent: p }, 0, 0, { columns: 40, rows: 40 })
      .map(l => l.map(s => s.text).join(''))
      .join('\n')
  expect(at(79)).not.toContain('compact')
  expect(at(80)).toContain('compact soon')
  expect(at(92)).toContain('Compact now')
})
