import { expect, test } from 'claude-code/testing'

import {
  ANIM_STEP,
  BLACK,
  FPS,
  FRAME_MS,
  PALETTE,
  SPEED,
  flash,
  gradientBar,
  hsl,
  pulse,
  shimmer,
  spectrum,
  spinner,
  statusColor,
  sweepLine,
} from '../hooks/fx'
import type { Seg } from '../hooks/fx'

const HEX = /^#[0-9a-f]{6}$/
const FRAMES = [-1000, -7, -1, 0, 1, 2, 5, 11, 99, 12345]

const joined = (segs: Seg[]): string => segs.map(s => s.text).join('')

/** One colour per character of a run of segs. */
const cellColors = (segs: Seg[]): string[] =>
  segs.flatMap(s => Array.from(s.text, () => s.color ?? ''))

const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16)

  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** Strongest channel: unlike the channel sum it does not depend on the hue. */
const brightness = (hex: string): number => Math.max(...rgb(hex))

/** Largest per-channel difference between two colours. */
const delta = (a: string, b: string): number => {
  const [ar, ag, ab] = rgb(a)
  const [br, bg, bb] = rgb(b)

  return Math.max(Math.abs(ar - br), Math.abs(ag - bg), Math.abs(ab - bb))
}

/** Largest per-cell colour change between two runs. */
const maxCellDelta = (a: string[], b: string[]): number =>
  a.reduce((m, c, i) => Math.max(m, delta(c, b[i] ?? c)), 0)

/** The animation frame counter after k timer ticks. */
const frameAt = (k: number): number => k * ANIM_STEP

const channel = (v: number): number => {
  const c = v / 255

  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

const contrast = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16)
  const lum =
    0.2126 * channel((n >> 16) & 255) +
    0.7152 * channel((n >> 8) & 255) +
    0.0722 * channel(n & 255)

  return (lum + 0.05) / 0.05
}

test('constants are sane', () => {
  expect(BLACK).toBe('#000000')
  expect(FPS).toBe(5)
  expect(FRAME_MS).toBe(33)
  expect(SPEED).toBe(0.75)
  expect(Math.abs(ANIM_STEP - 0.12375)).toBeLessThan(1e-9)
  expect(ANIM_STEP).toBe(((5 * FRAME_MS) / 1000) * SPEED)
  for (const v of Object.values(PALETTE)) expect(HEX.test(v)).toBe(true)
})

test('palette is readable on black (faint is decoration only)', () => {
  expect(contrast(PALETTE.text)).toBeGreaterThanOrEqual(12)
  expect(contrast(PALETTE.muted)).toBeGreaterThanOrEqual(5)
  expect(contrast(PALETTE.ok)).toBeGreaterThanOrEqual(7)
  expect(contrast(PALETTE.warn)).toBeGreaterThanOrEqual(7)
  expect(contrast(PALETTE.bad)).toBeGreaterThanOrEqual(5)
  expect(contrast(PALETTE.info)).toBeGreaterThanOrEqual(5)
  expect(contrast(PALETTE.faint)).toBeGreaterThanOrEqual(2)
})

test('hsl hits the primaries and handles any hue', () => {
  expect(hsl(0, 1, 0.5)).toBe('#ff0000')
  expect(hsl(120, 1, 0.5)).toBe('#00ff00')
  expect(hsl(240, 1, 0.5)).toBe('#0000ff')
  expect(hsl(60, 1, 0.5)).toBe('#ffff00')
  expect(hsl(0, 0, 1)).toBe('#ffffff')
  expect(hsl(0, 0, 0)).toBe('#000000')
  expect(hsl(360, 1, 0.5)).toBe(hsl(0, 1, 0.5))
  expect(hsl(-120, 1, 0.5)).toBe(hsl(240, 1, 0.5))
  expect(hsl(720 + 60, 1, 0.5)).toBe(hsl(60, 1, 0.5))
})

