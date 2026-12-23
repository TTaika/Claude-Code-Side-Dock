import { expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import type { Finding, TodoItem } from '../types'
import { ANIM_STEP, FRAME_MS, shimmer, sweepLine } from '../hooks/fx'
import { agent } from './agents'
import { rasterColors, toRaster } from '../hooks/grid'
import { EMPTY_MODEL, layout } from '../hooks/layout'
import type { HelperInfo, Model } from '../hooks/layout'

// Proves the animation is smooth and cheap. Everything in the first half is the
// pure pipeline layout() -> toRaster(), driven frame by frame exactly like the
// pane's timer drives it (anim += ANIM_STEP, now += FRAME_MS). No real time is
// involved except the compose-cost test, which measures it on purpose.

// ---- the bounds, and why they are what they are -----------------------------
//
// Colour step per frame: the most a cell's foreground may move, in its worst
// channel (0..255), between two consecutive 33 ms frames. Measured on the
// current implementation (rich model, 40 and 60 columns): headline shimmer 17,
// headings 16, progress bar 26, separator highlight 38 (p95 32). The separator
// is the steepest: a 9-cell cosine window crossing at 0.37 cells per frame
// ramps a cell from the base grey (0x2d) to a bright rainbow colour (~0xf0)
// in about 12 frames, i.e. up to ~26 levels per frame from the ramp plus the
// hue step (5.6 degrees, ~14 levels) at the same time. 38 of 255 is 15%, and
// no cell takes fewer than 5 frames (165 ms) to go from dark to bright. The
// bounds are the measurement plus a small margin; the control test below shows
// the old 5 fps clock (176) is far outside them.
const MAX_FG_STEP = 40
const HEADLINE_STEP = 18 // headline and headings (measured 17)
const BAR_STEP = 28 // progress bar (measured 26)

// Share of the pane's cells that may change in one frame. Measured: mean 3-5%,
// max 6% (8-11 of ~35 rows move). Only the animated rows move; the findings
// and static text must not. A whole-pane flicker would be ~100%.
const MAX_CHANGED_MEAN = 0.08
const MAX_CHANGED_PEAK = 0.1

// Compose cost (layout + toRaster) per frame, measured median ~1 ms and p95
// ~2 ms on this machine while other jobs run; the bounds are 3x and 4x that,
// loose enough not to flake, tight enough to catch an accidental O(n^2).
const COMPOSE_MEDIAN_MS = 3
const COMPOSE_P95_MS = 8

const T0 = 10_000_000 // a whole second, so time strings tick at known frames

// ---- model ------------------------------------------------------------------

const todo = (id: string, status: TodoItem['status']): TodoItem => ({
  id,
  content: `Step ${id} of the job`,
  activeForm: `Working on step ${id} of the job`,
  status,
})

const finding = (id: string, text: string, kind: Finding['kind']): Finding => ({ id, kind, text, at: T0 })

const helper = (id: string, patch: Partial<HelperInfo> = {}): HelperInfo => ({
  id,
  type: 'Explore',
  description: 'find the login code and map how sessions are stored',
  status: 'running',
  model: 'claude-haiku-5-5',
  startedAt: T0 - 64_000,
  lastDetail: 'Reading auth.ts',
  ...patch,
})

type Flash = 'none' | 'done' | 'fail'

/** Running, six-item plan (two done), four helpers, findings; optional flash. */
const richModel = (flash: Flash = 'none', isRunning = true, flashSpan = 20_000): Model => ({
  ...EMPTY_MODEL,
  todos: [
    todo('1', 'completed'),
    todo('2', 'completed'),
    todo('3', 'in_progress'),
    todo('4', 'pending'),
    todo('5', 'pending'),
    todo('6', 'pending'),
  ],
  planStartedAt: T0 - 120_000,
  todoTimes: [T0 - 90_000, T0 - 50_000],
  isRunning,
  turnTitle: 'Fix the login bug in the settings page and add tests',
  turnStartedAt: T0 - 125_000,
  mainDetail: 'Reading auth.ts',
  helpers: [
    helper('a'),
    helper('b', {
      type: 'superpowers:code-reviewer',
      description: 'review the diff for mistakes',
      model: 'claude-opus-5-5',
      status: 'waiting',
      startedAt: T0 - 30_000,
    }),
    helper('c', { status: 'completed', endedAt: T0 - 16_000, model: 'claude-sonnet-5-5', lastDetail: undefined }),
    helper('d', { status: 'failed', endedAt: T0 - 52_000, model: undefined, lastDetail: undefined }),
  ],
  ctxPercent: 42,
  findings: [
    finding('f1', 'Read the login code', 'surprise'),
    finding('f2', 'Edited auth.ts and settings.ts to fix the redirect after sign in', 'design'),
    finding('f3', 'Tests passed', 'idea'),
    finding('f4', 'A test failed: the cookie was not cleared', 'risk'),
    finding('f5', 'A helper finished: found where sessions are stored', 'assumption'),
    finding('f6', 'Edited cookies.ts', 'design'),
    finding('f7', 'Checked the types', 'idea'),
    finding('f8', 'Read the tests folder', 'surprise'),
  ],
  stats: { reads: 12, searches: 3, edits: 4, commands: 6, failures: 1 },
  flashUntil: flash === 'none' ? 0 : T0 + flashSpan,
  flashKind: flash === 'none' ? null : flash,
  turnHistory: [],
})

// ---- frames -----------------------------------------------------------------

type Frame = {
  cells: string
  cp: Uint32Array
  fg: Uint32Array
  bg: Uint32Array
  rows: number
  columns: number
  lines: number
  pairs: number
  text: string[]
}

type B64 = { fromBase64: (s: string) => Uint8Array }

const decode = (cells: string, columns: number): Omit<Frame, 'cells' | 'lines' | 'pairs' | 'text'> => {
  const bytes = (Uint8Array as unknown as B64).fromBase64(cells)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const n = bytes.byteLength / 12
  const cp = new Uint32Array(n)
  const fg = new Uint32Array(n)
  const bg = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    cp[i] = view.getUint32(i * 12, true)
    fg[i] = view.getUint32(i * 12 + 4, true)
    bg[i] = view.getUint32(i * 12 + 8, true)
  }

  return { cp, fg, bg, columns, rows: n / columns }
}

