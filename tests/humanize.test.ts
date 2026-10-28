import { expect, test } from 'claude-code/testing'

import type { Finding } from '../types'
import {
  baseName,
  classifyCommand,
  describeAction,
  findingFromNote,
  friendlyTask,
  mergeFindings,
  modelName,
  roleName,
  statsLine,
  titleCase,
} from '../hooks/humanize'

const bad = (value: unknown): string => value as string

test('roleName maps the built-in agent types', () => {
  expect(roleName('Explore')).toBe('Explorer')
  expect(roleName('Plan')).toBe('Planner')
  expect(roleName('general-purpose')).toBe('Helper')
  expect(roleName('claude-code-guide')).toBe('Guide')
  expect(roleName('statusline-setup')).toBe('Setup helper')
  expect(roleName('teammate')).toBe('Teammate')
  expect(roleName('fork')).toBe('Side task')
  expect(roleName('')).toBe('Helper')
})

test('roleName strips plugin prefixes and maps known role words', () => {
  expect(roleName('superpowers:code-reviewer')).toBe('Reviewer')
  expect(roleName('code-reviewer')).toBe('Reviewer')
  expect(roleName('lab:runner')).toBe('Runner')
  expect(roleName('security-reviewer')).toBe('Security Reviewer')
  expect(roleName('debugger')).toBe('Debugger')
  expect(roleName('software-architect')).toBe('Software Architect')
})

test('roleName title-cases unknown names and never leaks kebab or colons', () => {
  expect(roleName('data_cruncher')).toBe('Data Cruncher')
  expect(roleName('myPlugin:dataCruncher')).toBe('Data Cruncher')
  expect(roleName('  Explore  ')).toBe('Explorer')
  expect(roleName('foo-agent')).toBe('Foo')
  expect(roleName('agent')).toBe('Agent')
  expect(roleName('plugin:')).toBe('Helper')
  expect(roleName(bad(undefined))).toBe('Helper')
  expect(roleName(bad(42))).toBe('Helper')
  expect(/[-:_]/.test(roleName('a-b:c_d-e'))).toBe(false)
})

test('friendlyTask sentence-cases and tidies a description', () => {
  expect(friendlyTask('find the session hooks', 60)).toBe('Find the session hooks')
  expect(friendlyTask('  explore   the\n codebase.  ', 60)).toBe('Explore the codebase')
  expect(friendlyTask('"review the **auth** flow"', 60)).toBe('Review the auth flow')
  expect(friendlyTask('check `logic.ts` and [the docs](http://x.y)...', 60)).toBe('Check logic.ts and the docs')
  expect(friendlyTask('## Fix the build!', 60)).toBe('Fix the build')
  expect(friendlyTask('understand the API', 60)).toBe('Understand the API')
})

test('friendlyTask falls back when empty and handles odd input', () => {
  expect(friendlyTask('', 40)).toBe('Working on a task')
  expect(friendlyTask('   ', 40)).toBe('Working on a task')
  expect(friendlyTask('"..."', 40)).toBe('Working on a task')
  expect(friendlyTask(bad(undefined), 40)).toBe('Working on a task')
  expect(friendlyTask(bad(12), 40)).toBe('Working on a task')
  expect(friendlyTask('Ã¼ber-schnell prÃ¼fen', 40)).toBe('Ãœber-schnell prÃ¼fen')
})

test('friendlyTask clips at a word boundary with an ellipsis', () => {
  const out = friendlyTask('investigate why the session store loses entries after restart', 30)

  expect(out).toBe('Investigate why the sessionâ€¦')
  expect(out.length).toBeLessThanOrEqual(30)
  expect(friendlyTask('short one', 30)).toBe('Short one')
  expect(friendlyTask('a'.repeat(100), 10)).toBe(`${'A' + 'a'.repeat(8)}â€¦`)
  expect(friendlyTask('whatever', 0)).toBe('')
  expect(friendlyTask('whatever', 1)).toBe('â€¦')
})

