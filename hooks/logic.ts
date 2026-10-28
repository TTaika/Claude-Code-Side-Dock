import type { Activity, TodoItem, TodoStatus } from '../types'

export const BAR_FULL = '█'
export const BAR_EMPTY = '░'

export const EMPTY_ACTIVITY: Activity = { startedAt: 0, tools: 0 }

const MAX_AGENT_ENTRIES = 50

export type Plan = {
  todos: TodoItem[]
  planStartedAt: number | null
  todoTimes: number[]
}

export const countDone = (todos: readonly TodoItem[]): number =>
  todos.filter(t => t.status === 'completed').length

/**
 * The plan after the model wrote `next` at time `now`. A fresh plan (nothing
 * before, or the last one finished) restarts the clock; each newly completed
 * item stamps a time; a list that shrank below the stamped count drops stamps.
 */
export const applyTodos = (
  prev: Plan,
  next: readonly TodoItem[],
  now: number,
): Plan => {
  const prevDone = countDone(prev.todos)
  const wasFinished = prev.todos.length === 0 || prevDone === prev.todos.length
  const isFresh = wasFinished && next.some(t => t.status !== 'completed')
  const base = isFresh
    ? { planStartedAt: now, todoTimes: [] as number[] }
    : { planStartedAt: prev.planStartedAt ?? now, todoTimes: prev.todoTimes }

  const done = countDone(next)
  let todoTimes = base.todoTimes.slice(0, done)
  while (todoTimes.length < done) {
    todoTimes = [...todoTimes, now]
  }

  return { todos: [...next], planStartedAt: base.planStartedAt, todoTimes }
}

/** Gaps under this are bookkeeping (items ticked off together), not evidence of pace. */
const MIN_GAP_MS = 1000

/**
 * What each finished item took: the span since the previous stamp, shared
 * evenly by items that carry the same stamp (one TodoWrite completing several).
 * Only the last three shares of at least a second are kept, oldest first.
 */
const itemGaps = (planStartedAt: number, todoTimes: readonly number[]): number[] => {
  const shares: number[] = []
  let prev = planStartedAt
  let i = 0
  while (i < todoTimes.length) {
    const at = todoTimes[i] ?? prev
    let j = i
    while (j < todoTimes.length && todoTimes[j] === at) {
      j += 1
    }
    const share = Math.max(0, at - prev) / (j - i)
    for (let k = i; k < j; k += 1) {
      shares.push(share)
    }
    prev = at
    i = j
  }

  return shares.filter(g => g >= MIN_GAP_MS).slice(-3)
}

/**
 * Time left, in ms, from how long the finished items took: the last three gaps
 * between completions (the first gap runs from the plan start), the newest
 * weighted most. `null` while nothing is done yet, nothing is left, or no
 * finished item gives a usable pace (all ticked off at once).
 */
export const estimateRemainingMs = (args: {
  planStartedAt: number | null
  todoTimes: readonly number[]
  total: number
  now: number
}): number | null => {
  const { planStartedAt, todoTimes, total, now } = args
  const done = todoTimes.length
  const left = total - done
  if (planStartedAt === null || left <= 0 || done < 1) {
    return null
  }

  const gaps = itemGaps(planStartedAt, todoTimes)
  if (gaps.length === 0) {
    return null
  }

  const weightSum = (gaps.length * (gaps.length + 1)) / 2
  const avg = gaps.reduce((sum, gap, i) => sum + gap * (i + 1), 0) / weightSum

  const sinceLast = Math.max(0, now - (todoTimes[done - 1] ?? now))
  const credit = Math.min(sinceLast, avg * 0.8)

  return Math.max(0, avg * left - credit)
}

export const fmtDuration = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) {
    return `${h}h${String(m).padStart(2, '0')}m`
  }
  if (m > 0) {
    return `${m}m${String(s).padStart(2, '0')}s`
  }

  return `${s}s`
}

/** A rough "~7m" for an ETA: the seconds are noise at that scale. */
export const fmtEta = (ms: number): string => {
  const mins = Math.round(ms / 60000)
  if (ms < 60000) {
    return '<1m'
  }
  if (mins < 60) {
    return `~${mins}m`
  }

  return `~${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}m`
}

export const bar = (
  fraction: number,
  width: number,
): { filled: string; empty: string } => {
  const w = Math.max(1, Math.floor(width))
  const n = Math.min(w, Math.max(0, Math.round(fraction * w)))

  return { filled: BAR_FULL.repeat(n), empty: BAR_EMPTY.repeat(w - n) }
}

/** `n` lowered by one when cutting `text` there would split a surrogate pair (at least 1, or 2 for a pair). */
const cutAt = (text: string, n: number): number => {
  const code = text.charCodeAt(n - 1)
  if (n > 0 && n < text.length && code >= 0xd800 && code <= 0xdbff) {
    return n > 1 ? n - 1 : Math.min(2, text.length)
  }

  return n
}

export const clip = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  if (max <= 0) {
    return ''
  }

  return one.length <= max ? one : `${one.slice(0, cutAt(one, Math.max(0, max - 1)))}…`
}

/** `left` clipped and padded so `right` sits against the edge of `width` cells. */
export const spread = (left: string, right: string, width: number): string => {
  const room = Math.max(0, width - right.length - (right ? 1 : 0))
  const l = clip(left, room)

  return right ? `${l.padEnd(room)} ${right}` : l
}

const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path