test('hsl clamps and survives non-finite input', () => {
  expect(hsl(10, 5, 5)).toBe('#ffffff')
  expect(hsl(10, -1, -1)).toBe('#000000')
  expect(HEX.test(hsl(Number.NaN, Number.NaN, Number.NaN))).toBe(true)
  expect(HEX.test(hsl(Infinity, -Infinity, 0.5))).toBe(true)
  expect(HEX.test(hsl(359.9999999999999, 1, 0.5))).toBe(true)
})

test('spectrum is a valid, deterministic colour that moves with the frame', () => {
  for (const f of FRAMES) {
    for (const o of [-50, 0, 3, 100.5]) {
      expect(HEX.test(spectrum(f, o))).toBe(true)
      expect(spectrum(f, o)).toBe(spectrum(f, o))
    }
  }
  expect(spectrum(0, 0)).toBe(spectrum(0, 0))
  expect(spectrum(0, 0) === spectrum(1, 0)).toBe(false)
  expect(spectrum(0, 0) === spectrum(0, 40)).toBe(false)
  expect(HEX.test(spectrum(Number.NaN, Infinity))).toBe(true)
})

test('shimmer returns the input text exactly', () => {
  const text = 'Key findings: 3 files edited'
  for (const f of FRAMES) expect(joined(shimmer(text, f))).toBe(text)
  expect(shimmer('', 3)).toEqual([])
  expect(joined(shimmer('a b  c', 2))).toBe('a b  c')
})

test('shimmer keeps unicode characters whole', () => {
  const text = 'Tarkista äö 🚀 ok'
  const segs = shimmer(text, 4)
  expect(joined(segs)).toBe(text)
  for (const s of segs) expect(s.text.includes('�')).toBe(false)
})

test('shimmer colours are valid hex and bounded to 64 hue steps', () => {
  const text = 'x'.repeat(40)
  for (const f of [...FRAMES, 0.3, 7.77, -2.5]) {
    const segs = shimmer(text, f)
    expect(segs.length).toBeLessThanOrEqual(40)
    for (const s of segs) expect(HEX.test(s.color ?? '')).toBe(true)
  }
  const all = new Set<string>()
  for (let k = 0; k < 400; k++) for (const s of shimmer(text, frameAt(k))) all.add(s.color ?? '')
  expect(all.size).toBeLessThanOrEqual(64)
  expect(all.size).toBeGreaterThan(40)
})

test('shimmer merges neighbours of the same colour', () => {
  const segs = shimmer('aaaaaaaa', 0, { spread: 0 })
  expect(segs).toHaveLength(1)
  expect(segs[0]?.text).toBe('aaaaaaaa')
  const wide = shimmer('abcdefgh', 0, { spread: 45 })
  expect(wide.length).toBeGreaterThan(1)
  for (let i = 1; i < wide.length; i++) {
    expect(wide[i]?.color === wide[i - 1]?.color).toBe(false)
  }
})

test('shimmer is deterministic and moves every legacy frame', () => {
  const text = 'Working on it'
  expect(shimmer(text, 7)).toEqual(shimmer(text, 7))
  for (let f = -3; f < 20; f++) {
    expect(JSON.stringify(shimmer(text, f)) === JSON.stringify(shimmer(text, f + 1))).toBe(false)
  }
})

test('shimmer options are sanitized', () => {
  const segs = shimmer('abc', 1, { speed: Number.NaN, spread: -5, s: 9, l: Infinity })
  expect(joined(segs)).toBe('abc')
  for (const s of segs) expect(HEX.test(s.color ?? '')).toBe(true)
  expect(shimmer('abc', 1, { s: 0 }).length).toBeGreaterThan(0)
})