test('friendlyTask never splits a surrogate pair', () => {
  const out = friendlyTask('ðŸ˜€ðŸ˜€ðŸ˜€ðŸ˜€ðŸ˜€ðŸ˜€ðŸ˜€ðŸ˜€ðŸ˜€ðŸ˜€', 5)

  expect(Array.from(out)).toHaveLength(5)
  expect(out.endsWith('â€¦')).toBe(true)
})

test('baseName and titleCase handle Windows and odd input', () => {
  expect(baseName('C:\\Users\\me\\src\\main.ts')).toBe('main.ts')
  expect(baseName('/a/b/c.txt')).toBe('c.txt')
  expect(baseName('a/b/')).toBe('b')
  expect(baseName('plain.ts')).toBe('plain.ts')
  expect(baseName('')).toBe('')
  expect(baseName(bad(null))).toBe('')
  expect(titleCase('hello_big-world')).toBe('Hello Big World')
  expect(titleCase('')).toBe('')
})

test('classifyCommand recognises tests', () => {
  expect(classifyCommand('npm test')).toBe('test')
  expect(classifyCommand('npm run test -- --watch')).toBe('test')
  expect(classifyCommand('yarn test')).toBe('test')
  expect(classifyCommand('pnpm test')).toBe('test')
  expect(classifyCommand('bun test')).toBe('test')
  expect(classifyCommand('pytest -q tests/')).toBe('test')
  expect(classifyCommand('py -3.13 -m pytest')).toBe('test')
  expect(classifyCommand('npx jest src')).toBe('test')
  expect(classifyCommand('vitest run')).toBe('test')
  expect(classifyCommand('go test ./...')).toBe('test')
  expect(classifyCommand('cargo test')).toBe('test')
  expect(classifyCommand('dotnet test')).toBe('test')
  expect(classifyCommand('claude plugin test .')).toBe('test')
})

test('classifyCommand recognises builds, lint, installs and git', () => {
  expect(classifyCommand('tsc -p .')).toBe('build')
  expect(classifyCommand('npx -y -p typescript@5.6 tsc -p .')).toBe('build')
  expect(classifyCommand('npm run build')).toBe('build')
  expect(classifyCommand('cargo build --release')).toBe('build')
  expect(classifyCommand('make all')).toBe('build')
  expect(classifyCommand('webpack --mode production')).toBe('build')
  expect(classifyCommand('vite build')).toBe('build')
  expect(classifyCommand('claude plugin validate .')).toBe('build')
  expect(classifyCommand('eslint src')).toBe('lint')
  expect(classifyCommand('ruff check .')).toBe('lint')
  expect(classifyCommand('npx prettier --check .')).toBe('lint')
  expect(classifyCommand('pip install requests')).toBe('install')
  expect(classifyCommand('py -3.13 -m pip install x')).toBe('install')
  expect(classifyCommand('npm i')).toBe('install')
  expect(classifyCommand('npm install left-pad')).toBe('install')
  expect(classifyCommand('git status')).toBe('git')
  expect(classifyCommand('git -C repo log --oneline')).toBe('git')
})

test('classifyCommand looks at the first meaningful command in a chain', () => {
  expect(classifyCommand('cd C:/proj/app && npm test')).toBe('test')
  expect(classifyCommand('cd /x; pytest')).toBe('test')
  expect(classifyCommand('cd x && cd y && cargo build')).toBe('build')
  expect(classifyCommand('FOO=1 npm test')).toBe('test')
  expect(classifyCommand('npm run build && npm test')).toBe('build')
  expect(classifyCommand('cat log.txt | grep tsc')).toBe('other')
  expect(classifyCommand('grep tsc src/index.ts')).toBe('other')
  expect(classifyCommand('echo npm test')).toBe('other')
  expect(classifyCommand("$env:CI = '1'; npm test")).toBe('test')
  expect(classifyCommand('cd "C:\\a b" && git status')).toBe('git')
})

test('classifyCommand falls back to other on junk', () => {
  expect(classifyCommand('')).toBe('other')
  expect(classifyCommand('   ')).toBe('other')
  expect(classifyCommand('ls -la')).toBe('other')
  expect(classifyCommand('node script.js')).toBe('other')
  expect(classifyCommand(bad(undefined))).toBe('other')
  expect(classifyCommand(bad(7))).toBe('other')
  expect(classifyCommand('cd /x')).toBe('other')
})