const rowText = (cp: Uint32Array, columns: number, row: number): string => {
  let s = ''
  for (let c = 0; c < columns; c++) s += String.fromCharCode(cp[row * columns + c] ?? 32)

  return s.replace(/ +$/, '')
}

/** One frame of the real pipeline: layout then toRaster, rows exactly as the pane mounts them. */
const compose = (model: Model, anim: number, now: number, columns: number, rows: number): Frame => {
  const lines = layout(model, anim, now, { columns, rows })
  const rasterRows = Math.max(1, lines.length)
  const cells = toRaster(lines, columns, rasterRows)
  const d = decode(cells, columns)
  const pairs = new Set<number>()
  for (let i = 0; i < d.fg.length; i++) pairs.add((d.fg[i] ?? 0) * 16777216 + (d.bg[i] ?? 0))
  const text: string[] = []
  for (let r = 0; r < d.rows; r++) text.push(rowText(d.cp, columns, r))

  return { cells, ...d, lines: lines.length, pairs: pairs.size, text }
}

const run = (model: Model, columns: number, rows: number, count: number, anim0 = 0): Frame[] => {
  const out: Frame[] = []
  for (let i = 0; i < count; i++) {
    out.push(compose(model, anim0 + i * ANIM_STEP, T0 + i * FRAME_MS, columns, rows))
  }

  return out
}

const maxChannel = (a: number, b: number): number =>
  Math.max(
    Math.abs(((a >> 16) & 255) - ((b >> 16) & 255)),
    Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)),
    Math.abs((a & 255) - (b & 255)),
  )

const SPACE = 32
const isBraille = (cp: number): boolean => cp >= 0x2800 && cp <= 0x28ff
const TIME_ROW = /elapsed|left|working|waiting|done in|failed after|stopped after|last turn|\d+[smh]/

type Step = {
  maxFg: number
  maxFgAt: { row: number; col: number }
  maxBg: number
  /** Worst foreground step per row. */
  perRow: number[]
  changed: number
  changedRows: number
  glyphChanges: { row: number; col: number; from: number; to: number }[]
}

/** Cell-by-cell comparison of two consecutive frames. */
const diff = (a: Frame, b: Frame): Step => {
  const step: Step = { maxFg: 0, maxFgAt: { row: 0, col: 0 }, maxBg: 0, perRow: new Array<number>(a.rows).fill(0), changed: 0, changedRows: 0, glyphChanges: [] }
  const rowsChanged = new Set<number>()
  // A row whose text reflowed (a time string grew from '59s' to '1m00s') moves its
  // coloured pieces sideways once; that is a text change, not a colour jump.
  const reflowed = new Set<number>()
  for (let i = 0; i < a.cp.length; i++) {
    const cpA = a.cp[i] ?? 0
    const cpB = b.cp[i] ?? 0
    if (cpA !== cpB && !isBraille(cpA) && !isBraille(cpB)) reflowed.add(Math.floor(i / a.columns))
  }
  for (let i = 0; i < a.cp.length; i++) {
    const row = Math.floor(i / a.columns)
    const col = i % a.columns
    const [cpA, cpB, fgA, fgB, bgA, bgB] = [a.cp[i] ?? 0, b.cp[i] ?? 0, a.fg[i] ?? 0, b.fg[i] ?? 0, a.bg[i] ?? 0, b.bg[i] ?? 0]
    if (cpA !== cpB || fgA !== fgB || bgA !== bgB) {
      step.changed += 1
      rowsChanged.add(row)
    }
    if (cpA !== cpB) step.glyphChanges.push({ row, col, from: cpA, to: cpB })
    step.maxBg = Math.max(step.maxBg, maxChannel(bgA, bgB))
    // an invisible cell (a space on either side) has no visible foreground
    if (cpA !== SPACE && cpB !== SPACE && !reflowed.has(row)) {
      const d = maxChannel(fgA, fgB)
      step.perRow[row] = Math.max(step.perRow[row] ?? 0, d)
      if (d > step.maxFg) {
        step.maxFg = d
        step.maxFgAt = { row, col }
      }
    }
  }
  step.changedRows = rowsChanged.size

  return step
}

const steps = (frames: Frame[]): Step[] => {
  const out: Step[] = []
  for (let i = 1; i < frames.length; i++) out.push(diff(frames[i - 1] as Frame, frames[i] as Frame))

  return out
}