/** A few words on what a tool call is doing, from its arguments. */
export const describeCall = (
  tool: string,
  input: Readonly<Record<string, unknown>>,
): string => {
  const str = (key: string): string | undefined => {
    const v = input[key]

    return typeof v === 'string' && v !== '' ? v : undefined
  }
  const path = str('file_path') ?? str('notebook_path') ?? str('path')
  const detail =
    str('command') ??
    (path !== undefined ? baseName(path) : undefined) ??
    str('pattern') ??
    str('query') ??
    str('url') ??
    str('description') ??
    str('prompt')

  return detail === undefined ? tool : `${tool} ${detail}`
}

export const asTodoStatus = (value: unknown): TodoStatus =>
  value === 'completed' || value === 'in_progress' ? value : 'pending'

/** The longest-ended agents are dropped first once the record grows past its cap. */
export const pruneAgents = <T extends { endedAt?: number }>(
  agents: Readonly<Record<string, T>>,
): Record<string, T> => {
  const entries = Object.entries(agents)
  if (entries.length <= MAX_AGENT_ENTRIES) {
    return { ...agents }
  }

  const ended = entries
    .filter(([, a]) => a.endedAt !== undefined)
    .sort(([, a], [, b]) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
  const drop = new Set(ended.slice(0, entries.length - MAX_AGENT_ENTRIES).map(([id]) => id))

  return Object.fromEntries(entries.filter(([id]) => !drop.has(id)))
}

/** An ETA in words for the pane: "under a minute", "about 7 min", "about 1 h 05 min". */
export const etaWords = (ms: number): string => {
  if (!(ms >= 60000)) {
    return 'under a minute'
  }

  const mins = Math.round(ms / 60000)
  if (mins < 60) {
    return `about ${mins} min`
  }
  const h = Math.floor(mins / 60)
  const m = mins % 60

  return m === 0 ? `about ${h} h` : `about ${h} h ${String(m).padStart(2, '0')} min`
}

/**
 * `text` broken into at most `maxLines` lines of at most `width` characters, at
 * word boundaries; text that does not fit ends its last line with an ellipsis.
 */
export const wrapText = (text: string, width: number, maxLines: number): string[] => {
  const w = Math.max(1, Math.floor(width))
  const limit = Math.max(1, Math.floor(maxLines))
  const lines: string[] = []
  let line = ''
  for (const word of text.replace(/\s+/g, ' ').trim().split(' ')) {
    let rest = word
    while (rest.length > w) {
      if (line !== '') {
        lines.push(line)
        line = ''
      }
      const cut = cutAt(rest, w)
      lines.push(rest.slice(0, cut))
      rest = rest.slice(cut)
    }
    if (rest === '') {
      continue
    }
    if (line === '') {
      line = rest
    } else if (line.length + 1 + rest.length <= w) {
      line = `${line} ${rest}`
    } else {
      lines.push(line)
      line = rest
    }
  }
  if (line !== '') {
    lines.push(line)
  }

  return lines.length <= limit
    ? lines
    : [...lines.slice(0, limit - 1), clip(lines.slice(limit - 1).join(' '), w)]
}

const MIN_TURN_MS = 2000
const TYPICAL_WINDOW = 5

/**
 * The typical duration of a main turn: the median of the last (up to) five
 * history entries, ignoring ones under 2 s. `null` when fewer than two are usable.
 */
export const typicalTurnMs = (history: readonly number[]): number | null => {
  const usable = history
    .slice(-TYPICAL_WINDOW)
    .filter(ms => Number.isFinite(ms) && ms >= MIN_TURN_MS)
    .sort((a, b) => a - b)
  if (usable.length < 2) {
    return null
  }

  const mid = Math.floor(usable.length / 2)

  return usable.length % 2 === 1
    ? (usable[mid] ?? 0)
    : ((usable[mid - 1] ?? 0) + (usable[mid] ?? 0)) / 2
}

/** A short span as a time-left phrase: "a few seconds", "about 40s", "about 2 min". */
const leftWords = (ms: number): string => {
  if (ms < 10_000) {
    return 'a few seconds'
  }
  if (ms < 57_500) {
    return `about ${Math.round(ms / 5000) * 5}s`
  }

  return etaWords(Math.max(ms, 60_000))
}

/**
 * The pane's time-left line while a turn runs; '' when it does not. From the
 * task list when it has progress, else from how long turns usually take.
 */
export const etaLine = (args: {
  isRunning: boolean
  todosTotal: number
  todosDone: number
  planStartedAt: number | null
  todoTimes: readonly number[]
  turnStartedAt: number | null
  turnHistory: readonly number[]
  now: number
}): string => {
  if (!args.isRunning) {
    return ''
  }

  if (args.todosTotal > 0 && args.todosDone < args.todosTotal) {
    const eta =
      args.todosDone >= 1
        ? estimateRemainingMs({
            planStartedAt: args.planStartedAt,
            todoTimes: args.todoTimes,
            total: args.todosTotal,
            now: args.now,
          })
        : null

    return eta === null ? 'estimating time left…' : `${etaWords(eta)} left (estimate)`
  }

  const typical = typicalTurnMs(args.turnHistory)
  if (typical === null) {
    return 'no estimate yet (no task list)'
  }

  const elapsed = args.turnStartedAt === null ? 0 : Math.max(0, args.now - args.turnStartedAt)

  return elapsed < typical
    ? `${leftWords(typical - elapsed)} left (typical turn)`
    : `taking longer than a typical turn (${fmtDuration(typical)})`
}