test('describeAction words file tools in plain English', () => {
  expect(describeAction('Read', { file_path: 'C:\\proj\\src\\main.ts' })).toBe('Reading main.ts')
  expect(describeAction('Read', { file_path: '/a/b/c.md' })).toBe('Reading c.md')
  expect(describeAction('Read', {})).toBe('Reading a file')
  expect(describeAction('Edit', { file_path: 'C:\\x\\main.ts' })).toBe('Editing main.ts')
  expect(describeAction('MultiEdit', { file_path: '/x/y.ts' })).toBe('Editing y.ts')
  expect(describeAction('NotebookEdit', { notebook_path: '/x/nb.ipynb' })).toBe('Editing nb.ipynb')
  expect(describeAction('Write', { file_path: '/x/new.ts' })).toBe('Writing new.ts')
  expect(describeAction('Write', {})).toBe('Writing a file')
})

test('describeAction words search and web tools', () => {
  expect(describeAction('Grep', { pattern: 'session' })).toBe('Searching code for "session"')
  expect(describeAction('Grep', {})).toBe('Searching the code')
  expect(describeAction('Glob', { pattern: '*.tsx' })).toBe('Finding files like *.tsx')
  expect(describeAction('WebSearch', { query: 'react hooks' })).toBe('Searching the web for "react hooks"')
  expect(describeAction('WebFetch', { url: 'https://www.example.com/a/b?q=1' })).toBe('Reading a web page (example.com)')
  expect(describeAction('WebFetch', { url: 'nonsense' })).toBe('Reading a web page')
})

test('describeAction words agents, plans, skills and MCP tools', () => {
  expect(describeAction('Agent', { subagent_type: 'Explore' })).toBe('Handing work to an Explorer')
  expect(describeAction('Agent', { subagent_type: 'Plan' })).toBe('Handing work to a Planner')
  expect(describeAction('Agent', { subagent_type: 'superpowers:code-reviewer' })).toBe('Handing work to a Reviewer')
  expect(describeAction('Agent', {})).toBe('Handing work to a Helper')
  expect(describeAction('Agent', { subagent_type: 'fork' })).toBe('Starting a side task')
  expect(describeAction('TodoWrite', { todos: [] })).toBe('Updating the task list')
  expect(describeAction('TaskCreate', {})).toBe('Updating the task list')
  expect(describeAction('TaskUpdate', {})).toBe('Updating the task list')
  expect(describeAction('Skill', { skill: 'superpowers:brainstorming' })).toBe('Using the Brainstorming skill')
  expect(describeAction('mcp__playwright__browser_click', {})).toBe('Using the playwright tool')
  expect(describeAction('mcp__claude-in-chrome__tabs', {})).toBe('Using the claude in chrome tool')
})

test('describeAction classifies shell commands', () => {
  expect(describeAction('Bash', { command: 'npm test' })).toBe('Running the tests')
  expect(describeAction('PowerShell', { command: 'cd C:\\x; pytest -q' })).toBe('Running the tests')
  expect(describeAction('Bash', { command: 'tsc -p .' })).toBe('Building / type-checking')
  expect(describeAction('Bash', { command: 'eslint .' })).toBe('Checking code style')
  expect(describeAction('Bash', { command: 'pip install x' })).toBe('Installing packages')
  expect(describeAction('Bash', { command: 'git status' })).toBe('Checking git')
  expect(describeAction('Bash', { command: 'git commit -m "x"' })).toBe('Committing changes')
  expect(describeAction('Bash', { command: 'git push origin main' })).toBe('Pushing changes')
  expect(describeAction('Bash', { command: 'grep -rn foo src' })).toBe('Searching files')
  expect(describeAction('Bash', { command: 'find . -name "*.ts"' })).toBe('Searching files')
  expect(describeAction('Bash', { command: 'cat a.txt | head' })).toBe('Looking at files')
  expect(describeAction('PowerShell', { command: 'Get-ChildItem -Recurse' })).toBe('Looking at files')
  expect(describeAction('Bash', { command: 'node build-assets.js --fast' })).toBe('Running: node build-assets.js --fast')
  expect(describeAction('Bash', {})).toBe('Running a command')
})

