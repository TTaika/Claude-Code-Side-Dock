import { expect, test } from 'claude-code/testing'

import { PALETTE } from '../hooks/fx'
import type { Seg } from '../hooks/fx'
import { fromRaster, rasterColors, safeChar, toRaster } from '../hooks/grid'

const seg = (text: string, color?: string, extra: Partial<Seg> = {}): Seg => ({
  text,
  ...(color ? { color } : {}),
  ...extra,
})

const bytesOf = (cells: string): Uint8Array =>
  (Uint8Array as unknown as { fromBase64: (s: string) => Uint8Array }).fromBase64(cells)

const codesOf = (cells: string): number[] => {
  const v = new DataView(bytesOf(cells).buffer)
  const out: number[] = []

  for (let i = 0; i < v.byteLength / 12; i++) out.push(v.getUint32(i * 12, true))

  return out
}

const isSafeCode = (c: number): boolean =>
  c >= 32 && c <= 0xffff && c !== 127 && !(c >= 0x80 && c <= 0x9f) && !(c >= 0xd800 && c <= 0xdfff)

const pairs = (cells: string): number =>
  new Set(rasterColors(cells).map(c => c.fg * 16777216 + c.bg)).size

const hex = (n: number): string => `#${n.toString(16).padStart(6, '0')}`

test('round trip of plain text', () => {
  const cells = toRaster([[seg('hello world')], [seg('second line')]], 20, 3)

  expect(fromRaster(cells, 20)).toEqual(['hello world', 'second line', ''])
})

test('exact cell count and byte length', () => {
  const cells = toRaster([[seg('abc')]], 7, 5)

  expect(bytesOf(cells).length).toBe(7 * 5 * 12)
  expect(rasterColors(cells).length).toBe(35)
  expect(codesOf(cells).length).toBe(35)
})

test('base64 is standard and padded', () => {
  for (const [c, r] of [[1, 1], [2, 1], [3, 1], [5, 3], [24, 10]] as const) {
    const cells = toRaster([[seg('x', '#ff8800')]], c, r)

    expect(/^[A-Za-z0-9+/]*={0,2}$/.test(cells)).toBe(true)
    expect(cells.length % 4).toBe(0)
    expect(bytesOf(cells).length).toBe(c * r * 12)
  }
})

test('words are little-endian triplets', () => {
  const bytes = bytesOf(toRaster([[seg('A', '#ff8800')]], 1, 1))

  expect(Array.from(bytes)).toEqual([65, 0, 0, 0, 0x00, 0x88, 0xff, 0, 0, 0, 0, 0])
})

test('long lines are clipped, not wrapped', () => {
  const cells = toRaster([[seg('abcdefghij')], [seg('k')]], 4, 2)

  expect(fromRaster(cells, 4)).toEqual(['abcd', 'k'])
})

test('clipping stops across segments', () => {
  const cells = toRaster([[seg('abc', '#ff0000'), seg('def', '#00ff00')]], 5, 1)

  expect(fromRaster(cells, 5)).toEqual(['abcde'])
  expect(rasterColors(cells)[4]?.fg).toBe(0x00ff00)
})

test('rows beyond the height are dropped', () => {
  const cells = toRaster([[seg('1')], [seg('2')], [seg('3')], [seg('4')]], 3, 2)

  expect(fromRaster(cells, 3)).toEqual(['1', '2'])
})

test('missing cells are blank on black', () => {
  const cells = toRaster([[seg('a')]], 4, 2)
  const colors = rasterColors(cells)

  expect(codesOf(cells).slice(1)).toEqual([32, 32, 32, 32, 32, 32, 32])
  expect(colors.length).toBe(8)
  for (const c of colors) expect(c.bg).toBe(0)
  expect(colors[5]?.fg).toBe(0)
})

test('empty input gives an all blank grid of the right size', () => {
  const cells = toRaster([], 6, 4)

  expect(bytesOf(cells).length).toBe(6 * 4 * 12)
  expect(fromRaster(cells, 6)).toEqual(['', '', '', ''])
})

