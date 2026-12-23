import { expect, test } from 'claude-code/testing'

import {
  beepCommands,
  findRefs,
  refContext,
  shouldBeep,
  findAppUrl,
  isOpenable,
  parseListeners,
  pickAppUrl,
  openerCommands,
  osOf,
  parsePicked,
  pickedSummary,
  pickerCommands,
  relativeTo,
  toMentions,
} from '../hooks/actions'

test('osOf tells Windows paths from the rest', () => {
  expect(osOf('C:\\Users\\me\\proj')).toBe('windows')
  expect(osOf('d:/work')).toBe('windows')
  expect(osOf('\\\\server\\share')).toBe('windows')
  expect(osOf('/home/me/proj')).toBe('other')
})

test('parsePicked splits lines and drops blanks', () => {
  expect(parsePicked('C:\\a\\b.ts\r\nC:\\a\\c d.md\r\n\r\n')).toEqual(['C:\\a\\b.ts', 'C:\\a\\c d.md'])
  expect(parsePicked('')).toEqual([])
})

test('relativeTo shortens paths inside the project only', () => {
  expect(relativeTo('C:\\Proj\\src\\a.ts', 'c:\\proj', 'windows')).toBe('src/a.ts')
  expect(relativeTo('C:\\Other\\a.ts', 'C:\\proj', 'windows')).toBe('C:/Other/a.ts')
  expect(relativeTo('/home/me/x/a.ts', '/home/me/x/', 'other')).toBe('a.ts')
  expect(relativeTo('/Home/me/x/a.ts', '/home/me/x', 'other')).toBe('/Home/me/x/a.ts')
  // a sibling folder that merely shares the prefix is not inside
  expect(relativeTo('C:\\proj2\\a.ts', 'C:\\proj', 'windows')).toBe('C:/proj2/a.ts')
})

test('toMentions writes @-references, quoting names with spaces', () => {
  expect(toMentions(['C:\\p\\src\\a.ts', 'C:\\p\\my docs\\b.md'], 'C:\\p', 'windows')).toBe('@src/a.ts @"my docs/b.md" ')
  expect(toMentions([], 'C:\\p', 'windows')).toBe('')
})

test('findAppUrl picks the newest local address and tidies it', () => {
  expect(findAppUrl('  Local:   http://localhost:5173/\n  Network: use --host')).toBe('http://localhost:5173/')
  expect(findAppUrl('Running on http://127.0.0.1:5000\nRunning on http://0.0.0.0:5001.')).toBe('http://localhost:5001')
  expect(findAppUrl('\u001b[32mhttp://localhost:3000\u001b[0m')).toBe('http://localhost:3000')
  expect(findAppUrl('see https://example.com/docs')).toBeUndefined()
  expect(findAppUrl('')).toBeUndefined()
})

test('isOpenable allows web addresses and file paths only', () => {
  expect(isOpenable('http://localhost:3000')).toBe(true)
  expect(isOpenable('C:\\proj\\index.html')).toBe(true)
  expect(isOpenable('/home/me/index.html')).toBe(true)
  expect(isOpenable('file:///etc/passwd')).toBe(false)
  expect(isOpenable('javascript:alert(1)')).toBe(false)
  expect(isOpenable('calc.exe\nnotepad')).toBe(false)
  expect(isOpenable('')).toBe(false)
})

test('commands take the target as one argument, never through a shell', () => {
  const win = openerCommands('http://localhost:3000/?a=1&b=2', 'windows')
  expect(win).toEqual([['rundll32', 'url.dll,FileProtocolHandler', 'http://localhost:3000/?a=1&b=2']])
  expect(openerCommands('x', 'other').map(c => c[0])).toEqual(['open', 'xdg-open'])
  expect(pickerCommands('windows')[0]?.[0]).toBe('powershell')
  expect(pickerCommands('windows')[0]).toContain('-STA')
  expect(pickerCommands('other').length).toBeGreaterThan(0)
})

test('pickedSummary counts', () => {
  expect(pickedSummary(0)).toBe('No files picked')
  expect(pickedSummary(1)).toBe('Added 1 file to your prompt')
  expect(pickedSummary(3)).toBe('Added 3 files to your prompt')
})