test('describeAction stays short and never shows a raw name for unknown tools', () => {
  const long = describeAction('Bash', { command: 'node ' + 'x'.repeat(200) })

  expect(long.length).toBeLessThanOrEqual(48)
  expect(describeAction('Read', { file_path: '/a/' + 'long'.repeat(30) + '.ts' }).length).toBeLessThanOrEqual(48)
  expect(describeAction('SomethingNew', { a: 1 })).toBe('Working...')
  expect(describeAction('', {})).toBe('Working...')
  expect(describeAction(bad(undefined), {})).toBe('Working...')
  expect(describeAction('Read', bad(null) as unknown as Record<string, unknown>)).toBe('Reading a file')
  expect(describeAction('Read', { file_path: 42 })).toBe('Reading a file')
  expect(describeAction('Grep', { pattern: 'æ—¥æœ¬èªžã®ãƒ†ã‚¹ãƒˆ' })).toBe('Searching code for "æ—¥æœ¬èªžã®ãƒ†ã‚¹ãƒˆ"')
})

test('findingFromNote keeps the kind and one clean sentence', () => {
  expect(findingFromNote({ kind: 'assumption', text: 'Race times are local Finnish time.' })).toEqual({
    kind: 'assumption',
    key: 'note:race times are local finnish time',
    text: 'Race times are local Finnish time.',
  })
  expect(findingFromNote({ kind: 'Design', text: '  the **planner** should own `departures`,\n not the UI:' })).toEqual({
    kind: 'design',
    key: 'note:the planner should own departures not the ui',
    text: 'The planner should own departures, not the UI',
  })
})

test('findingFromNote files an unknown kind as a surprise and refuses empty text', () => {
  expect(findingFromNote({ kind: 'bug', text: 'Two copies of the scoring code' })?.kind).toBe('surprise')
  expect(findingFromNote({ text: 'Two copies of the scoring code' })?.kind).toBe('surprise')
  expect(findingFromNote({ kind: 'risk', text: '' })).toBeNull()
  expect(findingFromNote({ kind: 'risk', text: '  ok ' })).toBeNull()
  expect(findingFromNote({ kind: 'risk', text: bad(42) })).toBeNull()
  expect(findingFromNote(bad(null) as never)).toBeNull()
})

test('findingFromNote clips a rambling note and keys repeats together', () => {
  const long = findingFromNote({ kind: 'idea', text: 'word '.repeat(80) })
  expect(long?.text.length).toBeLessThanOrEqual(200)
  expect(findingFromNote({ kind: 'idea', text: 'Cache the routes!' })?.key).toBe(
    findingFromNote({ kind: 'risk', text: 'cache the routes' })?.key,
  )
})

const finding = (id: string, at: number): Finding => ({ id, kind: 'design', text: `t ${id}`, at })

test('mergeFindings appends a new key', () => {
  const list = [finding('a', 1)]
  const out = mergeFindings(list, { kind: 'idea', key: 'note:x', text: 'X' }, 5, 10)

  expect(out).toEqual([finding('a', 1), { id: 'note:x', kind: 'idea', text: 'X', at: 5 }])
  expect(list).toHaveLength(1)
})

test('mergeFindings replaces an existing key and moves it to the newest end', () => {
  const list = [finding('note:x', 1), finding('b', 2), finding('c', 3)]
  const out = mergeFindings(list, { kind: 'risk', key: 'note:x', text: 'X again' }, 9, 10)

  expect(out.map(f => f.id)).toEqual(['b', 'c', 'note:x'])
  expect(out[2]).toEqual({ id: 'note:x', kind: 'risk', text: 'X again', at: 9 })
  expect(list[0]?.text).toBe('t note:x')
})