test('segment colours land on the right cells', () => {
  const cells = toRaster([[seg('ab', '#ff0000'), seg('c', '#00FF00'), seg('d')]], 4, 1)
  const colors = rasterColors(cells)

  expect(colors[0]).toEqual({ fg: 0xff0000, bg: 0 })
  expect(colors[1]).toEqual({ fg: 0xff0000, bg: 0 })
  expect(colors[2]).toEqual({ fg: 0x00ff00, bg: 0 })
  expect(colors[3]?.fg).toBe(parseInt(PALETTE.text.slice(1), 16))
})

test('invalid colours fall back to the text colour', () => {
  const text = parseInt(PALETTE.text.slice(1), 16)
  const bad = ['red', '#fff', '#12345', '#gggggg', '', 'rgb(1,2,3)', '#1234567']
  const cells = toRaster([bad.map(c => seg('x', c))], bad.length, 1)

  for (const c of rasterColors(cells)) expect(c.fg).toBe(text)
  expect(rasterColors(toRaster([[{ text: 'x', color: 5 as unknown as string }]], 1, 1))[0]?.fg).toBe(text)
})

test('dim blends the foreground toward black', () => {
  const plain = rasterColors(toRaster([[seg('x', '#c8c8c8')]], 1, 1))[0]
  const dimmed = rasterColors(toRaster([[seg('x', '#c8c8c8', { dim: true })]], 1, 1))[0]

  expect(plain?.fg).toBe(0xc8c8c8)
  expect(dimmed?.fg).toBe(0x6e6e6e)
  expect(dimmed?.bg).toBe(0)
})

test('bold brightens the foreground and clamps', () => {
  const bold = rasterColors(toRaster([[seg('x', '#808080', { bold: true })]], 1, 1))[0]
  const white = rasterColors(toRaster([[seg('x', '#ffffff', { bold: true })]], 1, 1))[0]
  const red = rasterColors(toRaster([[seg('x', '#f00000', { bold: true })]], 1, 1))[0]

  expect(bold?.fg).toBe(0x8f8f8f)
  expect(white?.fg).toBe(0xffffff)
  expect(red?.fg).toBe(0xff0000)
})

test('dim and bold together stay between dim and plain', () => {
  const both = rasterColors(toRaster([[seg('x', '#808080', { dim: true, bold: true })]], 1, 1))[0]

  expect(((both?.fg ?? 0) >> 8) & 255).toBeGreaterThan(0x48)
  expect(((both?.fg ?? 0) >> 8) & 255).toBeLessThan(0x80)
})

test('astral, emoji and CJK become a single safe cell each', () => {
  const cells = toRaster([[seg('a😀b漢c𝒳d')]], 12, 1)
  const codes = codesOf(cells)

  expect(fromRaster(cells, 12)).toEqual(['a?b?c?d'])
  expect(codes.length).toBe(12)
  for (const c of codes) expect(isSafeCode(c)).toBe(true)
})

test('fullwidth forms and wide BMP emoji are replaced', () => {
  expect(fromRaster(toRaster([[seg('Ａ✅⭐한')]], 6, 1), 6)).toEqual(['????'])
})

test('combining marks and zero-width characters are dropped', () => {
  const cells = toRaster([[seg('éx​z‍️q')]], 8, 1)

  expect(fromRaster(cells, 8)).toEqual(['exzq'])
})

test('ZWJ family sequence cannot make a wide or invalid cell', () => {
  const cells = toRaster([[seg('<👨‍👩‍👧>')]], 10, 1)
  const text = fromRaster(cells, 10)[0] ?? ''

  expect(text.startsWith('<')).toBe(true)
  expect(text.endsWith('>')).toBe(true)
  for (const c of codesOf(cells)) expect(isSafeCode(c)).toBe(true)
})

