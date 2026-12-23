import { expect, test } from 'claude-code/testing'

import type { FileEntry, TabId } from '../types'
import { EMPTY_MODEL } from '../hooks/layout'
import type { Model } from '../hooks/layout'
import {
  EMPTY_EXTRA,
  TABS,
  TAB_GAP,
  clipPath,
  fmtTokens,
  layoutTab,
  tabRows,
  touchFile,
} from '../hooks/tabs'
import type { Extra } from '../hooks/tabs'

const T0 = 1_800_000_000_000
const draw = (extra: Partial<Extra>, model: Partial<Model> = {}, columns = 40, rows = 25, anim = 3): string[] =>
  layoutTab({ ...EMPTY_MODEL, ...model }, { ...EMPTY_EXTRA, ...extra }, anim, T0, { columns, rows }).map(l =>
    l.map(s => s.text).join(''),
  )

test('all tabs fit one row at 38 columns and wrap without overflow when narrower', () => {
  for (const t of TABS) {
    expect(tabRows(38, t.id)).toHaveLength(1)
    for (let columns = 24; columns < 60; columns++) {
      const rows = tabRows(columns, t.id)
      expect(rows.flat()).toHaveLength(TABS.length)
      for (const row of rows) {
        const used = row.reduce((n, x) => n + x.label.length + (x.id === t.id ? 4 : 3), 0) + (row.length - 1) * TAB_GAP
        expect(used).toBeLessThanOrEqual(columns)
      }
    }
  }
})

test('rules: numbered in order, long ones wrapped under their text', () => {
  const rows = draw({ tab: 'rules', rules: ['Use at most 30% of the GPU.', 'Never open windows or tabs on the main screen while I work.'] })
  expect(rows[2]).toBe('RULES  2 active')
  expect(rows[3]).toBe('1 Use at most 30% of the GPU.')
  expect(rows[4]?.startsWith('2 Never open windows')).toBe(true)
  expect(rows[5]?.startsWith('  ')).toBe(true)
})

test('rules: an empty list says how to add one, a long one says how many are hidden', () => {
  expect(draw({ tab: 'rules' }).join(' ')).toContain('No rules yet.')
  const rules = Array.from({ length: 40 }, (_, i) => `Rule text ${i}`)
  const rows = draw({ tab: 'rules', rules })
  expect(rows).toHaveLength(25)
  expect(rows[24]).toBe('+19 more')
})

test('no tab overflows its size, and animation never changes the line count', () => {
  const rules = Array.from({ length: 40 }, (_, i) => 'word '.repeat(i + 1))
  const files: FileEntry[] = Array.from({ length: 120 }, (_, i) => ({ path: `C:/work/${'deep/'.repeat(i % 9)}f${i}.ts`, reads: i % 3, edits: i % 2 }))
  for (const tab of ['rules', 'files'] as TabId[]) {
    for (const columns of [24, 40, 80]) {
      for (const rows of [12, 25, 50]) {
        const at = (anim: number) => draw({ tab, rules, files, cwd: 'C:/work', os: 'windows' }, { isRunning: true }, columns, rows, anim)
        const lines = at(0)
        expect(lines.length).toBeLessThanOrEqual(rows)
        for (const l of lines) expect(l.length).toBeLessThanOrEqual(columns)
        expect(at(7.3)).toHaveLength(lines.length)
      }
    }
  }
})

test('files: changed apart from only read, relative to the project, with counts', () => {
  let files: FileEntry[] = []
  files = touchFile(files, 'C:\\work\\src\\a.ts', 'read')
  files = touchFile(files, 'c:/work/src/a.ts', 'edit')
  files = touchFile(files, 'C:/work/src/a.ts', 'edit')
  files = touchFile(files, 'C:/work/b.md', 'read')
  expect(files).toHaveLength(2)
  const text = draw({ tab: 'files', files, cwd: 'C:/work', os: 'windows' }).join('\n')
  expect(text).toContain('CHANGED  1 file\nsrc/a.ts 2x')
  expect(text).toContain('READ ONLY  1 file\nb.md')
})

test('files: a full list forgets read files before changed ones', () => {
  let files = touchFile([], '/w/kept.ts', 'edit')
  for (let i = 0; i < 250; i++) files = touchFile(files, `/w/${i}.ts`, 'read')
  expect(files).toHaveLength(200)
  expect(files.some(f => f.path === '/w/kept.ts')).toBe(true)
})

test('usage: limits with resets, tokens and cost', () => {
  const text = draw(
    {
      tab: 'usage',
      usage: {
        usd: 1.234,
        tokens: 74_200,
        window: 200_000,
        startedAt: T0 - 3_600_000,
        limits: [
          { kind: 'five_hour', percent: 42, resetsAt: new Date(T0 + 7_800_000).toISOString() },
          { kind: 'seven_day', percent: 91.5, resetsAt: new Date(T0 + 3 * 86_400_000).toISOString() },
        ],
      },
    },
    { ctxPercent: 37 },
  ).join('\n')
  expect(text).toContain('5-hour limit  resets in 2h10m')
  expect(text).toContain('Weekly limit  resets in 3d 0h')
  expect(text).toContain('74k of 200k tokens')
  expect(text).toContain('$1.23  estimated cost')
  expect(text).toContain('1h00m  since start')
})

test('usage without readings says so instead of showing zeros', () => {
  const text = draw({ tab: 'usage' }).join('\n')
  expect(text).toContain('No limit readings yet')
  expect(text).toContain('Not known yet')
  expect(text).not.toContain('$')
})

test('small formats', () => {
  expect(clipPath('src/deep/file.ts', 8)).toBe('…file.ts')
  expect(fmtTokens(950)).toBe('950')
  expect(fmtTokens(1_000_000)).toBe('1M')
})