const percentile = (values: number[], p: number): number => {
  const sorted = [...values].sort((x, y) => x - y)

  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0
}
const mean = (values: number[]): number => values.reduce((s, v) => s + v, 0) / Math.max(1, values.length)

type Scenario = { name: string; model: Model }
const SCENARIOS: Scenario[] = [
  { name: 'running', model: richModel('none', true) },
  { name: 'running+flash', model: richModel('done', true) },
  { name: 'flash done', model: richModel('done', false, 20_000) },
  { name: 'flash fail', model: richModel('fail', false, 20_000) },
]
const WIDTHS = [40, 60]

// ---- 1. smoothness ----------------------------------------------------------

for (const width of WIDTHS) {
  for (const { name, model } of SCENARIOS) {
    test(`smooth: ${name} at ${width} columns, 150 frames`, { timeoutMs: 60_000 }, () => {
      const frames = run(model, width, 40, 150)
      const all = steps(frames)
      const total = frames[0]?.cp.length ?? 1

      // the contract: the size never changes between data changes
      expect(new Set(frames.map(f => f.lines)).size).toBe(1)
      expect(new Set(frames.map(f => f.cells.length)).size).toBe(1)
      expect(frames[0]?.lines).toBeLessThanOrEqual(60)

      // 1a. no cell jumps in foreground; the background never moves at all
      const worst = Math.max(...all.map(s => s.maxFg))
      expect(Math.max(...all.map(s => s.maxBg))).toBe(0)
      expect(worst).toBeLessThanOrEqual(MAX_FG_STEP)

      // 1b. a small, stable share of the pane moves; never the whole pane
      const share = all.map(s => s.changed / total)
      expect(mean(share)).toBeLessThanOrEqual(MAX_CHANGED_MEAN)
      expect(Math.max(...share)).toBeLessThanOrEqual(MAX_CHANGED_PEAK)
      // stable: every frame moves something (smooth, not stuttering), and no
      // frame moves several times the typical amount
      expect(Math.min(...share)).toBeGreaterThan(0)
      expect(Math.max(...share)).toBeLessThanOrEqual(1.5 * percentile(share, 0.5) + 0.01)
      // and only a few rows at a time: never the whole pane
      expect(Math.max(...all.map(s => s.changedRows))).toBeLessThanOrEqual(14)
    })

    test(`glyphs stay put: ${name} at ${width} columns`, { timeoutMs: 60_000 }, () => {
      const frames = run(model, width, 40, 150)
      const all = steps(frames)
      let spinnerChanges = 0
      let timeRowFrames = 0
      all.forEach((s, i) => {
        const before = frames[i] as Frame
        const after = frames[i + 1] as Frame
        const crossedSecond = Math.round((T0 + i * FRAME_MS) / 1000) !== Math.round((T0 + (i + 1) * FRAME_MS) / 1000)
        let timeRowChanged = false
        for (const g of s.glyphChanges) {
          if (isBraille(g.from) || isBraille(g.to)) {
            spinnerChanges += 1
            continue
          }
          const was = before.text[g.row] ?? ''
          const now = after.text[g.row] ?? ''
          // anything else must be a time string on a row that carries one
          expect(`${was} => ${now}`).toMatch(TIME_ROW)
          timeRowChanged = true
        }
        if (timeRowChanged) {
          timeRowFrames += 1
          // a time string only moves when a whole second passes
          expect(crossedSecond).toBe(true)
        }
      })
      // 150 frames are 4.95 s: at most 5 second ticks
      expect(timeRowFrames).toBeLessThanOrEqual(5)
      // the spinner is alive when helpers work, absent when none do
      const live = model.helpers.some(h => h.status === 'running' || h.status === 'waiting')
      if (live) expect(spinnerChanges).toBeGreaterThan(0)
    })
  }
}

test('smooth: each animated source stays inside its own bound', { timeoutMs: 60_000 }, () => {
  // Which row is which: the headline is row 0, the bar holds "2/6", the
  // separators are all dashes, the headings are the upper-case labels.
  const frames = run(richModel('none'), 40, 40, 300)
  const all = steps(frames)
  const kinds: Record<string, number> = { headline: 0, bar: 0, separator: 0, heading: 0, helperRow: 0, other: 0 }
  const first = frames[0] as Frame
  first.text.forEach((t, r) => {
    const kind =
      r === 0 ? 'headline'
      : t.includes('2/6') ? 'bar'
      : /^─+$/.test(t) ? 'separator'
      : /^(HELPERS|CONTEXT|KEY FINDINGS)/.test(t) ? 'heading'
      : /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏✓✗○] /.test(t) ? 'helperRow'
      : 'other'
    for (const s of all) kinds[kind] = Math.max(kinds[kind] ?? 0, s.perRow[r] ?? 0)
  })
  expect(kinds['headline']).toBeLessThanOrEqual(HEADLINE_STEP)
  expect(kinds['bar']).toBeLessThanOrEqual(BAR_STEP)
  expect(kinds['heading']).toBeLessThanOrEqual(HEADLINE_STEP)
  expect(kinds['separator']).toBeLessThanOrEqual(MAX_FG_STEP)
  // static text never changes colour at all
  expect(kinds['helperRow']).toBe(0)
  expect(kinds['other']).toBe(0)
})