test('the beep fires only for long, uncancelled turns', () => {
  expect(shouldBeep(10 * 60_000, 'answer')).toBe(true)
  expect(shouldBeep(10 * 60_000 - 1, 'answer')).toBe(false)
  expect(shouldBeep(30 * 60_000, 'error')).toBe(true)
  expect(shouldBeep(30 * 60_000, 'aborted')).toBe(false)
  expect(beepCommands('windows')[0]?.[0]).toBe('powershell')
  expect(beepCommands('other').length).toBeGreaterThan(0)
})

test('findRefs reads #N and finding N, each once, within range', () => {
  expect(findRefs('why did #2 fail?', 5)).toEqual([2])
  expect(findRefs('compare #3 and #1, then #3 again', 5)).toEqual([3, 1])
  expect(findRefs('Finding 4 looks wrong, also finding #2', 5)).toEqual([4, 2])
  expect(findRefs('#7 is out of range', 5)).toEqual([])
  expect(findRefs('C#3, page#2, issue #31, see http://x.com/#2', 5)).toEqual([])
  expect(findRefs('# 2 and #0', 5)).toEqual([])
  expect(findRefs('no numbers', 5)).toEqual([])
})

test('refContext names what each mentioned number stands for', () => {
  const note = refContext([2, 1], ['Times are local', 'Saved races have no backup'])
  expect(note).toContain('#2 = "Saved races have no backup"')
  expect(note).toContain('#1 = "Times are local"')
  expect(refContext([], ['x'])).toBeUndefined()
  expect(refContext([5], ['x'])).toBeUndefined()
})

const LISTED = [
  '135\tsvchost.exe\t100\t',
  '5408\tclaude.exe\t900\tC:\\npm\\@anthropic-ai\\claude-code\\bin\\claude.exe --session-id x',
  '8765\tpythonw.exe\t500\t"C:\\py\\pythonw.exe" "C:\\Users\\me\\projects\\desktop_hub\\server.py"',
  '8766\tpythonw.exe\t600\t"C:\\py\\pythonw.exe" "C:\\Users\\me\\projects\\voice_assistant\\main.py"',
  '47615\tnode.exe\t950\tnode C:\\Users\\me\\.claude\\mcp\\slides\\index.js',
  'junk line',
].join('\r\n')

test('parseListeners reads port, name, start order and command line', () => {
  const ls = parseListeners(LISTED)
  expect(ls.length).toBe(5)
  expect(ls[2]).toEqual({ port: 8765, name: 'pythonw.exe', started: 500, cmd: '"C:\\py\\pythonw.exe" "C:\\Users\\me\\projects\\desktop_hub\\server.py"' })
})

test('pickAppUrl finds a running app the session never saw start', () => {
  const ls = parseListeners(LISTED)
  expect(pickAppUrl(null, ls, 'C:\\Users\\me\\projects\\desktop_hub', 'windows')).toBe('http://localhost:8765')
  expect(pickAppUrl(null, ls, 'C:\\Users\\me\\projects\\desktop_hub\\', 'windows')).toBe('http://localhost:8765')
  // outside any project: the newest dev runtime, never Claude or its MCP servers
  expect(pickAppUrl(null, ls, 'D:\\elsewhere', 'windows')).toBe('http://localhost:8766')
  expect(pickAppUrl(null, [], 'D:\\elsewhere', 'windows')).toBeUndefined()
})

test('pickAppUrl trusts the remembered address only while its port listens', () => {
  const ls = parseListeners(LISTED)
  expect(pickAppUrl('http://localhost:8766/admin', ls, 'C:\\Users\\me\\projects\\desktop_hub', 'windows')).toBe('http://localhost:8766/admin')
  expect(pickAppUrl('http://localhost:5173/', ls, 'C:\\Users\\me\\projects\\desktop_hub', 'windows')).toBe('http://localhost:8765')
  expect(pickAppUrl('http://localhost:5173/', null, 'C:\\x', 'windows')).toBe('http://localhost:5173/')
})