test('shimmer colour of any fixed cell changes by a small bound per 30 fps frame', () => {
  const text = 'y'.repeat(40)
  let prev = cellColors(shimmer(text, 0))
  const changed = new Set<number>()
  for (let k = 1; k <= 160; k++) {
    const cur = cellColors(shimmer(text, frameAt(k)))
    expect(maxCellDelta(prev, cur)).toBeLessThanOrEqual(40)
    cur.forEach((c, i) => {
      if (c !== prev[i]) changed.add(i)
    })
    prev = cur
  }
  // it really moves: every cell changed colour at some point
  expect(changed.size).toBe(40)
})

test('shimmer is periodic in hue and accepts fractional frames', () => {
  const text = 'Working on it'
  // default speed is 30 deg per frame, so a full turn takes 12 frames
  for (const f of [0, 1, 5, -3]) expect(shimmer(text, f + 12)).toEqual(shimmer(text, f))
  for (const f of [0.1, 0.5, 2.718, -0.25, 1e6 + 0.5]) {
    const segs = shimmer(text, f)
    expect(joined(segs)).toBe(text)
    for (const s of segs) expect(HEX.test(s.color ?? '')).toBe(true)
  }
  expect(JSON.stringify(shimmer(text, 0)) === JSON.stringify(shimmer(text, 0.5))).toBe(false)
})

test('gradientBar cell counts always total the width', () => {
  for (const w of [0, 1, 2, 10, 33]) {
    for (const filled of [-5, 0, 1, w / 2, w, w + 7]) {
      const bar = gradientBar(filled, w, 3)
      expect(joined(bar.fill).length + bar.empty.text.length).toBe(w)
    }
  }
})

test('gradientBar uses the right glyphs and clamps', () => {
  const bar = gradientBar(4, 10, 0)
  expect(joined(bar.fill)).toBe('████')
  expect(bar.empty.text).toBe('░░░░░░')
  expect(bar.empty.color).toBe(PALETTE.faint)
  expect(joined(gradientBar(99, 5, 0).fill)).toBe('█████')
  expect(gradientBar(99, 5, 0).empty.text).toBe('')
  expect(gradientBar(-3, 5, 0).fill).toEqual([])
  expect(gradientBar(-3, 5, 0).empty.text).toBe('░░░░░')
})

test('gradientBar survives edge widths and bad numbers', () => {
  expect(gradientBar(1, 0, 0)).toEqual({ fill: [], empty: { text: '', color: PALETTE.faint } })
  expect(joined(gradientBar(1, 1, 0).fill)).toBe('█')
  expect(gradientBar(Number.NaN, 4, 0).empty.text).toBe('░░░░')
  expect(gradientBar(2, Number.NaN, 0).fill).toEqual([])
  expect(gradientBar(2, -4, 0).empty.text).toBe('')
  for (const f of FRAMES) {
    for (const s of gradientBar(20, 30, f).fill) expect(HEX.test(s.color ?? '')).toBe(true)
  }
})

test('gradientBar animates and is deterministic', () => {
  expect(gradientBar(12, 20, 5)).toEqual(gradientBar(12, 20, 5))
  for (let f = 0; f < 12; f++) {
    expect(JSON.stringify(gradientBar(12, 20, f).fill) === JSON.stringify(gradientBar(12, 20, f + 1).fill)).toBe(false)
  }
  expect(gradientBar(12, 20, 5).fill.length).toBeLessThanOrEqual(12)
})

test('gradientBar cell colours change by a small bound per 30 fps frame, wraps included', () => {
  for (const [n, w] of [[10, 20], [30, 50], [0, 5], [1, 1]] as const) {
    let prev = cellColors(gradientBar(n, w, 0).fill)
    for (let k = 1; k <= 200; k++) {
      const cur = cellColors(gradientBar(n, w, frameAt(k)).fill)
      expect(cur.length).toBe(n)
      expect(maxCellDelta(prev, cur)).toBeLessThanOrEqual(40)
      prev = cur
    }
  }
})