test('mergeFindings keeps only the newest entries within the cap', () => {
  const list = [finding('a', 1), finding('b', 2), finding('c', 3)]
  const out = mergeFindings(list, { kind: 'idea', key: 'd', text: 'D' }, 4, 3)

  expect(out.map(f => f.id)).toEqual(['b', 'c', 'd'])
  expect(mergeFindings(list, { kind: 'idea', key: 'd', text: 'D' }, 4, 1).map(f => f.id)).toEqual(['d'])
  expect(mergeFindings(list, { kind: 'idea', key: 'd', text: 'D' }, 4, 0)).toEqual([])
  expect(mergeFindings([], { kind: 'idea', key: 'd', text: 'D' }, 4, 5)).toHaveLength(1)
})

test('statsLine joins the non-zero parts with correct plurals', () => {
  expect(statsLine({ reads: 12, searches: 5, edits: 0, commands: 3, failures: 0 })).toBe(
    'Read 12 files, searched 5 times, ran 3 commands',
  )
  expect(statsLine({ reads: 1, searches: 1, edits: 1, commands: 1, failures: 1 })).toBe(
    'Read 1 file, searched 1 time, made 1 edit, ran 1 command',
  )
  expect(statsLine({ reads: 0, searches: 0, edits: 4, commands: 0, failures: 2 })).toBe('Made 4 edits')
})

test('statsLine is empty when nothing happened and tolerates bad numbers', () => {
  expect(statsLine({ reads: 0, searches: 0, edits: 0, commands: 0, failures: 0 })).toBe('')
  expect(statsLine({ reads: Number.NaN, searches: -3, edits: 0, commands: 0, failures: 0 })).toBe('')
  expect(statsLine(bad({}) as never)).toBe('')
  expect(statsLine({ reads: 2.9, searches: 0, edits: 0, commands: 0, failures: 0 })).toBe('Read 2 files')
})

test('modelName reads current model ids', () => {
  expect(modelName('claude-haiku-5-5')).toBe('Haiku 5.5')
  expect(modelName('claude-opus-5-5')).toBe('Opus 5.5')
  expect(modelName('claude-sonnet-5-5')).toBe('Sonnet 5.5')
  expect(modelName('claude-fable-5-1')).toBe('Fable 5.1')
  expect(modelName('claude-opus-4')).toBe('Opus 4')
})

test('modelName reads older and provider-prefixed ids', () => {
  expect(modelName('claude-3-5-haiku-20241022')).toBe('Haiku 3.5')
  expect(modelName('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5')
  expect(modelName('claude-3-haiku-20240307')).toBe('Haiku 3')
  expect(modelName('us.anthropic.claude-opus-4-1-v1:0')).toBe('Opus 4.1')
  expect(modelName('anthropic.claude-3-5-sonnet-20241022-v2:0')).toBe('Sonnet 3.5')
  expect(modelName('claude-sonnet-4@20250514')).toBe('Sonnet 4')
  expect(modelName('claude-opus-4-1-latest')).toBe('Opus 4.1')
  expect(modelName('CLAUDE-HAIKU-5-5')).toBe('Haiku 5.5')
})

test('modelName knows the aliases', () => {
  expect(modelName('haiku')).toBe('Haiku')
  expect(modelName('sonnet')).toBe('Sonnet')
  expect(modelName('opus')).toBe('Opus')
  expect(modelName('fable')).toBe('Fable')
  expect(modelName('Opus')).toBe('Opus')
})

test('modelName gives nothing for inherit or empty', () => {
  expect(modelName(undefined)).toBe('')
  expect(modelName('')).toBe('')
  expect(modelName('   ')).toBe('')
  expect(modelName('inherit')).toBe('')
  expect(modelName(bad(null))).toBe('')
  expect(modelName(bad(42))).toBe('')
})

test('modelName marks the 1M context window', () => {
  expect(modelName('claude-sonnet-4-5[1m]')).toBe('Sonnet 4.5 (1M context)')
  expect(modelName('sonnet[1m]')).toBe('Sonnet (1M context)')
  expect(modelName('opus [1M]')).toBe('Opus (1M context)')
})

test('modelName makes unknown ids readable', () => {
  expect(modelName('claude-zephyr-2-0')).toBe('Zephyr 2 0')
  expect(modelName('gpt-4o-mini')).toBe('Gpt 4o Mini')
  expect(modelName('my_custom_model-20250101')).toBe('My Custom Model')
  expect(modelName('claude-')).toBe('')
})