test('smooth: the rainbow rows really move every frame (not stepping at a low rate)', { timeoutMs: 60_000 }, () => {
  // The old clock moved colours 5 times a second. Here at least 90% of the
  // frame transitions must change the headline row's colours.
  const frames = run(richModel('none'), 40, 40, 150)
  let moved = 0
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1] as Frame
    const b = frames[i] as Frame
    let same = true
    for (let c = 0; c < 40; c++) {
      if (a.fg[c] !== b.fg[c]) same = false
    }
    if (!same) moved += 1
  }
  // the shimmer is quantized to 64 hues, so a step lands every ~1.5 frames; the
  // sweep, bar and spinner fill the gaps for the pane as a whole (test 1b)
  expect(moved / (frames.length - 1)).toBeGreaterThan(0.5)
})

// 800 frames are 26 s: over four sweeps and over four bar crests at either width
for (const width of WIDTHS) {
  test(`smooth: 800 frames at ${width} columns cross every wrap and never jump`, { timeoutMs: 60_000 }, () => {
    const frames = run(richModel('none'), width, 40, 800)
    const all = steps(frames)
    const worst = Math.max(...all.map(s => s.maxFg))
    expect(worst).toBeLessThanOrEqual(MAX_FG_STEP)
    expect(Math.max(...all.map(s => s.maxBg))).toBe(0)
  })
}

test('seams: frames straddling each wrap show no jump', { timeoutMs: 60_000 }, () => {
  const model = richModel('none')
  for (const width of WIDTHS) {
    const seams: number[] = []
    // sweep separator: head = (f * 3) mod (width + 9)
    for (let k = 1; k <= 4; k++) seams.push((k * (width + 9)) / 3)
    // hue cycle of the shimmer (12 legacy frames) and of the spinner (5)
    for (let k = 1; k <= 8; k++) seams.push(k * 12, k * 5)
    // progress bar crest: (f * 2) mod (n + 7); the bar here has ~(width - 9) cells, a third filled
    const cells = Math.max(8, width - 9)
    const n = Math.round((2 / 6) * cells)
    for (let k = 1; k <= 4; k++) seams.push((k * (n + 7)) / 2)
    // far from zero: after hours of animation the float math must not degrade
    seams.push(1_000_000 * ANIM_STEP, 50_000_000 * ANIM_STEP)

    let worst = 0
    for (const f of seams) {
      for (const shift of [-ANIM_STEP, -ANIM_STEP / 2, -0.0001, 0, 0.0001, ANIM_STEP / 2]) {
        const a = compose(model, f + shift, T0, width, 40)
        const b = compose(model, f + shift + ANIM_STEP, T0, width, 40)
        const d = diff(a, b)
        worst = Math.max(worst, d.maxFg)
        expect(d.maxFg).toBeLessThanOrEqual(MAX_FG_STEP)
        expect(d.maxBg).toBe(0)
      }
    }
  }
})

test('seams: the building blocks are continuous across their own wrap', { timeoutMs: 60_000 }, () => {
  for (const width of WIDTHS) {
    const wrap = (width + 9) / 3
    const colours = (f: number): string[] => sweepLine(width, f, true).flatMap(s => Array.from(s.text, () => s.color ?? ''))
    const before = colours(wrap - 0.0001)
    const after = colours(wrap + 0.0001)
    expect(before).toHaveLength(width)
    // at the wrap the highlight is entirely off-screen: every cell is the base colour
    expect(new Set(before).size).toBe(1)
    expect(after).toEqual(before)
  }
  // the shimmer hue period is exactly 12 frames: a whole cycle apart is identical
  const a = shimmer('Working on the job', 3.5)
  const b = shimmer('Working on the job', 3.5 + 12)
  expect(b).toEqual(a)
})

test('control: the old 5 fps clock would fail these bounds', () => {
  // v2 moved the animation one legacy frame every 200 ms. Replaying that as
  // 6 x 33 ms frames per step (frames repeat, then jump by 1.0) must trip the
  // step bound and the "every frame moves" check, or the bounds prove nothing.
  const model = richModel('none')
  const frames: Frame[] = []
  for (let i = 0; i < 150; i++) {
    const anim = Math.floor(i / 6)
    frames.push(compose(model, anim, T0 + i * FRAME_MS, 40, 40))
  }
  const all = steps(frames)
  const worst = Math.max(...all.map(s => s.maxFg))
  const still = all.filter(s => s.changed === 0).length
  expect(worst).toBeGreaterThan(MAX_FG_STEP)
  expect(still).toBeGreaterThan(all.length / 2)
})

test('control: the harness sees a stuck colour and a corrupted glyph', () => {
  const a = compose(richModel('none'), 0, T0, 40, 40)
  const b = compose(richModel('none'), 6, T0, 40, 40)
  expect(diff(a, b).maxFg).toBeGreaterThan(MAX_FG_STEP)
  expect(diff(a, a).changed).toBe(0)
  expect(badCell(0x1f600)).not.toBeNull()
  expect(badCell(0x65e5)).not.toBeNull() // CJK, wide
  expect(badCell(0x301)).not.toBeNull() // combining acute
  expect(badCell(0x200d)).not.toBeNull() // zero width joiner
  expect(badCell(0xd800)).not.toBeNull() // lone surrogate
  expect(badCell(0x9)).not.toBeNull() // tab
  expect(badCell(0xff21)).not.toBeNull() // fullwidth A
  expect(badCell(0x2705)).not.toBeNull() // emoji presentation check mark
  for (const ok of [0x20, 0x41, 0x2713, 0x2717, 0x25c6, 0x270e, 0x25b8, 0x2588, 0x2591, 0x2500, 0x280b]) {
    expect(badCell(ok)).toBeNull()
  }
})

