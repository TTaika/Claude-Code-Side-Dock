import type { Finding, FindingKind, Stats, TodoItem } from '../types'
import { PALETTE, flash, gradientBar, shimmer, spinner, statusColor, sweepLine } from './fx'
import type { Seg } from './fx'
import { bar, clip, countDone, etaLine, fmtDuration, wrapText } from './logic'
import { friendlyTask, modelName, roleName, statsLine } from './humanize'

// Pure: turns a Model snapshot into coloured text lines. No `$`, no state, no
// clock. The NUMBER of lines depends only on (model, size); `anim` and `nowMs`
// only change colours, glyphs and the text of single lines (always clipped).

export type HelperInfo = {
  id: string
  type: string
  description: string
  status: string
  model?: string
  startedAt?: number
  endedAt?: number
  lastDetail?: string
}

export type Model = {
  todos: TodoItem[]
  planStartedAt: number | null
  todoTimes: number[]
  isRunning: boolean
  turnTitle: string
  turnStartedAt: number | null
  turnEndedAt: number | null
  /** The main agent's last friendly action phrase. */
  mainDetail?: string
  /** agentRows joined with the per-agent activity (model, startedAt, endedAt, lastDetail). */
  helpers: HelperInfo[]
  ctxPercent: number | null
  findings: Finding[]
  stats: Stats
  flashUntil: number
  flashKind: 'done' | 'fail' | null
  /** Durations (ms) of recent finished main turns, oldest first. */
  turnHistory: number[]
}

export type Size = { columns: number; rows: number }

export const EMPTY_MODEL: Model = {
  todos: [],
  planStartedAt: null,
  todoTimes: [],
  isRunning: false,
  turnTitle: '',
  turnStartedAt: null,
  turnEndedAt: null,
  helpers: [],
  ctxPercent: null,
  findings: [],
  stats: { reads: 0, searches: 0, edits: 0, commands: 0, failures: 0 },
  flashUntil: 0,
  flashKind: null,
  turnHistory: [],
}

const MAX_HELPERS = 6
const MAX_SHOWN_FINDINGS = 8
const MIN_SHOWN_FINDINGS = 3
/** Lines one finding may take: an insight needs a sentence, not a headline. */
const FINDING_LINES = 3
const LIVE = new Set(['pending', 'running', 'waiting'])
const ENDED = new Set(['completed', 'failed', 'killed'])

const ICON: Record<FindingKind, string> = {
  assumption: '?',
  design: '◇',
  surprise: '◆',
  risk: '!',
  idea: '+',
}
const ICON_COLOR: Record<FindingKind, string> = {
  assumption: PALETTE.warn,
  design: PALETTE.info,
  surprise: PALETTE.accent,
  risk: PALETTE.bad,
  idea: PALETTE.ok,
}
/** The word that opens a finding, so its kind reads without a legend. */
const LABEL: Record<FindingKind, string> = {
  assumption: 'Assumed',
  design: 'Design',
  surprise: 'Noticed',
  risk: 'Risk',
  idea: 'Idea',
}

const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

/** The segs cut to at most `width` UTF-16 units in total (never leaving half a surrogate pair). */
export const fit = (segs: readonly Seg[], width: number): Seg[] => {
  const out: Seg[] = []
  let room = Math.max(0, Math.floor(width))
  for (const s of segs) {
    if (s.text === '') {
      continue
    }
    if (room <= 0) {
      break
    }

    let text = s.text.length <= room ? s.text : s.text.slice(0, room)
    const last = text.charCodeAt(text.length - 1)
    if (text.length < s.text.length && last >= 0xd800 && last <= 0xdbff) {
      text = text.slice(0, -1)
    }
    if (text !== '') {
      out.push(text === s.text ? s : { ...s, text })
    }
    room -= text.length
  }

  return out
}

const elapsedMs = (from: number | undefined, to: number): number =>
  from === undefined ? 0 : Math.max(0, to - from)