test('tabs, newlines and control characters become spaces', () => {
  const cells = toRaster([[seg('a\tb\nc\rd\u0000e\u001Bf\u007Fg\u0085h')]], 16, 1)

  expect(fromRaster(cells, 16)).toEqual(['a b c d e f g h'])
})

test('unicode spaces become plain spaces', () => {
  expect(fromRaster(toRaster([[seg('a b　c d')]], 8, 1), 8)).toEqual(['a b c d'])
})

test('lone surrogates are replaced', () => {
  const cells = toRaster([[seg('a\uD800b\uDC00c')]], 6, 1)

  expect(fromRaster(cells, 6)).toEqual(['a?b?c'])
  for (const c of codesOf(cells)) expect(isSafeCode(c)).toBe(true)
})

test('private use and noncharacters are replaced', () => {
  expect(fromRaster(toRaster([[seg('ab￿c')]], 5, 1), 5)).toEqual(['a?b?c'])
})

test('hostile text never yields an invalid cell', () => {
  const nasty = '\u0000\u0007\t\n\r😀👍🏽😀\uD800‍​́あｶ�  x'
  const cells = toRaster([[seg(nasty)], [seg(nasty.repeat(3), '#123456', { dim: true })]], 30, 4)

  expect(bytesOf(cells).length).toBe(30 * 4 * 12)
  for (const c of codesOf(cells)) expect(isSafeCode(c)).toBe(true)
})

test('our own glyphs pass through untouched', () => {
  const glyphs = '█▓▒░▀▄▌▐─│┌┐└┘├┤⠋⠙⠹✓✗◆✎▶●'
  const cells = toRaster([[seg(glyphs)]], glyphs.length, 1)

  expect(fromRaster(cells, glyphs.length)).toEqual([glyphs])
})

test('halfwidth katakana and accented letters stay', () => {
  expect(fromRaster(toRaster([[seg('ｶéñü')]], 4, 1), 4)).toEqual(['ｶéñü'])
})

test('safeChar mapping', () => {
  expect(safeChar('a')).toBe('a')
  expect(safeChar('~')).toBe('~')
  expect(safeChar('█')).toBe('█')
  expect(safeChar('😀')).toBe('?')
  expect(safeChar('漢')).toBe('?')
  expect(safeChar('\uD800')).toBe('?')
  expect(safeChar('\t')).toBe(' ')
  expect(safeChar('\n')).toBe(' ')
  expect(safeChar('\u0000')).toBe(' ')
  expect(safeChar('́')).toBe(' ')
  expect(safeChar('‍')).toBe(' ')
  expect(safeChar('')).toBe(' ')
  expect(safeChar('́a')).toBe('a')
  expect(safeChar('ab')).toBe('a')
})

test('safeChar always returns exactly one BMP char', () => {
  for (let cp = 0; cp < 0x3000; cp += 7) {
    const out = safeChar(String.fromCodePoint(cp))

    expect(out.length).toBe(1)
    expect(isSafeCode(out.charCodeAt(0))).toBe(true)
  }
})

test('fromRaster inverts toRaster for plain ASCII', () => {
  const lines = ['The quick brown fox', '  indented', '', 'jumps over the lazy dog!']
  const cells = toRaster(lines.map(l => [seg(l, '#4ade80')]), 24, 6)
  const back = fromRaster(cells, 24)

  expect(back.slice(0, 4)).toEqual(lines.map(l => l.trimEnd()))
  expect(back.length).toBe(6)
})

test('fromRaster right-trims and survives bad input', () => {
  expect(fromRaster(toRaster([[seg('ab   ')]], 6, 1), 6)).toEqual(['ab'])
  expect(fromRaster('', 4)).toEqual([])
  expect(fromRaster(toRaster([[seg('x')]], 2, 2), 0)).toEqual([])
  expect(rasterColors('')).toEqual([])
})

