// Pure visual effects for the pane: colours and glyph runs only. No `$`, no
// state, no clock; every function maps (frame, inputs) to the same output.
// Colours are lowercase '#rrggbb' strings, tuned for a pure black background.

export const BLACK = '#000000'

/** Legacy (v2) animation clock in frames per second. Motion speeds are tuned in these units. */
export const FPS = 5

/** Real time per animation beat; a painted frame spans two or more (see pace.ts). */
export const FRAME_MS = 33

/** How fast every animation runs relative to its designed speed (1 = as designed). */
export const SPEED = 0.75

/** Legacy 5 fps frames that pass per 33 ms beat, times SPEED: the frame counter advances by this much. */
export const ANIM_STEP = ((5 * FRAME_MS) / 1000) * SPEED

export const PALETTE = {
  text: '#e6e6e6',
  muted: '#8a8f98',
  faint: '#4b5058',
  ok: '#4ade80',
  warn: '#fbbf24',
  bad: '#f87171',
  info: '#60a5fa',
  accent: '#c084fc',
}

export type Seg = { text: string; color?: string; bold?: boolean; dim?: boolean }

const HUE_STEPS = 64
const HUE_STEP_DEG = 360 / HUE_STEPS
const MAX_WIDTH = 2000
const FLASH_MS = 3000
const LINE_BASE = '#2d3138'
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

const finite = (n: number, fallback: number): number =>
  Number.isFinite(n) ? n : fallback

const clamp = (n: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, finite(n, lo)))

const mod = (n: number, m: number): number => ((n % m) + m) % m

const hex2 = (n: number): string =>
  Math.round(clamp(n, 0, 255))
    .toString(16)
    .padStart(2, '0')

const rgbHex = (r: number, g: number, b: number): string =>
  `#${hex2(r)}${hex2(g)}${hex2(b)}`