test('gradientBar crest glides along the filled part', () => {
  // the crest is on cell 2 * f - 3.5 (a cosine bump 7 cells wide)
  const crestCell = (f: number): number => {
    const lum = cellColors(gradientBar(40, 40, f).fill).map(brightness)

    return lum.indexOf(Math.max(...lum))
  }
  const at = crestCell(10)
  expect(at).toBeGreaterThanOrEqual(14)
  expect(at).toBeLessThanOrEqual(19)
  expect(crestCell(12)).toBeGreaterThan(at)
  expect(crestCell(14)).toBeGreaterThan(crestCell(12))
})

test('gradientBar hue drifts continuously and the filled part keeps its length', () => {
  for (const f of [0, 0.1, 0.37, 1.5, 99.99, -4.2, 1e7]) {
    const bar = gradientBar(17, 31, f)
    expect(joined(bar.fill)).toBe('█'.repeat(17))
    expect(bar.empty.text).toBe('░'.repeat(14))
    for (const s of bar.fill) expect(HEX.test(s.color ?? '')).toBe(true)
  }
  expect(JSON.stringify(gradientBar(17, 31, 0).fill) === JSON.stringify(gradientBar(17, 31, 0.4).fill)).toBe(false)
})

test('sweepLine always totals exactly width characters', () => {
  for (const w of [0, 1, 2, 7, 8, 9, 24, 60]) {
    for (const f of [-9, 0, 0.37, 1, 17, 1000]) {
      for (const active of [false, true]) {
        const segs = sweepLine(w, f, active)
        expect(joined(segs).length).toBe(w)
        expect(joined(segs)).toBe('─'.repeat(w))
        for (const s of segs) expect(HEX.test(s.color ?? '')).toBe(true)
      }
    }
  }
})

test('sweepLine idle is one dim segment and does not move', () => {
  expect(sweepLine(30, 0, false)).toHaveLength(1)
  expect(sweepLine(30, 0, false)).toEqual(sweepLine(30, 9, false))
  expect(sweepLine(0, 0, true)).toEqual([])
  expect(sweepLine(Number.NaN, 0, true)).toEqual([])
})

test('sweepLine active highlights a moving window', () => {
  const a = sweepLine(40, 4, true)
  expect(a.length).toBeGreaterThan(1)
  expect(a.length).toBeLessThanOrEqual(11)
  expect(sweepLine(40, 4, true)).toEqual(a)
  for (let f = 0; f < 15; f++) {
    expect(JSON.stringify(sweepLine(40, f, true)) === JSON.stringify(sweepLine(40, f + 1, true))).toBe(false)
  }
  expect(JSON.stringify(a) === JSON.stringify(sweepLine(40, 4, false))).toBe(false)
})

test('sweepLine colour of any fixed cell changes smoothly per 30 fps frame', () => {
  let prev = cellColors(sweepLine(60, 0, true))
  for (let k = 1; k <= 200; k++) {
    const cur = cellColors(sweepLine(60, frameAt(k), true))
    expect(cur.length).toBe(60)
    expect(maxCellDelta(prev, cur)).toBeLessThanOrEqual(48)
    prev = cur
  }
})

test('sweepLine highlight centre of mass moves less than one cell per frame', () => {
  const w = 60
  const baseSum = brightness(cellColors(sweepLine(w, 0, false))[0] ?? '#000000')
  const com = (f: number): number | null => {
    let sum = 0
    let wsum = 0
    cellColors(sweepLine(w, f, true)).forEach((c, i) => {
      const weight = Math.max(0, brightness(c) - baseSum)
      sum += weight * i
      wsum += weight
    })

    return wsum === 0 ? null : sum / wsum
  }
  let prev: number | null = null
  let measured = 0
  let travelled = 0
  for (let k = 0; k <= 240; k++) {
    const cur = com(frameAt(k))
    // only judge frames where the whole window is on the line (no clipping at the ends)
    const inside = cur !== null && cur > 6 && cur < w - 7
    if (inside && prev !== null && cur !== null) {
      const step = cur - prev
      expect(Math.abs(step)).toBeLessThan(1)
      travelled += step
      measured++
    }
    prev = inside ? cur : null
  }
  expect(measured).toBeGreaterThan(40)
  // forward motion: about 0.5 cell per frame
  expect(travelled / measured).toBeGreaterThan(0.3)
  expect(travelled / measured).toBeLessThan(0.7)
})

