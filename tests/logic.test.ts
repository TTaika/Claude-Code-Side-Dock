import { expect, test } from 'claude-code/testing'

import type { TodoItem } from '../types'
import {
  applyTodos,
  bar,
  clip,
  describeCall,
  etaWords,
  estimateRemainingMs,
  etaLine,
  fmtDuration,
  fmtEta,
  pruneAgents,
  spread,
  typicalTurnMs,
  wrapText,
} from '../hooks/logic'

const item = (id: string, status: TodoItem['status']): TodoItem => ({
  id,
  content: `task ${id}`,
  activeForm: `doing ${id}`,
  status,
})

const empty = { todos: [], planStartedAt: null, todoTimes: [] }

test('a first plan starts the clock and stamps nothing', () => {
  const plan = applyTodos(empty, [item('0', 'in_progress'), item('1', 'pending')], 1000)

  expect(plan.planStartedAt).toBe(1000)
  expect(plan.todoTimes).toEqual([])
})

test('each newly completed item stamps one time', () => {
  const first = applyTodos(empty, [item('0', 'in_progress'), item('1', 'pending')], 1000)
  const second = applyTodos(first, [item('0', 'completed'), item('1', 'in_progress')], 5000)

  expect(second.planStartedAt).toBe(1000)
  expect(second.todoTimes).toEqual([5000])
})

test('a finished plan followed by a new list restarts the clock', () => {
  const done = applyTodos(empty, [item('0', 'completed')], 1000)
  const fresh = applyTodos(done, [item('a', 'in_progress'), item('b', 'pending')], 9000)

  expect(fresh.planStartedAt).toBe(9000)
  expect(fresh.todoTimes).toEqual([])
})

test('a list that loses completed items drops their stamps', () => {
  const start = applyTodos(empty, [item('0', 'in_progress'), item('1', 'pending'), item('2', 'pending')], 0)
  const two = applyTodos(
    applyTodos(start, [item('0', 'completed'), item('1', 'in_progress'), item('2', 'pending')], 1000),
    [item('0', 'completed'), item('1', 'completed'), item('2', 'in_progress')],
    2000,
  )
  const back = applyTodos(two, [item('0', 'completed'), item('1', 'in_progress'), item('2', 'pending')], 2500)

  expect(two.todoTimes).toEqual([1000, 2000])
  expect(back.todoTimes).toEqual([1000])
})

test('no ETA until one item is done, or when nothing is left', () => {
  expect(estimateRemainingMs({ planStartedAt: 0, todoTimes: [], total: 4, now: 2000 })).toBeNull()
  expect(estimateRemainingMs({ planStartedAt: null, todoTimes: [1, 2], total: 4, now: 3 })).toBeNull()
  expect(estimateRemainingMs({ planStartedAt: 0, todoTimes: [1000, 2000], total: 2, now: 3000 })).toBeNull()
})

test('ETA is the average gap times the items left, less time already spent', () => {
  const steady = estimateRemainingMs({ planStartedAt: 0, todoTimes: [1000, 2000, 3000], total: 5, now: 3000 })
  const spent = estimateRemainingMs({ planStartedAt: 0, todoTimes: [1000, 2000, 3000], total: 5, now: 3400 })

  expect(steady).toBe(2000)
  expect(spent).toBe(1600)
})

test('ETA weights the newest gaps most', () => {
  const slowing = estimateRemainingMs({ planStartedAt: 0, todoTimes: [1000, 2000, 5000], total: 4, now: 5000 })
  const steady = estimateRemainingMs({ planStartedAt: 0, todoTimes: [1000, 2000, 3000], total: 4, now: 3000 })

  expect(slowing).toBeGreaterThan(steady ?? 0)
})