const parseHex = (color: string, fallback: string): [number, number, number] => {
  const m = /^#([0-9a-fA-F]{6})$/.exec(typeof color === 'string' ? color : '')
  const src = m?.[1] ?? fallback.slice(1)
  const v = parseInt(src, 16)

  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

/** Linear blend of two hex colours; t = 0 gives `a`, t = 1 gives `b`. */
const mix = (a: string, b: string, t: number): string => {
  const k = clamp(t, 0, 1)
  const [ar, ag, ab] = parseHex(a, PALETTE.text)
  const [br, bg, bb] = parseHex(b, PALETTE.text)

  return rgbHex(ar + (br - ar) * k, ag + (bg - ag) * k, ab + (bb - ab) * k)
}

/** '#rrggbb' from hue in degrees (any real), saturation and lightness 0..1. */
export const hsl = (h: number, s: number, l: number): string => {
  const hue = mod(finite(h, 0), 360)
  const sat = clamp(s, 0, 1)
  const lig = clamp(l, 0, 1)
  const c = (1 - Math.abs(2 * lig - 1)) * sat
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = lig - c / 2
  const sector = Math.min(5, Math.floor(hue / 60))
  const [r, g, b] =
    sector === 0
      ? [c, x, 0]
      : sector === 1
        ? [x, c, 0]
        : sector === 2
          ? [0, c, x]
          : sector === 3
            ? [0, x, c]
            : sector === 4
              ? [x, 0, c]
              : [c, 0, x]

  return rgbHex((r + m) * 255, (g + m) * 255, (b + m) * 255)
}

const hueCache = new Map<number, string>()

/**
 * hsl() at a snapped hue, remembered: every frame asks for the same few hundred
 * colours again, thousands of times a second.
 */
const hueColor = (h: number, s: number, l: number): string => {
  const step = Math.round(mod(finite(h, 0), 360) / HUE_STEP_DEG) % HUE_STEPS
  const key = step + HUE_STEPS * (Math.round(s * 1000) + 1001 * Math.round(l * 100_000))
  let color = hueCache.get(key)
  if (color === undefined) {
    if (hueCache.size > 4096) hueCache.clear()
    color = hsl(step * HUE_STEP_DEG, s, l)
    hueCache.set(key, color)
  }

  return color
}

const SWEEP_LEVELS = 32
const sweepCache = new Map<number, string>()

/** The separator's base colour blended toward a snapped hue, remembered (64 hues, 32 levels). */
const sweepColor = (h: number, t: number): string => {
  const step = Math.round(mod(finite(h, 0), 360) / HUE_STEP_DEG) % HUE_STEPS
  const key = step * (SWEEP_LEVELS + 1) + Math.round(t * SWEEP_LEVELS)
  let color = sweepCache.get(key)
  if (color === undefined) {
    color = mix(LINE_BASE, hueColor(h, 0.9, 0.66), t)
    sweepCache.set(key, color)
  }

  return color
}

/** Cosine window: 1 at distance 0 falling smoothly to 0 at `half` and beyond. */
const bump = (distance: number, half: number): number => {
  const d = Math.abs(finite(distance, half))

  return d >= half ? 0 : 0.5 + 0.5 * Math.cos((d / half) * Math.PI)
}

/** Snap 0..1 to `levels` steps so smooth intensities stay a bounded set of colours. */
const snap = (t: number, levels: number): number => Math.round(clamp(t, 0, 1) * levels) / levels

/** Rainbow colour at a position (offset, in degrees), drifting with the frame. */
export const spectrum = (frame: number, offset: number): string =>
  hsl(finite(offset, 0) - finite(frame, 0) * 30, 0.85, 0.65)

const pushSeg = (out: Seg[], text: string, color: string): void => {
  const last = out[out.length - 1]
  if (last && last.color === color) last.text += text
  else out.push({ text, color })
}

/**
 * Per-character spectrum sweep travelling left to right. The hue is a continuous
 * function of (index, frame), snapped to 64 steps only to bound distinct colours;
 * equal neighbours merge. Joining the segs' text returns the input exactly.
 */
export const shimmer = (
  text: string,
  frame: number,
  opts?: { speed?: number; spread?: number; s?: number; l?: number },
): Seg[] => {
  const speed = finite(opts?.speed ?? 30, 30)
  const spread = clamp(opts?.spread ?? 9, 0, 45)
  const s = clamp(opts?.s ?? 0.85, 0, 1)
  const l = clamp(opts?.l ?? 0.65, 0, 1)
  const f = finite(frame, 0)
  const out: Seg[] = []
  const chars = Array.from(typeof text === 'string' ? text : '')
  for (let i = 0; i < chars.length; i++) {
    pushSeg(out, chars[i] ?? '', hueColor(i * spread - f * speed, s, l))
  }

  return out
}

/**
 * A bar of `width` cells, `filled` of them (clamped) drawn as full blocks with a
 * continuously drifting hue gradient and a smooth brightness bump (the crest)
 * gliding left to right over the filled part; the rest are light shade cells in
 * the faint colour.
 */
export const gradientBar = (
  filled: number,
  width: number,
  frame: number,
): { fill: Seg[]; empty: Seg } => {
  const w = Math.floor(clamp(width, 0, MAX_WIDTH))
  const n = Math.floor(clamp(Math.round(finite(filled, 0)), 0, w))
  const f = finite(frame, 0)
  const half = 3.5
  const crest = mod(f * 2, n + 2 * half) - half
  const perCell = 360 / Math.max(w, 12)
  const fill: Seg[] = []
  for (let i = 0; i < n; i++) {
    const lig = 0.58 + 0.18 * snap(bump(i - crest, half), 12)
    pushSeg(fill, '█', hueColor(i * perCell - f * 15, 0.8, lig))
  }

  return { fill, empty: { text: '░'.repeat(w - n), color: PALETTE.faint } }
}

/**
 * Separator of `width` box-drawing dashes. Idle is one dim colour; active adds a
 * bright spectrum highlight about 9 cells wide gliding along it: the head is a
 * float and each cell's intensity follows a cosine window of its distance to
 * the head, so the highlight moves sub-cell. It is fully off-screen when the
 * sweep wraps around.
 */
export const sweepLine = (
  width: number,
  frame: number,
  active: boolean,
): Seg[] => {
  const w = Math.floor(clamp(width, 0, MAX_WIDTH))
  if (w === 0) return []
  if (!active) return [{ text: '─'.repeat(w), color: LINE_BASE }]

  const half = 4.5
  const f = finite(frame, 0)
  const head = mod(f * 3, w + 2 * half) - half
  const out: Seg[] = []
  for (let i = 0; i < w; i++) {
    const t = snap(bump(i - head, half), SWEEP_LEVELS)
    if (t === 0) {
      pushSeg(out, '─', LINE_BASE)
      continue
    }
    pushSeg(out, '─', sweepColor(i * 12 - f * 30, t))
  }

  return out
}

/** Braille spinner, ten glyphs one cell wide, one glyph per 0.5 legacy frames (10 per second). */
export const spinner = (frame: number): string =>
  SPINNER[mod(Math.floor(finite(frame, 0) * 2), SPINNER.length)] ?? '⠋'

/** The colour breathing between about 45% and 100% brightness. */
export const pulse = (frame: number, color: string, period = 8): string => {
  const p = Math.max(2, finite(period, 8))
  const wave = 0.5 + 0.5 * Math.sin((mod(finite(frame, 0), p) / p) * Math.PI * 2)

  return mix(BLACK, rgbHex(...parseHex(color, PALETTE.text)), 0.45 + 0.55 * wave)
}

/**
 * Celebration (smoothly drifting green-gold) or alarm (red pulsing smoothly
 * between two tones), fading to the muted colour as `remainingMs` runs down to 0 (full strength from 3000 ms and up).
 */
export const flash = (
  frame: number,
  kind: 'done' | 'fail',
  remainingMs: number,
): string => {
  const f = finite(frame, 0)
  const life = clamp(finite(remainingMs, 0) / FLASH_MS, 0, 1)
  const live =
    kind === 'fail'
      ? mix('#ff3b3b', '#ffb4b4', 0.7 * (0.5 - 0.5 * Math.cos(f * Math.PI)))
      : hsl(50 + 90 * (0.5 + 0.5 * Math.sin(f * 1.3)), 0.9, 0.62)

  return mix(PALETTE.muted, live, Math.sqrt(life))
}

/** Colour for a task or agent status; unknown statuses read as muted. */
export const statusColor = (status: string): string => {
  switch (typeof status === 'string' ? status.trim().toLowerCase() : '') {
    case 'running':
      return PALETTE.info
    case 'waiting':
      return PALETTE.warn
    case 'completed':
      return PALETTE.ok
    case 'failed':
    case 'killed':
      return PALETTE.bad
    case 'pending':
    case 'idle':
    default:
      return PALETTE.muted
  }
}