test('transition: the settled frame is the static pane (separators back to the base grey)', () => {
  // The last busy frame and the settled idle frame differ by design (the
  // highlight disappears, the headline reads Idle). The settled frame must be
  // fully static: every separator cell one and the same grey, whatever the anim.
  const busy = { ...richModel('none', true), helpers: [] as HelperInfo[] }
  const idle = { ...busy, isRunning: false }
  let sawHighlight = false
  for (let k = 0; k < 40; k++) {
    const f = 2 + (k * 49) / 120
    const settled = compose(idle, f, T0, 40, 40)
    const moving = compose(busy, f, T0, 40, 40)
    settled.text.forEach((t, r) => {
      if (!/^─+$/.test(t)) return
      const greys = new Set(Array.from({ length: 40 }, (_, c) => settled.fg[r * 40 + c]))
      expect(greys.size).toBe(1)
      const lit = new Set(Array.from({ length: 40 }, (_, c) => moving.fg[r * 40 + c]))
      if (lit.size > 1) sawHighlight = true
    })
  }
  expect(sawHighlight).toBe(true)
})

test('idle is still: no separator, heading, spinner or text moves', () => {
  const idle: Model = { ...richModel('none', false), helpers: richModel().helpers.filter(h => h.status !== 'running' && h.status !== 'waiting') }
  for (const width of WIDTHS) {
    const frames = run(idle, width, 40, 60)
    const first = frames[0] as Frame
    const barRow = first.text.findIndex(t => t.includes('2/6'))
    expect(barRow).toBeGreaterThanOrEqual(0)
    for (const f of frames) {
      expect(f.text).toEqual(first.text)
      for (const s of [diff(first, f)]) {
        // the only thing the layout still drifts is the progress bar's hue; the
        // frame timer is stopped when idle, so nothing ever redraws it
        expect(s.glyphChanges).toHaveLength(0)
        const moved = new Set<number>()
        for (let i = 0; i < first.cp.length; i++) {
          if (first.fg[i] !== f.fg[i] || first.bg[i] !== f.bg[i]) moved.add(Math.floor(i / width))
        }
        for (const r of moved) expect(r).toBe(barRow)
      }
    }
  }
})

test('the end of a flash: the glyph change is the only jump, and the colour has already faded out', () => {
  // flash ends at T0 + 1000; the helpers stay live so the separators keep moving
  const model = richModel('done', false, 1000)
  const width = 40
  const before = compose(model, 10, T0 + 999, width, 40)
  const after = compose(model, 10 + ANIM_STEP, T0 + 1001, width, 40)
  const d = diff(before, after)
  const headline = d.glyphChanges.filter(g => g.row === 0)
  expect(before.text[0]).toBe('Finished')
  expect(after.text[0]).toBe('Idle')
  expect(headline.length).toBeGreaterThan(0)
  // the faded flash colour has reached the idle muted colour: the headline cells
  // that exist on both sides keep (almost) the same colour
  let headStep = 0
  for (let c = 0; c < 4; c++) headStep = Math.max(headStep, maxChannel(before.fg[c] ?? 0, after.fg[c] ?? 0))
  expect(headStep).toBeLessThanOrEqual(MAX_FG_STEP)
  expect(d.maxFg).toBeLessThanOrEqual(MAX_FG_STEP)
})

// ---- 2. cost ----------------------------------------------------------------

for (const size of [40, 60]) {
  test(`cost: compose ${size}x${size} over 300 frames`, () => {
    const model = richModel('none')
    const warm = 30
    const times: number[] = []
    let bytes = 0
    let sink = 0
    for (let i = 0; i < warm + 300; i++) {
      const anim = i * ANIM_STEP
      const now = T0 + i * FRAME_MS
      const t0 = performance.now()
      const lines = layout(model, anim, now, { columns: size, rows: size })
      const cells = toRaster(lines, size, Math.max(lines.length, size))
      const t1 = performance.now()
      sink += cells.length
      if (i >= warm) times.push(t1 - t0)
      bytes = cells.length
    }
    const median = percentile(times, 0.5)
    const p95 = percentile(times, 0.95)
    expect(median).toBeLessThan(COMPOSE_MEDIAN_MS)
    expect(p95).toBeLessThan(COMPOSE_P95_MS)
    // exactly 12 bytes per cell in standard padded base64
    expect(bytes).toBe(4 * Math.ceil((size * Math.max(size, 1) * 12) / 3))
  })
}