test('durations and ETAs read naturally', () => {
  expect(fmtDuration(0)).toBe('0s')
  expect(fmtDuration(59_400)).toBe('59s')
  expect(fmtDuration(372_000)).toBe('6m12s')
  expect(fmtDuration(3_900_000)).toBe('1h05m')
  expect(fmtEta(30_000)).toBe('<1m')
  expect(fmtEta(420_000)).toBe('~7m')
  expect(fmtEta(4_500_000)).toBe('~1h15m')
})

test('the bar fills in proportion and never overflows', () => {
  expect(bar(0.5, 10)).toEqual({ filled: '█████', empty: '░░░░░' })
  expect(bar(2, 4).empty).toBe('')
  expect(bar(-1, 4).filled).toBe('')
})

test('text is clipped and spread to the width', () => {
  expect(clip('a   b\nc', 20)).toBe('a b c')
  expect(clip('abcdefghij', 5)).toBe('abcd…')
  expect(spread('Explore map auth', 'running 1m04s', 30)).toHaveLength(30)
  expect(spread('x', '', 10)).toBe('x')
})

test('a call is described by its most telling argument', () => {
  expect(describeCall('Bash', { command: 'npm test' })).toBe('Bash npm test')
  expect(describeCall('Edit', { file_path: 'C:\\a\\b\\main.ts' })).toBe('Edit main.ts')
  expect(describeCall('Grep', { pattern: 'session' })).toBe('Grep session')
  expect(describeCall('Mystery', {})).toBe('Mystery')
})

test('the agent record is capped by dropping the longest-ended first', () => {
  const many = Object.fromEntries(
    Array.from({ length: 55 }, (_, i) => [`a${i}`, { endedAt: i < 10 ? i + 1 : undefined }]),
  )
  const kept = pruneAgents(many)

  expect(Object.keys(kept)).toHaveLength(50)
  expect(kept.a0).toBeUndefined()
  expect(kept.a4).toBeUndefined()
  expect(kept.a5).toBeDefined()
})

test('etaWords speaks in minutes and hours', () => {
  expect(etaWords(20_000)).toBe('under a minute')
  expect(etaWords(7 * 60_000)).toBe('about 7 min')
  expect(etaWords(60 * 60_000)).toBe('about 1 h')
  expect(etaWords(65 * 60_000)).toBe('about 1 h 05 min')
})

test('wrapText wraps at words, chops long words and ends with an ellipsis when cut', () => {
  expect(wrapText('one two three', 7, 3)).toEqual(['one two', 'three'])
  expect(wrapText('abcdefghij', 4, 5)).toEqual(['abcd', 'efgh', 'ij'])
  expect(wrapText('alpha beta gamma delta', 10, 2)).toEqual(['alpha beta', 'gamma del…'])
  expect(wrapText('   ', 10, 2)).toEqual([])
  expect(wrapText('x', 0, 0)).toEqual(['x'])
})

test('one finished item is enough for an ETA, from the gap since the plan began', () => {
  const steady = estimateRemainingMs({ planStartedAt: 0, todoTimes: [10_000], total: 4, now: 10_000 })
  const spent = estimateRemainingMs({ planStartedAt: 0, todoTimes: [10_000], total: 4, now: 14_000 })

  expect(steady).toBe(30_000)
  expect(spent).toBe(26_000)
})

test('typicalTurnMs is the median of the last five usable turns', () => {
  expect(typicalTurnMs([])).toBeNull()
  expect(typicalTurnMs([60_000])).toBeNull()
  expect(typicalTurnMs([60_000, 1000])).toBeNull()
  expect(typicalTurnMs([60_000, 120_000])).toBe(90_000)
  expect(typicalTurnMs([10_000, 30_000, 20_000])).toBe(20_000)
  expect(typicalTurnMs([500, 10_000, 1500, 30_000, 20_000])).toBe(20_000)
  expect(typicalTurnMs([999_000, 10_000, 20_000, 30_000, 40_000, 50_000])).toBe(30_000)
  expect(typicalTurnMs([Number.NaN, 4000, 6000])).toBe(5000)
})

