// Pure: the views behind the tabs at the top of the pane, as coloured text
// lines. Main is layout.ts; this file draws Rules, Files and Usage. As
// there, the number of lines never depends on the animation frame.

import type { FileEntry, TabId, Usage } from '../types'
import { relativeTo } from './actions'
import type { Os } from './actions'
import { PALETTE, sweepLine } from './fx'
import type { Seg } from './fx'
import { fit, headingLine, headline, isMoving, layout } from './layout'
import type { Model, Size } from './layout'
import { statsLine } from './humanize'
import { bar, fmtDuration, wrapText } from './logic'

export const TABS: readonly { id: TabId; label: string; hotkey: string }[] = [
  { id: 'main', label: 'Main', hotkey: '1' },
  { id: 'rules', label: 'Rules', hotkey: '2' },
  { id: 'files', label: 'Files', hotkey: '3' },
  { id: 'usage', label: 'Usage', hotkey: '4' },
]

export const TAB_GAP = 1

/** What the other tabs show beyond the Model. */
export type Extra = {
  tab: TabId
  rules: readonly string[]
  files: readonly FileEntry[]
  usage: Usage | null
  cwd: string
  os: Os
}

export const EMPTY_EXTRA: Extra = { tab: 'main', rules: [], files: [], usage: null, cwd: '', os: 'other' }

/**
 * Rows of tabs, wrapped to `columns`. The terminal draws the chosen one as
 * "[ Main ]" and the others as "1: Main".
 */
export const tabRows = (columns: number, tab: TabId): (typeof TABS)[number][][] => {
  const out: (typeof TABS)[number][][] = [[]]
  let used = 0
  for (const t of TABS) {
    const w = t.label.length + (t.id === tab ? 4 : 3)
    const row = out[out.length - 1] ?? []
    if (row.length > 0 && used + TAB_GAP + w > columns) {
      out.push([t])
      used = w
    } else {
      used += (row.length > 0 ? TAB_GAP : 0) + w
      row.push(t)
    }
  }

  return out
}

/** `path` cut from the left so its file name stays readable. */
export const clipPath = (path: string, max: number): string => {
  if (path.length <= max) {
    return path
  }

  return max <= 1 ? path.slice(0, Math.max(0, max)) : `…${path.slice(path.length - max + 1)}`
}

const MAX_FILES = 200

/** `files` with one more read or edit of `path`; the latest touched is last. */
export const touchFile = (
  files: readonly FileEntry[],
  path: string,
  how: 'read' | 'edit',
): FileEntry[] => {
  const same = (p: string): string => {
    const s = p.replace(/\\/g, '/')

    return /^[A-Za-z]:\//.test(s) ? s.toLowerCase() : s
  }
  const key = same(path)
  const old = files.find(f => same(f.path) === key) ?? { path, reads: 0, edits: 0 }
  const entry = how === 'edit' ? { ...old, edits: old.edits + 1 } : { ...old, reads: old.reads + 1 }
  const out = [...files.filter(f => same(f.path) !== key), entry]
  while (out.length > MAX_FILES) {
    // forget the oldest file that was only read before any changed one
    const at = out.findIndex(f => f.edits === 0)
    out.splice(at < 0 ? 0 : at, 1)
  }

  return out
}

const muted = (text: string): Seg => ({ text, color: PALETTE.muted })

/** Lines one rule may take. */
const RULE_LINES = 4

const rulesLines = (extra: Extra, frame: number, width: number, room: number, active: boolean): Seg[][] => {
  const { rules } = extra
  const out = [headingLine('RULES', rules.length === 0 ? '' : `${rules.length} active`, frame, active)]
  if (rules.length === 0) {
    const hint = 'No rules yet. Tell Claude one in the chat, like "use at most 30% of the GPU".'

    return [...out, ...wrapText(hint, width, RULE_LINES).map(l => [muted(l)])]
  }
  const pad = String(rules.length).length + 1
  for (const [i, rule] of rules.entries()) {
    const wrapped = wrapText(rule, Math.max(1, width - pad), RULE_LINES)
    // keep a row for "+N more" unless this is the last rule
    const spare = i === rules.length - 1 ? 0 : 1
    if (i > 0 && out.length + wrapped.length + spare > room) {
      return [...out, [muted(`+${rules.length - i} more`)]]
    }
    wrapped.forEach((l, k) => {
      out.push([
        { text: (k === 0 ? String(i + 1) : '').padEnd(pad), color: PALETTE.accent },
        { text: l, color: PALETTE.text },
      ])
    })
  }

  return out
}