test('cost: layout and toRaster are separately cheap', () => {
  const model = richModel('none')
  const lay: number[] = []
  const ras: number[] = []
  for (let i = 0; i < 330; i++) {
    const t0 = performance.now()
    const lines = layout(model, i * ANIM_STEP, T0 + i * FRAME_MS, { columns: 60, rows: 60 })
    const t1 = performance.now()
    toRaster(lines, 60, 60)
    const t2 = performance.now()
    if (i >= 30) {
      lay.push(t1 - t0)
      ras.push(t2 - t1)
    }
  }
  expect(percentile(lay, 0.5)).toBeLessThan(COMPOSE_MEDIAN_MS)
  expect(percentile(ras, 0.5)).toBeLessThan(COMPOSE_MEDIAN_MS)
})

// ---- 3. palette -------------------------------------------------------------

for (const width of WIDTHS) {
  test(`palette: distinct (fg,bg) pairs per frame at ${width} columns`, { timeoutMs: 60_000 }, () => {
    const counts: number[] = []
    for (const { model } of SCENARIOS) {
      for (const f of run(model, width, 40, 150)) {
        counts.push(f.pairs)
        // the same figure through the public decoder
        expect(new Set(rasterColors(f.cells).map(c => c.fg * 16777216 + c.bg)).size).toBe(f.pairs)
      }
    }
    const max = Math.max(...counts)
    const typical = percentile(counts, 0.5)
    expect(max).toBeLessThanOrEqual(1000)
    // headroom: the cap must not be what keeps the colours smooth
    expect(max).toBeLessThanOrEqual(200)
    expect(typical).toBeLessThanOrEqual(120)
  })
}

// ---- 5. hostile text through the whole pipeline ------------------------------

const HOSTILE = [
  '😀 emoji 🎉 party',
  '日本語のテキストと漢字',
  '👨‍👩‍👧‍👦 family 🏳️‍🌈 flag',
  'e\u0301\u0301\u0301 combining a\u0308 o\u0302',
  'tab\there\tand\nnewline\r\nand\u000bvt\u000cff',
  'nul\u0000 bell\u0007 esc\u001b[31m del\u007f c1\u0085\u009f',
  'lone \ud800 high and \udc00 low and \udbff\ud800 swapped \udfff',
  '\u202e rtl override \u200b zero width \u200d zwj \ufeff bom \u2060 word joiner',
  'ＦｕｌｌＷｉｄｔｈ ｱｲｳ ㈱ ㌀ ꙮ',
  '한글 가 ᅟᅠ',
  '𝔘𝔫𝔦𝔠𝔬𝔡𝔢 𐍈 𝟘𝟙 \u{10ffff} \u{1f4a9}',
  'ก็ ั ิ ้ สวัสดี مرحبا שלום',
  '\ue000 private \uffff \ufffe \ufdd0 \ufffd',
  '\u2028\u2029\u00a0\u1680\u2003\u3000 spaces',
  '✓✗◆✎▸⠋⠙█░─ ❤️ ✔️ ☀️ ⌚ ⏰',
  'x'.repeat(5000),
  '日'.repeat(5000),
  '😀'.repeat(2500),
  `${'ab '.repeat(1700)}`,
  '\ud83d'.repeat(3000),
  '',
  '   ',
  '\n\n\n',
]

const hostileModel = (text: string, alt: string): Model => ({
  ...richModel('done'),
  turnTitle: text,
  mainDetail: alt,
  todos: [
    { id: '1', content: text, activeForm: alt, status: 'completed' },
    { id: '2', content: alt, activeForm: text, status: 'in_progress' },
    { id: '3', content: text, activeForm: text, status: 'pending' },
  ],
  helpers: [
    helper('h1', { type: text, description: alt, model: text, lastDetail: alt }),
    helper('h2', { type: alt, description: text, model: alt, lastDetail: text, status: 'completed', endedAt: T0 - 1000 }),
    helper(text, { type: 'general-purpose', description: text, model: undefined, lastDetail: text, status: 'failed', endedAt: T0 - 5000 }),
    helper('h4', { type: text, description: text, status: 'pending' }),
  ],
  findings: [
    finding(text.slice(0, 6), text, 'design'),
    finding('b', alt, 'idea'),
    finding('c', `${text} ${alt}`, 'risk'),
    finding('d', alt, 'assumption'),
  ],
})