const base = {
  isRunning: true,
  todosTotal: 0,
  todosDone: 0,
  planStartedAt: null,
  todoTimes: [] as number[],
  turnStartedAt: 0 as number | null,
  turnHistory: [] as number[],
  now: 0,
}

test('etaLine is empty when no turn runs', () => {
  expect(etaLine({ ...base, isRunning: false, turnHistory: [60_000, 60_000] })).toBe('')
  expect(etaLine({ ...base, isRunning: false, todosTotal: 3, todosDone: 1, planStartedAt: 0, todoTimes: [1000] })).toBe('')
})

test('etaLine from a plan with progress uses the plan estimate', () => {
  const line = etaLine({
    ...base,
    todosTotal: 8,
    todosDone: 1,
    planStartedAt: 0,
    todoTimes: [60_000],
    now: 60_000,
  })

  expect(line).toBe('about 7 min left (estimate)')
})

test('etaLine says so while a plan has nothing done yet', () => {
  expect(etaLine({ ...base, todosTotal: 3, planStartedAt: 0, now: 5000 })).toBe('estimating time left…')
  expect(etaLine({ ...base, todosTotal: 3, todosDone: 1, planStartedAt: null, todoTimes: [], now: 5000 })).toBe(
    'estimating time left…',
  )
})

test('etaLine without a plan uses the typical turn', () => {
  const history = [50_000, 70_000, 60_000]

  expect(etaLine({ ...base, turnHistory: history, now: 20_000 })).toBe('about 40s left (typical turn)')
  expect(etaLine({ ...base, turnHistory: history, now: 57_000 })).toBe('a few seconds left (typical turn)')
  expect(etaLine({ ...base, turnHistory: [180_000, 180_000], now: 0 })).toBe('about 3 min left (typical turn)')
  expect(etaLine({ ...base, turnHistory: history, now: 60_000 })).toBe('taking longer than a typical turn (1m00s)')
  expect(etaLine({ ...base, turnHistory: [90_000, 90_000], now: 200_000 })).toBe(
    'taking longer than a typical turn (1m30s)',
  )
})

test('etaLine without a plan or history has no estimate', () => {
  expect(etaLine({ ...base, now: 1000 })).toBe('no estimate yet (no task list)')
  expect(etaLine({ ...base, turnHistory: [60_000], now: 1000 })).toBe('no estimate yet (no task list)')
})

test('etaLine treats a fully done plan like no plan', () => {
  const line = etaLine({
    ...base,
    todosTotal: 2,
    todosDone: 2,
    planStartedAt: 0,
    todoTimes: [1000, 2000],
    turnHistory: [60_000, 60_000],
    now: 30_000,
  })

  expect(line).toBe('about 30s left (typical turn)')
})

test('etaLine copes with an unknown turn start', () => {
  expect(etaLine({ ...base, turnStartedAt: null, turnHistory: [60_000, 60_000] })).toBe('about 1 min left (typical turn)')
})

test('items ticked off in one write give no pace, and share a span instead of reading as zero', () => {
  // everything done at the plan start: no evidence, so no ETA
  expect(estimateRemainingMs({ planStartedAt: 5000, todoTimes: [5000], total: 5, now: 125_000 })).toBeNull()
  expect(estimateRemainingMs({ planStartedAt: 5000, todoTimes: [5000, 5000], total: 5, now: 125_000 })).toBeNull()
  // two items completed together 20 s in: 10 s each, three left
  const shared = estimateRemainingMs({ planStartedAt: 0, todoTimes: [20_000, 20_000], total: 5, now: 20_000 })
  expect(shared).toBe(30_000)
  // a pre-ticked item does not drag the pace of a real one down
  const mixed = estimateRemainingMs({ planStartedAt: 0, todoTimes: [0, 10_000], total: 4, now: 10_000 })
  expect(mixed).toBe(20_000)
})
