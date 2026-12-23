// Pure text-to-cell-grid encoder for the pane's Raster element. No `$`, no
// state, no clock. Every pane character, text included, is a cell of
// [codePoint, foreground, background] little-endian u32 words, packed as
// standard padded base64 (see RasterProps in the API types).

import { BLACK, PALETTE } from './fx'
import type { Seg } from './fx'

/** The Raster API takes 1..512 columns and 1..256 rows. */
const MAX_COLUMNS = 512
const MAX_ROWS = 256

/** The terminal palette holds 1024 colour pairs; stay under it. */
const MAX_PAIRS = 1000

const SPACE = 32
const DIM_KEEP = 0.55 // dim: blend 45% toward black
const BOLD_GAIN = 1.12 // bold: brighten by about 12%

const HEX6 = /^#([0-9a-fA-F]{6})$/

/** Parsed colours; -1 for one that is not '#rrggbb'. */
const colorCache = new Map<string, number>()

const parseColor = (color: string | undefined, fallback: number): number => {
  if (typeof color !== 'string') return fallback

  let rgb = colorCache.get(color)
  if (rgb === undefined) {
    const m = HEX6.exec(color)
    rgb = m?.[1] ? parseInt(m[1], 16) : -1
    if (colorCache.size > 4096) colorCache.clear()
    colorCache.set(color, rgb)
  }

  return rgb < 0 ? fallback : rgb
}

const FALLBACK_FG = parseColor(PALETTE.text, 0xe6e6e6)
const BG = parseColor(BLACK, 0)

const clamp255 = (n: number): number => (n > 255 ? 255 : n < 0 ? 0 : Math.round(n))

const scale = (rgb: number, k: number): number =>
  (clamp255(((rgb >> 16) & 255) * k) << 16) |
  (clamp255(((rgb >> 8) & 255) * k) << 8) |
  clamp255((rgb & 255) * k)

const styled = (rgb: number, bold: boolean, dim: boolean): number => {
  let out = rgb

  if (dim) out = scale(out, DIM_KEEP)
  if (bold) out = scale(out, BOLD_GAIN)

  return out
}

// ---- character safety -----------------------------------------------------

type Matcher = RegExp | null

const unicodeRe = (src: string): Matcher => {
  try {
    return new RegExp(src, 'u')
  } catch {
    return null
  }
}

// Property escapes are used only on the slow path (non ASCII), cached per code
// point. If the sandbox lacks them the range fallbacks below still apply.
const RE_SPACE = unicodeRe('^[\\p{Zs}\\p{Zl}\\p{Zp}]$')
const RE_DROP = unicodeRe('^[\\p{M}\\p{Cf}]$')
const RE_BAD = unicodeRe('^[\\p{Co}\\p{Cn}\\p{Cs}]$')

const inRanges = (cp: number, ranges: readonly number[]): boolean => {
  for (let i = 0; i < ranges.length; i += 2) {
    if (cp >= (ranges[i] ?? 0) && cp <= (ranges[i + 1] ?? -1)) return true
  }

  return false
}

/** East Asian wide / fullwidth and BMP emoji-presentation characters. */
const WIDE = [
  0x1100, 0x115f, 0x231a, 0x231b, 0x2329, 0x232a, 0x23e9, 0x23ec, 0x23f0, 0x23f0, 0x23f3, 0x23f3,
  0x25fd, 0x25fe, 0x2614, 0x2615, 0x2648, 0x2653, 0x267f, 0x267f, 0x2693, 0x2693, 0x26a1, 0x26a1,
  0x26aa, 0x26ab, 0x26bd, 0x26be, 0x26c4, 0x26c5, 0x26ce, 0x26ce, 0x26d4, 0x26d4, 0x26ea, 0x26ea,
  0x26f2, 0x26f3, 0x26f5, 0x26f5, 0x26fa, 0x26fa, 0x26fd, 0x26fd, 0x2705, 0x2705, 0x270a, 0x270b,
  0x2728, 0x2728, 0x274c, 0x274c, 0x274e, 0x274e, 0x2753, 0x2755, 0x2757, 0x2757, 0x2795, 0x2797,
  0x27b0, 0x27b0, 0x27bf, 0x27bf, 0x2b1b, 0x2b1c, 0x2b50, 0x2b50, 0x2b55, 0x2b55, 0x2e80, 0x303e,
  0x3041, 0x33ff, 0x3400, 0x4dbf, 0x4e00, 0xa4cf, 0xa960, 0xa97f, 0xac00, 0xd7a3, 0xf900, 0xfaff,
  0xfe10, 0xfe19, 0xfe30, 0xfe6f, 0xff00, 0xff60, 0xffe0, 0xffe6,
]