test('sweepLine highlight is about nine cells wide and glides sub-cell', () => {
  const w = 60
  const base = cellColors(sweepLine(w, 0, false))[0] ?? ''
  const litCells = (f: number): number[] =>
    cellColors(sweepLine(w, f, true))
      .map((c, i) => (c === base ? -1 : i))
      .filter(i => i >= 0)
  for (const f of [4, 5, 5.1, 5.2, 6.3]) {
    const lit = litCells(f)
    expect(lit.length).toBeGreaterThanOrEqual(8)
    expect(lit.length).toBeLessThanOrEqual(10)
  }
  // 0.1 of a frame is 0.3 cell: the picture changes although the lit cells may stay the same
  expect(JSON.stringify(sweepLine(w, 5, true)) === JSON.stringify(sweepLine(w, 5.1, true))).toBe(false)
})

test('sweepLine wraps with the highlight fully off the line (no visible jump)', () => {
  const w = 40
  const idle = cellColors(sweepLine(w, 0, false))
  // the head sits at -4.5 whenever 3 * f is a multiple of w + 9
  const period = (w + 9) / 3
  for (const k of [0, 1, 2, 5]) {
    expect(cellColors(sweepLine(w, k * period, true))).toEqual(idle)
  }
  // just before and after the wrap the line is nearly dark and changes by little
  const before = cellColors(sweepLine(w, period - 0.02, true))
  const after = cellColors(sweepLine(w, period + 0.02, true))
  expect(maxCellDelta(before, after)).toBeLessThanOrEqual(24)
})

test('spinner cycles through ten distinct one-cell glyphs, one per half legacy frame', () => {
  const seen = new Set<string>()
  for (let k = 0; k < 10; k++) {
    expect(spinner(k / 2).length).toBe(1)
    seen.add(spinner(k / 2))
  }
  expect(seen.size).toBe(10)
  expect(spinner(5)).toBe(spinner(0))
  expect(spinner(-0.5)).toBe(spinner(4.5))
  expect(spinner(0.49)).toBe(spinner(0))
  expect(spinner(0.5) === spinner(0)).toBe(false)
  expect(spinner(0.5)).toBe(spinner(0.99))
  expect(spinner(Number.NaN)).toBe(spinner(0))
  expect(spinner(Infinity)).toBe(spinner(0))
  expect(spinner(1e300).length).toBe(1)
})

test('spinner advances two glyphs per animation unit of real frames', () => {
  const run = Array.from({ length: 31 }, (_, k) => spinner(frameAt(k)))
  let changes = 0
  for (let k = 1; k < run.length; k++) if (run[k] !== run[k - 1]) changes++
  // 30 frames advance the clock by 30 * ANIM_STEP, two glyphs per unit (10 per second at SPEED 1)
  const expected = 30 * ANIM_STEP * 2
  expect(changes).toBeGreaterThanOrEqual(Math.floor(expected) - 1)
  expect(changes).toBeLessThanOrEqual(Math.ceil(expected) + 1)
  for (const g of run) expect(g.length).toBe(1)
})

test('pulse breathes between dim and full brightness', () => {
  const samples = Array.from({ length: 8 }, (_, f) => pulse(f, '#60a5fa'))
  for (const c of samples) expect(HEX.test(c)).toBe(true)
  expect(new Set(samples).size).toBeGreaterThan(3)
  expect(pulse(3, '#60a5fa')).toBe(pulse(11, '#60a5fa'))
  expect(pulse(-5, '#60a5fa')).toBe(pulse(3, '#60a5fa'))
  expect(pulse(2, '#60a5fa', 8)).toBe('#60a5fa')
  expect(pulse(0, '#ffffff', 4) === pulse(1, '#ffffff', 4)).toBe(false)
})