test('zero and negative sizes give an empty string', () => {
  expect(toRaster([[seg('x')]], 0, 5)).toBe('')
  expect(toRaster([[seg('x')]], 5, 0)).toBe('')
  expect(toRaster([[seg('x')]], -3, 4)).toBe('')
  expect(toRaster([[seg('x')]], 3, -4)).toBe('')
  expect(toRaster([[seg('x')]], Number.NaN, 4)).toBe('')
  expect(toRaster([[seg('x')]], Number.POSITIVE_INFINITY, 4)).toBe('')
})

test('fractional sizes are floored and huge sizes are capped', () => {
  expect(bytesOf(toRaster([], 3.9, 2.2)).length).toBe(3 * 2 * 12)
  expect(bytesOf(toRaster([], 9999, 9999)).length).toBe(512 * 256 * 12)
})

test('rainbow frame stays within the palette limit', () => {
  const lines: Seg[][] = []

  for (let r = 0; r < 40; r++) {
    const row: Seg[] = []

    for (let c = 0; c < 60; c++) {
      const rr = (c * 4 + r * 3) & 255
      const gg = (c * 7 + r * 11) & 255
      const bb = (255 - c * 3 + r * 5) & 255

      row.push(seg('█', hex((rr << 16) | (gg << 8) | bb)))
    }
    lines.push(row)
  }

  const cells = toRaster(lines, 60, 40)

  expect(bytesOf(cells).length).toBe(60 * 40 * 12)
  expect(pairs(cells)).toBeLessThanOrEqual(1000)
  expect(fromRaster(cells, 60)[0]).toBe('█'.repeat(60))
})

test('a frame within the limit is not altered', () => {
  const lines = [[seg('a', '#123456'), seg('b', '#654321'), seg('c', '#abcdef')]]
  const colors = rasterColors(toRaster(lines, 3, 1))

  expect(colors.map(c => c.fg)).toEqual([0x123456, 0x654321, 0xabcdef])
})

test('quantization keeps bright colours bright and text intact', () => {
  const row: Seg[] = []

  for (let i = 0; i < 1500; i++) row.push(seg('z', hex(((i * 2654435) >>> 0) & 0xffffff)))

  const cells = toRaster([row.slice(0, 500), row.slice(500, 1000), row.slice(1000)], 500, 3)

  expect(pairs(cells)).toBeLessThanOrEqual(1000)
  expect(fromRaster(cells, 500)[0]).toBe('z'.repeat(500))
  expect(rasterColors(toRaster([[seg('z', '#ffffff')]], 1, 1))[0]?.fg).toBe(0xffffff)
})

test('many shades of one colour on blank cells collapse', () => {
  const row: Seg[] = []

  for (let i = 0; i < 1100; i++) row.push(seg(' ', hex(((i % 256) << 16) | (i >> 3))))

  const cells = toRaster([row.slice(0, 550), row.slice(550)], 550, 2)

  expect(pairs(cells)).toBeLessThanOrEqual(1000)
})

test('output is deterministic', () => {
  const lines = [[seg('same', '#4ade80', { bold: true }), seg(' 😀 text', '#8a8f98', { dim: true })]]

  expect(toRaster(lines, 20, 2)).toBe(toRaster(lines, 20, 2))
})

test('empty and odd segments are tolerated', () => {
  const lines = [
    [seg(''), seg('ok'), { text: undefined as unknown as string }],
    [] as Seg[],
  ]

  expect(fromRaster(toRaster(lines, 4, 3), 4)).toEqual(['ok', '', ''])
})

test('a 60x60 frame is cheap to build', () => {
  const lines: Seg[][] = []

  for (let r = 0; r < 60; r++) {
    lines.push([seg('█'.repeat(30), '#4ade80'), seg('some text here and there', '#8a8f98', { dim: true })])
  }

  for (let i = 0; i < 20; i++) expect(bytesOf(toRaster(lines, 60, 60)).length).toBe(60 * 60 * 12)
})