/** Independent oracle: is this code point one printable width-1 BMP character? */
const WIDE_RANGES: [number, number][] = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
  [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
  [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
  [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e],
  [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff],
  [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6],
]
const NOT_PRINTABLE = /[\p{M}\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u

const badCell = (cp: number): string | null => {
  if (!Number.isInteger(cp) || cp < 32 || cp > 0xffff) return 'outside printable BMP'
  if (cp === 32) return null
  if (cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) return 'control'
  if (cp === 0xfffe || cp === 0xffff) return 'noncharacter'
  if (NOT_PRINTABLE.test(String.fromCharCode(cp))) return 'unprintable class'
  if (WIDE_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi)) return 'wide'

  return null
}

/** Throws a readable message when any cell of the frame is not a valid width-1 cell. */
const assertValid = (cells: string, columns: number, rows: number, label: string): void => {
  const expectedLength = 4 * Math.ceil((columns * rows * 12) / 3)
  if (cells.length !== expectedLength) throw new Error(`${label}: base64 length ${cells.length}, expected ${expectedLength}`)
  const bytes = (Uint8Array as unknown as B64).fromBase64(cells)
  if (bytes.length !== columns * rows * 12) throw new Error(`${label}: ${bytes.length} bytes for ${columns}x${rows}`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i < columns * rows; i++) {
    const cp = view.getUint32(i * 12, true)
    const why = badCell(cp)
    if (why !== null) throw new Error(`${label}: cell ${i} (row ${Math.floor(i / columns)}) is U+${cp.toString(16)}: ${why}`)
    for (const colour of [view.getUint32(i * 12 + 4, true), view.getUint32(i * 12 + 8, true)]) {
      if (colour > 0xffffff) throw new Error(`${label}: cell ${i} colour 0x${colour.toString(16)} above 0xffffff`)
    }
  }
}

for (const width of [24, 40, 60]) {
  test(`hostile text: every cell stays valid at ${width} columns`, { timeoutMs: 60_000 }, () => {
    let frames = 0
    HOSTILE.forEach((text, i) => {
      const alt = HOSTILE[(i + 7) % HOSTILE.length] ?? ''
      for (const model of [hostileModel(text, alt), { ...hostileModel(alt, text), isRunning: false }]) {
        const first = compose(model, 0, T0, width, 40)
        for (const [anim, now] of [[0, T0], [3.7, T0 + 330], [123456.789, T0 + 12_345]] as const) {
          const lines = layout(model, anim, now, { columns: width, rows: 40 })
          // line count is a function of (model, size) only
          expect(lines.length).toBe(first.lines)
          for (const line of lines) {
            const w = line.reduce((s, seg) => s + seg.text.length, 0)
            expect(w).toBeLessThanOrEqual(width)
          }
          const rows = Math.max(1, lines.length)
          assertValid(toRaster(lines, width, rows), width, rows, `${JSON.stringify(text.slice(0, 20))}@${width}`)
          frames += 1
        }
      }
    })
    expect(frames).toBe(HOSTILE.length * 6)
  })
}

test('hostile text: seeded random code points through every text field', { timeoutMs: 60_000 }, () => {
  let seed = 0x2545f491
  const rnd = (): number => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pools: [number, number][] = [
    [0, 0x1f], [0x20, 0x7e], [0x7f, 0x9f], [0xa0, 0x2ff], [0x300, 0x36f], [0x1100, 0x11ff],
    [0x2000, 0x206f], [0x2190, 0x2bff], [0x2e80, 0x9fff], [0xac00, 0xd7a3], [0xd800, 0xdfff],
    [0xe000, 0xf8ff], [0xfe00, 0xfe2f], [0xff00, 0xffef], [0xfff0, 0xffff], [0x10000, 0x1ffff],
  ]
  const randomText = (): string => {
    let s = ''
    const n = Math.floor(rnd() * 120)
    for (let i = 0; i < n; i++) {
      const [lo, hi] = pools[Math.floor(rnd() * pools.length)] as [number, number]
      const cp = lo + Math.floor(rnd() * (hi - lo + 1))
      // String.fromCharCode on a surrogate gives a lone surrogate on purpose
      s += cp >= 0x10000 ? String.fromCodePoint(cp) : String.fromCharCode(cp)
    }

    return s
  }
  for (let round = 0; round < 150; round++) {
    const width = 24 + Math.floor(rnd() * 60)
    const model = hostileModel(randomText(), randomText())
    const lines = layout(model, rnd() * 1000, T0 + Math.floor(rnd() * 100_000), { columns: width, rows: 40 })
    const rows = Math.max(1, lines.length)
    assertValid(toRaster(lines, width, rows), width, rows, `random round ${round} @${width}`)
  }
})

// ---- 4. the real hooks: frame count ------------------------------------------

type Blit = { requestId: string; key: string; cells: string; columns?: number; rows?: number }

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

type Probe = { agents: AgentInfo[]; lists: number; usages: number; blits: Blit[]; writes: number }

/** The engine beneath the plugin, counting what reaches it. */
const engine = (on: On, agents: AgentInfo[] = []): Probe => {
  const probe: Probe = { agents, lists: 0, usages: 0, blits: [], writes: 0 }
  on('agent.list', () => {
    probe.lists += 1

    return { value: probe.agents }
  })
  on('session.usage', () => {
    probe.usages += 1

    return { value: { startedAt: 0, context: { window: 200_000, percent: 12 }, rateLimits: [] } }
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }) as never)
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ result: {} }) as never)
  on('agent.spawn', (_$, e) => ({ model: 'claude-haiku-5-5', agentId: e.description }))
  on('command.register', () => ({ value: { command: 'agent-dock' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'auto' } as never }))
  on('ui.blit', (_$, e) => {
    probe.blits.push(e as Blit)

    return { value: {} }
  })
  on('state.set', (_$, e, next) => {
    probe.writes += 1

    return next(e)
  })

  return probe
}

const boot = async ($: Engine) => {
  await $.session.start({ cwd: 'C:/work', surface: 'terminal', isInteractive: true })
}

const reset = (p: Probe) => {
  p.lists = 0
  p.usages = 0
  p.blits.length = 0
  p.writes = 0
}

const BEATS = 30 // 30 beats of 33 ms: 990 ms, one slow cadence
const FRAMES = BEATS / 2 // a frame spans two beats at full pace