test('pulse is smooth between frames', () => {
  let prev = pulse(0, '#60a5fa')
  for (let k = 1; k <= 120; k++) {
    const cur = pulse(frameAt(k), '#60a5fa')
    expect(delta(prev, cur)).toBeLessThanOrEqual(12)
    prev = cur
  }
  expect(HEX.test(pulse(0.123, '#60a5fa'))).toBe(true)
})

test('pulse tolerates bad colours and periods', () => {
  expect(HEX.test(pulse(1, 'red'))).toBe(true)
  expect(HEX.test(pulse(1, ''))).toBe(true)
  expect(HEX.test(pulse(1, '#abc'))).toBe(true)
  expect(HEX.test(pulse(1, '#FFAA00'))).toBe(true)
  expect(HEX.test(pulse(1, '#fff', 0))).toBe(true)
  expect(HEX.test(pulse(1, '#fff', Number.NaN))).toBe(true)
  expect(HEX.test(pulse(1, '#fff', -3))).toBe(true)
  expect(HEX.test(pulse(Infinity, '#fff'))).toBe(true)
})

test('flash fades to muted when time runs out', () => {
  for (const f of FRAMES) {
    expect(flash(f, 'done', 0)).toBe(PALETTE.muted)
    expect(flash(f, 'fail', 0)).toBe(PALETTE.muted)
    expect(flash(f, 'done', -50)).toBe(PALETTE.muted)
  }
})

test('flash is vivid at full strength and distinct per kind', () => {
  for (const f of FRAMES) {
    for (const kind of ['done', 'fail'] as const) {
      for (const ms of [0, 1, 400, 1500, 3000, 99999, Number.NaN, Infinity]) {
        expect(HEX.test(flash(f, kind, ms))).toBe(true)
      }
    }
  }
  expect(flash(0, 'done', 3000) === flash(0, 'fail', 3000)).toBe(false)
  expect(flash(0, 'done', 3000) === PALETTE.muted).toBe(false)
  expect(flash(2, 'fail', 3000) === PALETTE.muted).toBe(false)
  expect(flash(4, 'done', 99999)).toBe(flash(4, 'done', 3000))
  expect(flash(4, 'done', 1500) === flash(4, 'done', 3000)).toBe(false)
  expect(flash(4, 'done', 1500) === PALETTE.muted).toBe(false)
})

test('flash animates while active', () => {
  expect(flash(0, 'fail', 3000) === flash(1, 'fail', 3000)).toBe(false)
  expect(flash(0, 'done', 3000) === flash(1, 'done', 3000)).toBe(false)
  expect(flash(3, 'done', 2000)).toBe(flash(3, 'done', 2000))
})

test('flash is smooth between frames and pulses between two tones for fail', () => {
  for (const kind of ['done', 'fail'] as const) {
    let prev = flash(0, kind, 3000)
    const seen = new Set<string>()
    for (let k = 1; k <= 120; k++) {
      const cur = flash(frameAt(k), kind, 3000)
      expect(HEX.test(cur)).toBe(true)
      expect(delta(prev, cur)).toBeLessThanOrEqual(30)
      seen.add(cur)
      prev = cur
    }
    // a visible range of colours, not a two-tone toggle
    expect(seen.size).toBeGreaterThan(12)
  }
  expect(flash(0.25, 'fail', 3000) === flash(0, 'fail', 3000)).toBe(false)
  expect(flash(0.25, 'fail', 3000) === flash(1, 'fail', 3000)).toBe(false)
  // fail pulses with a period of two legacy frames
  expect(flash(3, 'fail', 3000)).toBe(flash(1, 'fail', 3000))
  expect(flash(2, 'fail', 3000)).toBe(flash(0, 'fail', 3000))
})