/** The coloured status text of a helper row: 'working 1m04s', 'done in 48s', ... */
const helperStatus = (h: HelperInfo, nowMs: number): string => {
  const hasStart = h.startedAt !== undefined
  const took = (): string =>
    fmtDuration(elapsedMs(h.startedAt, h.endedAt === undefined ? nowMs : h.endedAt))
  const endedTook = hasStart && h.endedAt !== undefined

  switch (h.status) {
    case 'running':
      return hasStart ? `working ${took()}` : 'working'
    case 'pending':
      return 'starting'
    case 'waiting':
      return hasStart ? `waiting ${took()}` : 'waiting'
    case 'completed':
      return endedTook ? `done in ${took()}` : 'done'
    case 'failed':
      return endedTook ? `failed after ${took()}` : 'failed'
    case 'killed':
      return endedTook ? `stopped after ${took()}` : 'stopped'
    default:
      return 'idle'
  }
}

/** Context fill (percent) from which the pane warns and offers "Compact now"; and the stronger warning. */
export const CTX_WARN = 80
export const CTX_CRIT = 90

/** Most findings that get a reference number (their buttons and hotkeys 1 to 8). */
export const MAX_REFS = MAX_SHOWN_FINDINGS

const isFlashingAt = (model: Model, now: number): boolean => model.flashKind !== null && model.flashUntil > now

/** Whether headings and separators move: a turn, a live helper or the flash after a turn. */
export const isMoving = (model: Model, now: number): boolean =>
  model.isRunning || model.helpers.some(h => LIVE.has(h.status)) || isFlashingAt(model, now)

/** A section heading with an optional muted note after it. */
export const headingLine = (label: string, extra: string, frame: number, isActive: boolean): Seg[] => [
  ...(isActive
    ? shimmer(label, frame, { l: 0.62, s: 0.75 }).map(s => ({ ...s, bold: true }))
    : [{ text: label, color: PALETTE.muted, bold: true }]),
  ...(extra === '' ? [] : [{ text: `  ${extra}`, color: PALETTE.muted }]),
]

/** The top line of every tab: the current step while working, else how things ended. */
export const headline = (model: Model, frame: number, now: number, width: number): Seg[] => {
  const list = model.todos
  const active = list.find(t => t.status === 'in_progress')
  const idleText = list.length > 0 && countDone(list) === list.length ? 'All done' : 'Idle'
  if (model.isRunning) {
    const text = clip(
      active
        ? active.activeForm || active.content
        : model.turnTitle === ''
          ? 'Working…'
          : friendlyTask(model.turnTitle, width),
      width,
    )

    return shimmer(text, frame).map(s => ({ ...s, bold: true }))
  }
  if (isFlashingAt(model, now) && model.flashKind !== null) {
    const text = model.flashKind === 'fail' ? 'Stopped by an error' : idleText === 'Idle' ? 'Finished' : idleText

    return [{ text, color: flash(frame, model.flashKind, model.flashUntil - now), bold: true }]
  }

  return [{ text: idleText, color: PALETTE.muted, bold: true }]
}

export function layout(model: Model, anim: number, nowMs: number, size: Size): Seg[][] {
  return layoutWithRefs(model, anim, nowMs, size).lines
}

/**
 * The pane's lines, and the findings that got a number on screen (newest first,
 * so `refs[0]` is number 1): the buttons that reference them follow the same list.
 */
