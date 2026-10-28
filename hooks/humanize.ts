import type { Finding, FindingKind, Stats } from '../types'

/**
 * Plain-English wording for everything the pane shows. Pure functions only:
 * no `$`, no state, nothing that reads the clock.
 */

export type CommandClass = 'test' | 'build' | 'lint' | 'install' | 'git' | 'other'

export type FindingDraft = { kind: FindingKind; key: string; text: string }

type Input = Readonly<Record<string, unknown>>

const MAX_ACTION = 48

/** Anything that is not a string counts as empty. */
const str = (value: unknown): string => (typeof value === 'string' ? value : '')

const asInput = (value: unknown): Input =>
  value !== null && typeof value === 'object' ? (value as Input) : {}

const wordCount = (text: string): number => text.split(/\s+/).filter(w => w !== '').length

const upperFirst = (text: string): string => {
  const first = Array.from(text)[0]

  return first === undefined ? text : first.toUpperCase() + text.slice(first.length)
}

/** The last path segment; handles `/` and `\`, and ignores a trailing slash. */
export const baseName = (path: unknown): string => {
  const parts = str(path)
    .split(/[\\/]+/)
    .filter(p => p !== '')

  return parts[parts.length - 1] ?? ''
}

/** `code-reviewer` / `code_reviewer` / `codeReviewer` -> `Code Reviewer`. */
export const titleCase = (text: unknown): string =>
  str(text)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(w => w !== '')
    .map(w => upperFirst(w.toLowerCase()))
    .join(' ')

/**
 * `text` cut to at most `max` characters (counted as code points), at a word
 * boundary when one is near, with a trailing ellipsis.
 */
const clipWords = (text: string, max: number): string => {
  const limit = Math.floor(max)
  if (!(limit > 0)) {
    return ''
  }

  const chars = Array.from(text)
  if (chars.length <= limit) {
    return text
  }
  if (limit === 1) {
    return '…'
  }

  let cut = chars.slice(0, limit - 1)
  const lastSpace = cut.lastIndexOf(' ')
  if (chars[limit - 1] !== ' ' && lastSpace >= Math.floor((limit - 1) / 3)) {
    cut = cut.slice(0, lastSpace)
  }

  return `${cut.join('').replace(/[\s.,;:!\-–—]+$/, '')}…`
}