/** Zero-width fallbacks: combining marks, joiners, selectors, jamo medials. */
const ZERO = [
  0x00ad, 0x00ad, 0x0300, 0x036f, 0x0483, 0x0489, 0x0591, 0x05bd, 0x0610, 0x061a, 0x064b, 0x065f,
  0x1160, 0x11ff, 0x1ab0, 0x1aff, 0x1dc0, 0x1dff, 0x200b, 0x200f, 0x202a, 0x202e, 0x2060, 0x206f,
  0x20d0, 0x20ff, 0xfe00, 0xfe0f, 0xfe20, 0xfe2f, 0xfeff, 0xfeff, 0xfff9, 0xfffb,
]

const classCache = new Map<number, number>()

/** Slow path for non-ASCII: the safe code, or -1 when the character is dropped. */
const classify = (cp: number): number => {
  const hit = classCache.get(cp)

  if (hit !== undefined) return hit

  const out = classifyUncached(cp)

  if (classCache.size > 4096) classCache.clear()
  classCache.set(cp, out)

  return out
}

const classifyUncached = (cp: number): number => {
  if (cp < SPACE || (cp >= 0x7f && cp <= 0x9f)) return SPACE
  if (cp >= 0xd800 && cp <= 0xdfff) return 63
  if (cp > 0xffff || cp < 0) return 63
  if (cp === 0xfffe || cp === 0xffff || (cp >= 0xfdd0 && cp <= 0xfdef)) return 63

  const str = String.fromCharCode(cp)

  if (cp === 0xa0 || cp === 0x2028 || cp === 0x2029 || (RE_SPACE ? RE_SPACE.test(str) : false)) {
    return SPACE
  }
  if (cp >= 0x2000 && cp <= 0x200a) return SPACE
  if (cp === 0x1680 || cp === 0x202f || cp === 0x205f || cp === 0x3000) return SPACE
  if (inRanges(cp, WIDE)) return 63
  if (inRanges(cp, ZERO) || (RE_DROP ? RE_DROP.test(str) : false)) return -1
  if (cp >= 0xe000 && cp <= 0xf8ff) return 63
  if (RE_BAD ? RE_BAD.test(str) : false) return 63

  return cp
}

/** The safe code for a code point: ASCII fast path, then the cached classifier. */
const safeCode = (cp: number): number => (cp >= SPACE && cp < 0x7f ? cp : classify(cp))

/**
 * One printable width-1 BMP character for the first character of `ch` that
 * survives: wide, astral, unprintable and lone surrogates become '?',
 * whitespace and control characters become a space, combining marks and
 * zero-width characters are skipped (and give a space when nothing is left).
 */
export function safeChar(ch: string): string {
  if (typeof ch !== 'string') return ' '

  for (let i = 0; i < ch.length; ) {
    const cp = ch.codePointAt(i) ?? SPACE

    i += cp > 0xffff ? 2 : 1

    const code = safeCode(cp)

    if (code >= 0) return String.fromCharCode(code)
  }

  return ' '
}

// ---- base64 ---------------------------------------------------------------

type B64Bytes = { toBase64?: () => string }
type B64Ctor = { fromBase64?: (s: string) => Uint8Array }

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const encodeFallback = (bytes: Uint8Array): string => {
  const parts: string[] = []
  const n = bytes.length

  for (let i = 0; i < n; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1] ?? 0
    const c = bytes[i + 2] ?? 0
    const v = (a << 16) | (b << 8) | c

    parts.push(
      (B64[(v >> 18) & 63] ?? '') +
        (B64[(v >> 12) & 63] ?? '') +
        (i + 1 < n ? (B64[(v >> 6) & 63] ?? '') : '=') +
        (i + 2 < n ? (B64[v & 63] ?? '') : '='),
    )
  }

  return parts.join('')
}

const encode = (bytes: Uint8Array): string => {
  const native = (bytes as unknown as B64Bytes).toBase64

  return typeof native === 'function' ? native.call(bytes) : encodeFallback(bytes)
}

const decodeFallback = (text: string): Uint8Array => {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let acc = 0
  let bits = 0
  let at = 0

  for (let i = 0; i < clean.length; i++) {
    acc = (acc << 6) | B64.indexOf(clean[i] ?? 'A')
    bits += 6
    if (bits >= 8) {
      bits -= 8
      if (at < out.length) out[at++] = (acc >> bits) & 255
    }
  }

  return out
}

const decode = (text: string): Uint8Array => {
  const native = (Uint8Array as unknown as B64Ctor).fromBase64

  if (typeof native === 'function') {
    try {
      return native.call(Uint8Array, text)
    } catch {
      return new Uint8Array(0)
    }
  }

  return decodeFallback(text)
}

const LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1