const filesLines = (extra: Extra, frame: number, width: number, room: number, active: boolean): Seg[][] => {
  const newest = [...extra.files].reverse()
  const changed = newest.filter(f => f.edits > 0)
  const read = newest.filter(f => f.edits === 0)
  const count = (n: number): string => (n === 0 ? '' : `${n} ${n === 1 ? 'file' : 'files'}`)
  const section = (list: readonly FileEntry[], max: number, color: string): Seg[][] => {
    const fits = list.length <= max ? list.length : Math.max(0, max - 1)
    const rows = list.slice(0, fits).map((f): Seg[] => {
      const n = f.edits > 0 ? f.edits : f.reads
      const times = n > 1 ? ` ${n}x` : ''

      return [
        { text: clipPath(relativeTo(f.path, extra.cwd, extra.os), Math.max(1, width - times.length)), color },
        muted(times),
      ]
    })

    return fits < list.length ? [...rows, [muted(`+${list.length - fits} more`)]] : rows
  }

  // two headings and a separator; reads get what the changed files leave, at least 3 rows
  const free = Math.max(2, room - 3)
  const readMin = Math.min(3, Math.max(1, read.length))
  const top = changed.length === 0
    ? [[muted('No files changed yet')]]
    : section(changed, Math.max(1, free - readMin), PALETTE.text)
  const bottom = read.length === 0
    ? [[muted('No other files read')]]
    : section(read, Math.max(1, free - top.length), PALETTE.muted)

  return [
    headingLine('CHANGED', count(changed.length), frame, active),
    ...top,
    sweepLine(width, frame, active),
    headingLine('READ ONLY', count(read.length), frame, active),
    ...bottom,
  ]
}

/** "74k", "1.2M": token counts at a glance. */
export const fmtTokens = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n))

const LIMIT_NAMES: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'Weekly limit',
  spend_limit: 'Spend limit',
}

/** "resets in 2h10m", or '' when the time is unknown or past. */
const resetWords = (resetsAt: string | undefined, now: number): string => {
  const left = resetsAt === undefined ? NaN : Date.parse(resetsAt) - now
  if (!(left > 0)) {
    return ''
  }
  const days = Math.floor(left / 86_400_000)

  return days >= 1
    ? `resets in ${days}d ${Math.floor((left % 86_400_000) / 3_600_000)}h`
    : `resets in ${fmtDuration(left)}`
}

const meter = (percent: number, width: number): Seg[] => {
  const label = ` ${Math.round(percent)}%`
  const b = bar(percent / 100, Math.max(4, width - label.length))
  const color = percent >= 90 ? PALETTE.bad : percent >= 70 ? PALETTE.warn : PALETTE.ok

  return [
    { text: b.filled, color },
    { text: b.empty, color: PALETTE.faint },
    { text: label, color: PALETTE.text },
  ]
}

const usageLines = (model: Model, extra: Extra, frame: number, now: number, width: number, active: boolean): Seg[][] => {
  const u = extra.usage
  const out: Seg[][] = [headingLine('LIMITS', '', frame, active)]
  if (u === null || u.limits.length === 0) {
    out.push([muted('No limit readings yet')])
  }
  for (const l of u?.limits ?? []) {
    const name = LIMIT_NAMES[l.kind] ?? l.kind.replace(/_/g, ' ')
    const resets = resetWords(l.resetsAt, now)
    out.push([{ text: name, color: PALETTE.text }, muted(resets === '' ? '' : `  ${resets}`)])
    out.push(meter(l.percent, width))
  }

  out.push(sweepLine(width, frame, active), headingLine('CONTEXT', '', frame, active))
  if (model.ctxPercent === null) {
    out.push([muted('Not known yet')])
  } else {
    out.push(meter(model.ctxPercent, width))
    if (u !== null && u.tokens !== null) {
      out.push([muted(`${fmtTokens(u.tokens)} of ${fmtTokens(u.window)} tokens`)])
    }
  }

  out.push(sweepLine(width, frame, active), headingLine('SESSION', '', frame, active))
  if (u !== null) {
    if (u.usd !== null) {
      out.push([{ text: `$${u.usd.toFixed(2)}`, color: PALETTE.text }, muted('  estimated cost')])
    }
    if (u.startedAt > 0) {
      out.push([{ text: fmtDuration(Math.max(0, now - u.startedAt)), color: PALETTE.text }, muted('  since start')])
    }
  }
  const stats = statsLine(model.stats)
  for (const l of wrapText(stats === '' ? 'No tools used this turn' : `This turn: ${stats.charAt(0).toLowerCase()}${stats.slice(1)}`, width, 3)) {
    out.push([muted(l)])
  }

  return out
}

/** The lines of whichever tab is chosen. */
export const layoutTab = (model: Model, extra: Extra, anim: number, nowMs: number, size: Size): Seg[][] => {
  if (extra.tab === 'main') {
    return layout(model, anim, nowMs, size)
  }
  const width = Math.max(1, Math.floor(size.columns))
  const rows = Math.max(1, Math.floor(size.rows))
  const active = isMoving(model, nowMs)
  const room = rows - 2
  const body =
    extra.tab === 'rules'
      ? rulesLines(extra, anim, width, room, active)
      : extra.tab === 'files'
        ? filesLines(extra, anim, width, room, active)
        : usageLines(model, extra, anim, nowMs, width, active)

  return [headline(model, anim, nowMs, width), sweepLine(width, anim, active), ...body].map(l => fit(l, width))
}