export function layoutWithRefs(
  model: Model,
  anim: number,
  nowMs: number,
  size: Size,
): { lines: Seg[][]; refs: Finding[] } {
  const refs: Finding[] = []
  const width = Math.max(1, Math.floor(num(size.columns, 24)))
  const rows = Math.max(1, Math.floor(num(size.rows, 24)))
  const frame = num(anim, 0)
  const now = num(nowMs, 0)
  const out: Seg[][] = []
  const push = (segs: readonly Seg[]): void => {
    out.push(fit(segs, width))
  }

  const list = model.todos
  const done = countDone(list)
  const helpers = model.helpers
  const liveCount = helpers.filter(h => LIVE.has(h.status)).length
  const isActive = isMoving(model, now)

  const heading = (label: string, extra: string): Seg[] => headingLine(label, extra, frame, isActive)

  // 1. headline
  push(headline(model, frame, now, width))

  // 2. what the main agent is doing right now
  if (model.isRunning && model.mainDetail !== undefined) {
    push([{ text: clip(`Doing: ${model.mainDetail}`, width), color: PALETTE.muted }])
  }

  // 3. progress
  if (list.length > 0) {
    const frac = done / list.length
    const label = `${done}/${list.length}  ${Math.round(frac * 100)}%`
    const cells = Math.max(8, width - label.length - 1)
    const g = gradientBar(Math.round(frac * cells), cells, frame)
    push([...g.fill, g.empty, { text: ` ${label}`, color: PALETTE.text }])
  }

  // 4. time: elapsed and the estimate, always two lines while running
  if (model.isRunning) {
    const elapsed = elapsedMs(model.turnStartedAt ?? undefined, now)
    push([{ text: clip(`elapsed ${fmtDuration(elapsed)}`, width), color: PALETTE.muted }])
    const eta = etaLine({
      isRunning: true,
      todosTotal: list.length,
      todosDone: done,
      planStartedAt: model.planStartedAt,
      todoTimes: model.todoTimes,
      turnStartedAt: model.turnStartedAt,
      turnHistory: model.turnHistory,
      now,
    })
    push([{ text: clip(eta, width), color: PALETTE.muted }])
  } else if (model.turnStartedAt !== null && model.turnEndedAt !== null) {
    push([
      {
        text: clip(`last turn ${fmtDuration(elapsedMs(model.turnStartedAt, model.turnEndedAt))}`, width),
        color: PALETTE.muted,
      },
    ])
  }

  // 5. separator
  push(sweepLine(width, frame, isActive))

  // 6. context
  push(heading('CONTEXT', ''))
  const ctx = model.ctxPercent
  const ctxLabel = ctx === null ? 'Context ?' : `Context ${Math.round(ctx)}% full`
  const ctxCells = Math.max(4, width - ctxLabel.length - 1)
  const ctxBar = bar((ctx ?? 0) / 100, ctxCells)
  const ctxColor = ctx === null ? PALETTE.faint : ctx >= 85 ? PALETTE.bad : ctx >= 65 ? PALETTE.warn : PALETTE.ok
  push([
    { text: ctxBar.filled, color: ctxColor },
    { text: ctxBar.empty, color: PALETTE.faint },
    { text: ` ${ctxLabel}`, color: PALETTE.text },
  ])
  if (ctx !== null && ctx >= CTX_WARN) {
    const isCritical = ctx >= CTX_CRIT
    for (const l of wrapText(
      isCritical ? 'Almost full! Compact now or Claude may lose track.' : 'Getting full - compact soon to keep quality.',
      width,
      2,
    )) {
      push([{ text: l, color: isCritical ? PALETTE.bad : PALETTE.warn, bold: isCritical }])
    }
  }

  // 7. separator and helpers
  push(sweepLine(width, frame, isActive))
  const total = helpers.length
  const idleCount = helpers.filter(h => h.status === 'idle').length
  const countText =
    total === 0
      ? ''
      : liveCount === total
        ? `${total} working`
        : liveCount > 0
          ? `${liveCount} of ${total} working`
          : idleCount === total
            ? `${total} idle`
            : idleCount === 0
              ? `${total} finished`
              : `${total - idleCount} finished, ${idleCount} idle`
  push(heading('HELPERS', countText))
  if (total === 0) {
    push([{ text: 'No helpers right now', color: PALETTE.muted }])
  }
  const rank = (s: string): number => (LIVE.has(s) ? 0 : 1)
  const ranked = helpers
    .map((h, i) => ({ h, i, start: h.startedAt ?? 0 }))
    .sort((x, y) => rank(x.h.status) - rank(y.h.status) || y.start - x.start || y.i - x.i)
  for (const { h } of ranked.slice(0, MAX_HELPERS)) {
    const isLive = LIVE.has(h.status)
    const color = statusColor(h.status)
    const mark = isLive ? spinner(frame) : h.status === 'completed' ? '✓' : ENDED.has(h.status) ? '✗' : '○'
    const room = Math.max(0, width - 2)
    const role = clip(roleName(h.type), room)
    const taskRoom = room - role.length - 1
    const task = taskRoom >= 4 ? friendlyTask(h.description, taskRoom) : ''
    push([
      { text: `${mark} `, color },
      { text: role, color: PALETTE.text, bold: true },
      { text: task === '' ? '' : ` ${task}`, color: PALETTE.muted },
    ])

    const name = modelName(h.model)
    if (name !== '') {
      push([{ text: `  ${clip(name, Math.max(0, width - 2))}`, color: PALETTE.muted }])
    }

    const status = clip(helperStatus(h, now), Math.max(0, width - 2))
    const segs: Seg[] = [{ text: `  ${status}`, color }]
    if (isLive && h.lastDetail !== undefined) {
      const detailRoom = width - 2 - status.length - 3
      if (detailRoom >= 4) {
        const detail = clip(h.lastDetail, detailRoom)
        if (detail !== '') {
          segs.push({ text: ` - ${detail}`, color: PALETTE.muted })
        }
      }
    }
    push(segs)
  }
  if (ranked.length > MAX_HELPERS) {
    push([{ text: `+${ranked.length - MAX_HELPERS} more`, color: PALETTE.muted }])
  }

  // 8. separator and key findings
  push(sweepLine(width, frame, isActive))
  // Plain on purpose: the findings are what the user reads, so no rainbow here.
  push([{ text: 'KEY FINDINGS', color: PALETTE.text, bold: true }])
  const statsWrapped = wrapText(statsLine(model.stats), width, 2)
  {
    let shown = 0
    let room = rows - out.length - statsWrapped.length
    for (const f of [...model.findings].reverse()) {
      const label = LABEL[f.kind]
      if (label === undefined) {
        // a finding from before kinds were insights (state outlives a reload): not shown
        continue
      }
      const head = `${label}: `
      const wrapped = wrapText(`${head}${f.text}`, Math.max(1, width - 4), FINDING_LINES)
      if (shown >= MAX_SHOWN_FINDINGS || (shown >= MIN_SHOWN_FINDINGS && wrapped.length > room)) {
        break
      }
      const isNewest = shown === 0
      shown += 1
      room -= wrapped.length
      refs.push(f)
      wrapped.forEach((l, i) => {
        const hasHead = i === 0 && l.startsWith(head)
        push([
          i === 0
            ? { text: `${shown} `, color: PALETTE.muted }
            : { text: '  ', color: PALETTE.text },
          i === 0
            ? { text: `${ICON[f.kind]} `, color: ICON_COLOR[f.kind] }
            : { text: '  ', color: PALETTE.text },
          ...(hasHead
            ? [
                { text: head, color: ICON_COLOR[f.kind], bold: true },
                { text: l.slice(head.length), color: PALETTE.text, bold: isNewest },
              ]
            : [{ text: l, color: PALETTE.text, bold: isNewest }]),
        ])
      })
    }
    if (shown === 0) {
      for (const l of wrapText('Nothing yet - Claude notes assumptions and design hints here.', width, 2)) {
        push([{ text: l, color: PALETTE.muted }])
      }
    }
  }
  for (const l of statsWrapped) {
    push([{ text: l, color: PALETTE.muted }])
  }

  return { lines: out, refs }
}