/** Markdown (and a little HTML) removed from one line, keeping the words. */
const stripInline = (line: string): string =>
  line
    .replace(/^\s*>+\s?/, '')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '')
    .replace(/^\[[ xX]\]\s+/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?=[^\w*]|$)/g, '$1$2')
    .replace(/(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, '$1$2')
    .replace(/<\/?[A-Za-z][^>\n]*>/g, '')

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

const ROLE_NAMES: Readonly<Record<string, string>> = {
  explore: 'Explorer',
  explorer: 'Explorer',
  plan: 'Planner',
  planner: 'Planner',
  'general-purpose': 'Helper',
  'claude-code-guide': 'Guide',
  'statusline-setup': 'Setup helper',
  teammate: 'Teammate',
  fork: 'Side task',
}

const ROLE_WORDS: Readonly<Record<string, string>> = {
  reviewer: 'Reviewer',
  debugger: 'Debugger',
  tester: 'Tester',
  architect: 'Architect',
  planner: 'Planner',
  explorer: 'Explorer',
  researcher: 'Researcher',
  writer: 'Writer',
  runner: 'Runner',
}

/** A friendly name for an agent type such as `Explore` or `superpowers:code-reviewer`. */
export const roleName = (type: string): string => {
  const raw = str(type).trim()
  const bare = (raw.split(':').pop() ?? '').trim()
  if (bare === '') {
    return 'Helper'
  }

  const key = bare.toLowerCase().replace(/[\s_]+/g, '-')
  const known = ROLE_NAMES[key]
  if (known !== undefined) {
    return known
  }

  const words = titleCase(bare)
    .split(' ')
    .filter(w => w !== '')
  const last = (words[words.length - 1] ?? '').toLowerCase()
  const role = ROLE_WORDS[last]
  if (role !== undefined) {
    const extra = words.slice(0, -1).filter(w => !['code', 'agent'].includes(w.toLowerCase()))

    return [...extra, role].join(' ')
  }

  const kept = words.length > 1 && last === 'agent' ? words.slice(0, -1) : words

  return kept.length === 0 ? 'Helper' : kept.join(' ')
}

/** An agent's short task description as a tidy sentence-case label. */
export const friendlyTask = (description: string, max: number): string => {
  const cleaned = stripInline(str(description).replace(/\s+/g, ' ').trim())
    .replace(/^["'“”‘’`]+/, '')
    .replace(/["'“”‘’`]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.,;:!\-–—…]+$/, '')
    .trim()

  return clipWords(cleaned === '' ? 'Working on a task' : upperFirst(cleaned), max)
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const SKIPPED_SEGMENT =
  /^(?:cd|pushd|popd|chdir|sl|set-location|export|set|setlocal|source|\.|unset|\$env:\S*)(?:\s|$)/i

const READ_COMMANDS = new Set([
  'cat',
  'ls',
  'dir',
  'head',
  'tail',
  'type',
  'less',
  'more',
  'get-content',
  'get-childitem',
  'gci',
  'tree',
  'wc',
  'stat',
  'file',
  'pwd',
])

const SEARCH_COMMANDS = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ag',
  'fd',
  'find',
  'findstr',
  'select-string',
])

const PASSIVE_COMMANDS = new Set([...READ_COMMANDS, ...SEARCH_COMMANDS, 'echo', 'printf', 'sed', 'awk', 'which', 'where', 'sort', 'cut', 'diff'])

/** The tokens of the first command in a chain that is not a `cd` or an env assignment. */
const leadTokens = (command: string): string[] => {
  const segments = command.split(/&&|\|\||;|\||\n/).map(s => s.trim().replace(/^\(+/, '').trim())
  const pick = segments.find(s => s !== '' && !SKIPPED_SEGMENT.test(s)) ?? segments.find(s => s !== '') ?? ''
  let rest = pick
  for (let i = 0; i < 6; i++) {
    const next = rest
      .replace(/^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/, '')
      .replace(/^(?:sudo|time|command|call|exec|nohup)\s+/i, '')
      .replace(/^&\s+/, '')
    if (next === rest) {
      break
    }
    rest = next
  }

  return rest.split(/\s+/).filter(t => t !== '')
}

const commandWord = (tokens: readonly string[]): string =>
  baseName(tokens[0] ?? '')
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|ps1)$/, '')

/** What kind of work a shell command does, judged by its first real command. */
export const classifyCommand = (command: string): CommandClass => {
  const tokens = leadTokens(str(command))
  const first = commandWord(tokens)
  if (first === '' || PASSIVE_COMMANDS.has(first)) {
    return 'other'
  }
  if (first === 'git') {
    return 'git'
  }

  const head = tokens.slice(0, 8).join(' ')
  const has = (re: RegExp): boolean => re.test(head)

  if (
    has(/\b(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?test\b/i) ||
    has(/\b(?:pytest|py\.test|jest|vitest|mocha)\b/i) ||
    has(/-m\s+(?:pytest|unittest)\b/i) ||
    has(/\b(?:go|cargo|dotnet)\s+test\b/i) ||
    has(/\bclaude\s+plugin\s+test\b/i)
  ) {
    return 'test'
  }
  if (
    has(/\btsc\b/i) ||
    has(/\b(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?build\b/i) ||
    has(/\b(?:cargo|dotnet|go)\s+(?:build|check)\b/i) ||
    has(/\bmake\b/i) ||
    has(/\b(?:webpack|mypy)\b/i) ||
    has(/\b(?:vite|next)\s+build\b/i) ||
    has(/\bclaude\s+plugin\s+validate\b/i)
  ) {
    return 'build'
  }
  if (has(/\b(?:eslint|ruff|prettier|flake8|pylint)\b/i)) {
    return 'lint'
  }
  if (
    has(/\bpip3?\s+install\b/i) ||
    has(/-m\s+pip\s+install\b/i) ||
    has(/\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci)\b/i)
  ) {
    return 'install'
  }

  return 'other'
}

const gitAction = (command: string): 'commit' | 'push' | 'other' => {
  const tokens = leadTokens(command).slice(1, 5)
  if (tokens.includes('commit')) {
    return 'commit'
  }

  return tokens.includes('push') ? 'push' : 'other'
}

const describeShell = (command: string): string => {
  const trimmed = command.replace(/\s+/g, ' ').trim()
  if (trimmed === '') {
    return 'Running a command'
  }

  switch (classifyCommand(trimmed)) {
    case 'test':
      return 'Running the tests'
    case 'build':
      return 'Building / type-checking'
    case 'lint':
      return 'Checking code style'
    case 'install':
      return 'Installing packages'
    case 'git': {
      const action = gitAction(trimmed)

      return action === 'commit' ? 'Committing changes' : action === 'push' ? 'Pushing changes' : 'Checking git'
    }
    default: {
      const first = commandWord(leadTokens(trimmed))
      if (SEARCH_COMMANDS.has(first)) {
        return 'Searching files'
      }
      if (READ_COMMANDS.has(first)) {
        return 'Looking at files'
      }

      return `Running: ${clipWords(trimmed, 30)}`
    }
  }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const withArticle = (noun: string): string => (/^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`)

const hostOf = (url: string): string => {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(url.trim())

  return (m?.[1] ?? '').replace(/^www\./i, '')
}

const quoted = (text: string, max: number): string => `"${clipWords(text.replace(/\s+/g, ' ').trim(), max)}"`

const rawAction = (tool: string, input: Input): string => {
  const path = baseName(str(input.file_path) || str(input.notebook_path) || str(input.path))

  switch (tool) {
    case 'Read':
      return path === '' ? 'Reading a file' : `Reading ${path}`
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return path === '' ? 'Editing a file' : `Editing ${path}`
    case 'Write':
      return path === '' ? 'Writing a file' : `Writing ${path}`
    case 'Grep': {
      const pattern = str(input.pattern).trim()

      return pattern === '' ? 'Searching the code' : `Searching code for ${quoted(pattern, 22)}`
    }
    case 'Glob': {
      const pattern = str(input.pattern).trim()

      return pattern === '' ? 'Finding files' : `Finding files like ${clipWords(pattern, 24)}`
    }
    case 'WebSearch': {
      const query = str(input.query).trim()

      return query === '' ? 'Searching the web' : `Searching the web for ${quoted(query, 22)}`
    }
    case 'WebFetch': {
      const host = hostOf(str(input.url))

      return host === '' ? 'Reading a web page' : `Reading a web page (${clipWords(host, 24)})`
    }
    case 'Agent':
    case 'Task': {
      const type = str(input.subagent_type).trim()
      if (type.toLowerCase() === 'fork') {
        return 'Starting a side task'
      }

      return `Handing work to ${withArticle(roleName(type))}`
    }
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return 'Updating the task list'
    case 'TaskGet':
    case 'TaskList':
      return 'Checking the task list'
    case 'TaskStop':
      return 'Stopping a background task'
    case 'Bash':
    case 'PowerShell':
      return describeShell(str(input.command))
    case 'Skill': {
      const skill = str(input.skill).trim()

      return skill === '' ? 'Using a skill' : `Using the ${clipWords(titleCase(skill.split(':').pop() ?? ''), 24)} skill`
    }
    case 'Workflow':
      return 'Running a workflow'
    case 'AskUserQuestion':
      return 'Asking you a question'
    case 'ToolSearch':
      return 'Looking up tools'
    case 'EnterPlanMode':
      return 'Planning the approach'
    case 'ExitPlanMode':
      return 'Presenting a plan'
    case 'Monitor':
      return 'Watching a background process'
    case 'SendMessage':
      return 'Messaging another agent'
    case 'ScheduleWakeup':
      return 'Scheduling a check-in'
    case 'LSP':
      return 'Checking code definitions'
    default:
      break
  }

  if (tool === 'mcp__agent-dock__note_finding') {
    return 'Noting a finding'
  }

  if (tool.startsWith('mcp__')) {
    const server = (tool.split('__')[1] ?? '').replace(/[-_]+/g, ' ').trim()

    return server === '' ? 'Using an extra tool' : `Using the ${server} tool`
  }

  return 'Working...'
}

/** What a tool call is doing, in a few plain words ("Reading main.ts"). */
export const describeAction = (tool: string, input: Readonly<Record<string, unknown>>): string =>
  clipWords(rawAction(str(tool), asInput(input)), MAX_ACTION)

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

const NOTE_KINDS: readonly FindingKind[] = ['assumption', 'design', 'surprise', 'risk', 'idea']

/** Longest note kept, in characters: a finding is one sentence, not a report. */
const MAX_NOTE_CHARS = 200

/**
 * A finding from Claude's note_finding call (`{ kind, text }`), or null when the
 * text is empty. An unknown kind counts as a surprise; markdown and line breaks
 * are flattened and the text is clipped to one readable sentence. The key is the
 * text itself, so noting the same thing again moves it to the top, not twice.
 */
export const findingFromNote = (input: Readonly<Record<string, unknown>>): FindingDraft | null => {
  const args = asInput(input)
  const raw = str(args.kind).trim().toLowerCase()
  const kind = NOTE_KINDS.find(k => k === raw) ?? 'surprise'
  const plain = stripInline(str(args.text).replace(/\s*[\r\n]+\s*/g, ' ')).replace(/\s+/g, ' ').trim()
  const text = upperFirst(clipWords(plain.replace(/[\s:;,]+$/, ''), MAX_NOTE_CHARS))
  if (wordCount(text) < 2) {
    return null
  }

  return { kind, key: `note:${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`, text }
}

/**
 * `list` with `draft` as its newest entry. An older entry with the same key is
 * replaced (so repeats update instead of piling up); only the newest `cap` stay.
 */
export const mergeFindings = (
  list: readonly Finding[],
  draft: FindingDraft,
  at: number,
  cap: number,
): Finding[] => {
  const kept = list.filter(f => f.id !== draft.key)
  const merged = [...kept, { id: draft.key, kind: draft.kind, text: draft.text, at }]
  const limit = Math.floor(cap)

  return limit > 0 ? merged.slice(-limit) : []
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0

/** "Read 12 files, searched 5 times, ran 3 commands" (errors are not news); '' when nothing happened. */
export const statsLine = (stats: Stats): string => {
  const s = asInput(stats)
  const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`
  const parts: string[] = []
  const reads = count(s.reads)
  const searches = count(s.searches)
  const edits = count(s.edits)
  const commands = count(s.commands)

  if (reads > 0) {
    parts.push(`read ${plural(reads, 'file', 'files')}`)
  }
  if (searches > 0) {
    parts.push(`searched ${plural(searches, 'time', 'times')}`)
  }
  if (edits > 0) {
    parts.push(`made ${plural(edits, 'edit', 'edits')}`)
  }
  if (commands > 0) {
    parts.push(`ran ${plural(commands, 'command', 'commands')}`)
  }

  return parts.length === 0 ? '' : upperFirst(parts.join(', '))
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

const MODEL_FAMILIES: Readonly<Record<string, string>> = {
  haiku: 'Haiku',
  sonnet: 'Sonnet',
  opus: 'Opus',
  fable: 'Fable',
}

/**
 * A readable model name from an id or alias: 'claude-haiku-5-5' -> 'Haiku 5.5',
 * 'claude-3-5-haiku-20241022' -> 'Haiku 3.5', 'opus' -> 'Opus'. A trailing
 * [1m] adds ' (1M context)'; 'inherit' and empty give ''.
 */
export const modelName = (model: string | undefined): string => {
  let id = str(model).trim().toLowerCase()
  if (id === '' || id === 'inherit') {
    return ''
  }

  let suffix = ''
  const long = /\s*\[1m\]$/.exec(id)
  if (long !== null) {
    suffix = ' (1M context)'
    id = id.slice(0, long.index).trim()
  }

  id = id
    .replace(/^.*[/]/, '')
    .replace(/^.*\banthropic\./, '')
    .replace(/@[\w-]*$/, '')
    .replace(/-v\d+(?::\d+)?$/, '')
    .replace(/-(?:\d{8}|latest)$/, '')
    .replace(/^claude[-_]/, '')
  const tokens = id.split(/[\s_-]+/).filter(t => t !== '')
  if (tokens.length === 0) {
    return ''
  }

  const family = tokens.find(t => MODEL_FAMILIES[t] !== undefined)
  if (family !== undefined) {
    const version = tokens.filter(t => /^\d{1,2}$/.test(t)).join('.')

    return `${MODEL_FAMILIES[family]}${version === '' ? '' : ` ${version}`}${suffix}`
  }

  return `${tokens.map(t => upperFirst(t)).join(' ')}${suffix}`
}