const swap32 = (words: Uint32Array): void => {
  for (let i = 0; i < words.length; i++) {
    const v = words[i] ?? 0

    words[i] = (((v & 255) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | (v >>> 24)) >>> 0
  }
}

// ---- palette pressure -----------------------------------------------------

const countPairs = (words: Uint32Array): number => {
  const seen = new Set<number>()

  for (let i = 0; i < words.length; i += 3) {
    seen.add((words[i + 1] ?? 0) * 16777216 + (words[i + 2] ?? 0))
  }

  return seen.size
}

/** Keep the top `bits` of each channel, spread back over 0..255. */
const quantChannel = (c: number, bits: number): number => {
  const levels = (1 << bits) - 1

  return Math.round((c >> (8 - bits)) * (255 / levels))
}

const quantRgb = (rgb: number, bits: number): number =>
  (quantChannel((rgb >> 16) & 255, bits) << 16) |
  (quantChannel((rgb >> 8) & 255, bits) << 8) |
  quantChannel(rgb & 255, bits)

/**
 * The terminal palette paints 1024 distinct (fg, bg) pairs and maps the rest to
 * the nearest, which looks wrong. When a frame has more than MAX_PAIRS pairs:
 * first make blank cells' foreground equal their background (invisible
 * difference), then quantize foregrounds to 4 bits per channel, then 3, and as
 * a last resort 2 and 1 bits for foreground and background together.
 */
const fitPalette = (words: Uint32Array): void => {
  if (countPairs(words) <= MAX_PAIRS) return

  for (let i = 0; i < words.length; i += 3) {
    if (words[i] === SPACE) words[i + 1] = words[i + 2] ?? BG
  }

  for (const bits of [4, 3, 2, 1]) {
    if (countPairs(words) <= MAX_PAIRS) return

    for (let i = 0; i < words.length; i += 3) {
      words[i + 1] = quantRgb(words[i + 1] ?? 0, bits)
      if (bits <= 2) words[i + 2] = quantRgb(words[i + 2] ?? 0, bits)
    }
  }
}

// ---- public API -----------------------------------------------------------

const dimension = (n: number, max: number): number =>
  Number.isFinite(n) ? Math.min(max, Math.max(0, Math.floor(n))) : 0

/**
 * Compose `lines` into exactly `columns * rows` cells and return them as
 * padded base64 (12 bytes per cell). Lines are clipped, never wrapped; missing
 * cells are a space with a black foreground and background. A size of zero or
 * less gives ''. Sizes are capped at the API's 512 x 256.
 */
export function toRaster(
  lines: readonly (readonly Seg[])[],
  columns: number,
  rows: number,
): string {
  const cols = dimension(columns, MAX_COLUMNS)
  const rws = dimension(rows, MAX_ROWS)
  const total = cols * rws

  if (total === 0) return ''

  const words = new Uint32Array(total * 3)

  for (let i = 0; i < total; i++) {
    words[i * 3] = SPACE
    words[i * 3 + 2] = BG
  }

  const lineCount = Math.min(rws, lines.length)

  for (let r = 0; r < lineCount; r++) {
    const line = lines[r]

    if (!line) continue

    let at = r * cols * 3
    let col = 0

    for (let s = 0; s < line.length && col < cols; s++) {
      const seg = line[s]
      const text = seg?.text

      if (!seg || typeof text !== 'string') continue

      const fg = styled(parseColor(seg.color, FALLBACK_FG), seg.bold === true, seg.dim === true)

      for (let i = 0; i < text.length && col < cols; ) {
        const cp = text.codePointAt(i) ?? SPACE

        i += cp > 0xffff ? 2 : 1

        const code = cp >= SPACE && cp < 0x7f ? cp : classify(cp)

        if (code < 0) continue

        words[at] = code
        words[at + 1] = fg
        at += 3
        col++
      }
    }
  }

  fitPalette(words)
  if (!LITTLE_ENDIAN) swap32(words)

  return encode(new Uint8Array(words.buffer))
}

const wordsOf = (cells: string): DataView => {
  const bytes = decode(typeof cells === 'string' ? cells : '')

  return new DataView(bytes.buffer, bytes.byteOffset, bytes.length - (bytes.length % 12))
}

/** Decode cells to plain text rows, right-trimmed (for tests and samples). */
export function fromRaster(cells: string, columns: number): string[] {
  const cols = dimension(columns, MAX_COLUMNS)

  if (cols === 0) return []

  const view = wordsOf(cells)
  const count = view.byteLength / 12
  const out: string[] = []

  for (let start = 0; start < count; start += cols) {
    const end = Math.min(count, start + cols)
    const codes: number[] = []

    for (let i = start; i < end; i++) codes.push(view.getUint32(i * 12, true))

    out.push(String.fromCharCode(...codes).replace(/ +$/, ''))
  }

  return out
}

/** Decoded colours per cell, row-major (for tests). */
export function rasterColors(cells: string): { fg: number; bg: number }[] {
  const view = wordsOf(cells)
  const out: { fg: number; bg: number }[] = []

  for (let i = 0; i < view.byteLength / 12; i++) {
    out.push({ fg: view.getUint32(i * 12 + 4, true), bg: view.getUint32(i * 12 + 8, true) })
  }

  return out
}