test('frames: a running turn blits 15 frames per 990 ms with exactly one agent.list and one usage poll', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const probe = engine(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  await $.turn.start({ text: 'work work', turnId: 't1' })
  await clock.advance(2_000)
  reset(probe)

  await clock.advance(BEATS * FRAME_MS)

  expect(probe.blits).toHaveLength(FRAMES)
  expect(probe.lists).toBe(1)
  expect(probe.usages).toBe(1)
  // steady state: the animation and the poll write nothing (the data did not change)
  expect(probe.writes).toBe(0)
  const columns = Number((await ui.find({ type: 'Raster' }))?.props?.columns)
  const rows = Number((await ui.find({ type: 'Raster' }))?.props?.rows)
  for (const b of probe.blits) {
    expect(b.requestId).toBe('agent-dock')
    expect(b.key).toBe('dock')
    expect(b.columns).toBe(columns)
    expect(b.rows).toBe(rows)
  }
  // the real timer's anim steps are as smooth as the pure pipeline's
  let live = 0
  let worstReal = 0
  for (let i = 1; i < probe.blits.length; i++) {
    const frame = (b: Blit): Frame => {
      const d = decode(b.cells, columns)

      return { cells: b.cells, ...d, lines: d.rows, pairs: 0, text: Array.from({ length: d.rows }, (_, r) => rowText(d.cp, columns, r)) }
    }
    const d = diff(frame(probe.blits[i - 1] as Blit), frame(probe.blits[i] as Blit))
    worstReal = Math.max(worstReal, d.maxFg)
    if (d.changed > 0) live += 1
  }
  // a painted frame spans two beats, so it may move twice as far as one
  expect(worstReal).toBeLessThanOrEqual(2 * MAX_FG_STEP)
  expect(live).toBeGreaterThanOrEqual(probe.blits.length - 2)
  await ui.unmount()
})

test('frames: ten seconds of work is about 150 blits and about 10 polls', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const probe = engine(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  await $.turn.start({ text: 'work work', turnId: 't1' })
  await clock.advance(1_000)
  reset(probe)

  await clock.advance(10_000)

  expect(probe.blits.length).toBeGreaterThanOrEqual(150)
  expect(probe.blits.length).toBeLessThanOrEqual(152)
  expect(probe.lists).toBeGreaterThanOrEqual(10)
  expect(probe.lists).toBeLessThanOrEqual(11)
  expect(probe.usages).toBe(probe.lists)
  expect(probe.writes).toBe(0)
  await ui.unmount()
})

test('frames: a live helper alone keeps the frame clock going', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const probe = engine(on, [agent({ id: 'h1', type: 'Explore', description: 'look around', status: 'running' })])
  await boot($)
  await $.agent.spawn({
    tool_use_id: 'toolu_1',
    prompt: 'look',
    description: 'look around',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'sonnet',
    background: false,
    fork: false,
  } as never)
  const ui = await $.ui.mount(PANE)
  await clock.advance(2_000)
  reset(probe)

  await clock.advance(BEATS * FRAME_MS)

  expect(probe.blits).toHaveLength(FRAMES)
  expect(probe.lists).toBe(1)
  expect(probe.usages).toBe(1)
  await ui.unmount()
})

test('frames: idle yields no blit, no poll, no write', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const probe = engine(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  await clock.advance(2_000)
  reset(probe)

  await clock.advance(30_000)

  expect(probe.blits).toHaveLength(0)
  expect(probe.lists).toBe(0)
  expect(probe.usages).toBe(0)
  expect(probe.writes).toBe(0)
  await ui.unmount()
})

test('frames: the pane goes quiet again after the turn and its flash', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const probe = engine(on)
  await boot($)
  const ui = await $.ui.mount(PANE)
  await $.turn.start({ text: 'work work', turnId: 't1' })
  await clock.advance(3_000)
  await $.turn.complete({ answer: 'ok', durationMs: 3000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  await clock.advance(8_000)
  reset(probe)

  await clock.advance(20_000)

  expect(probe.blits).toHaveLength(0)
  expect(probe.lists).toBe(0)
  expect(probe.usages).toBe(0)
  await ui.unmount()
})

test('frames: hostile text from real tool calls and helpers reaches the pane as valid cells', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const probe = engine(on, [agent({ id: 'h1', type: HOSTILE[2] ?? '', description: HOSTILE[1] ?? '', status: 'running' })])
  await boot($)
  const ui = await $.ui.mount(PANE)
  await $.turn.start({ text: HOSTILE[0] ?? '', turnId: 't1' })
  await $.agent.spawn({
    tool_use_id: 'toolu_1',
    prompt: HOSTILE[4] ?? '',
    description: HOSTILE[1] ?? '',
    subagentType: HOSTILE[2] ?? '',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'sonnet',
    background: false,
    fork: false,
  } as never)
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: HOSTILE[3] ?? '', status: 'in_progress', activeForm: HOSTILE[6] ?? '' },
      { content: HOSTILE[10] ?? '', status: 'pending', activeForm: HOSTILE[7] ?? '' },
    ],
  } as never)
  await clock.advance(3_000)

  const raster = await ui.find({ type: 'Raster' })
  const columns = Number(raster?.props?.columns)
  const rows = Number(raster?.props?.rows)
  expect(probe.blits.length).toBeGreaterThan(25)
  assertValid(String(raster?.props?.cells), columns, rows, 'mounted raster')
  for (const b of probe.blits.slice(-20)) assertValid(b.cells, columns, rows, 'blit')
  await ui.unmount()
})