test('flash fades smoothly towards muted as time runs out', () => {
  for (const kind of ['done', 'fail'] as const) {
    for (const f of [0, 0.6, 3.3]) {
      let prev = Infinity
      for (let ms = 3000; ms >= 0; ms -= 150) {
        const dist = delta(flash(f, kind, ms), PALETTE.muted)
        expect(dist).toBeLessThanOrEqual(prev)
        prev = dist
      }
      expect(prev).toBe(0)
    }
  }
})

test('every helper survives huge, negative and fractional frames', () => {
  for (const f of [-1e9, -0.3, 0.001, 123456.789, 1e15, 1e300, Number.NaN, Infinity, -Infinity]) {
    for (const w of [0, 1, 2, 9, 60]) {
      const line = sweepLine(w, f, true)
      expect(joined(line)).toBe('─'.repeat(w))
      for (const s of line) expect(HEX.test(s.color ?? '')).toBe(true)
      const bar = gradientBar(w, w, f)
      expect(joined(bar.fill).length).toBe(w)
      for (const s of bar.fill) expect(HEX.test(s.color ?? '')).toBe(true)
    }
    for (const s of shimmer('hello world', f)) expect(HEX.test(s.color ?? '')).toBe(true)
    expect(HEX.test(flash(f, 'done', 2000))).toBe(true)
    expect(HEX.test(flash(f, 'fail', 2000))).toBe(true)
    expect(HEX.test(pulse(f, '#60a5fa'))).toBe(true)
    expect(spinner(f).length).toBe(1)
  }
})

test('a representative animated frame stays under about 700 distinct colours', { timeoutMs: 60_000 }, () => {
  const frameColors = (f: number): Set<string> => {
    const colors = new Set<string>(Object.values(PALETTE))
    const add = (segs: Seg[]): void => {
      for (const s of segs) colors.add(s.color ?? '')
    }
    // 8 animated rows of a 60-column pane
    add(shimmer('Key findings so far in this run', f))
    add(shimmer('Reading the project files now', f + 1.5, { speed: 24, spread: 7 }))
    add(shimmer('Planning the next step quickly', f * 2))
    add(gradientBar(34, 56, f).fill)
    add(gradientBar(12, 56, f * 1.3).fill)
    add(sweepLine(60, f, true))
    add(sweepLine(60, f + 3.3, true))
    add(sweepLine(60, f + 8.1, true))
    colors.add(pulse(f, PALETTE.info))
    colors.add(flash(f, 'done', 2500))
    colors.add(statusColor('running'))

    return colors
  }
  let worst = 0
  for (let k = 0; k < 400; k++) {
    const colors = frameColors(frameAt(k) * 1.7)
    for (const c of colors) expect(HEX.test(c)).toBe(true)
    worst = Math.max(worst, colors.size)
  }
  expect(worst).toBeLessThan(700)
  expect(worst).toBeGreaterThan(20)
})

test('statusColor maps every known status and falls back to muted', () => {
  expect(statusColor('running')).toBe(PALETTE.info)
  expect(statusColor('waiting')).toBe(PALETTE.warn)
  expect(statusColor('completed')).toBe(PALETTE.ok)
  expect(statusColor('failed')).toBe(PALETTE.bad)
  expect(statusColor('killed')).toBe(PALETTE.bad)
  expect(statusColor('pending')).toBe(PALETTE.muted)
  expect(statusColor('idle')).toBe(PALETTE.muted)
  expect(statusColor('banana')).toBe(PALETTE.muted)
  expect(statusColor('')).toBe(PALETTE.muted)
  expect(statusColor(' Running ')).toBe(PALETTE.info)
  expect(statusColor(undefined as unknown as string)).toBe(PALETTE.muted)
})
