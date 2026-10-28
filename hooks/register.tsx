import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Register, Timer } from 'claude-code'

import type { Activity, Stats, TodoItem } from '../types'
import {
  beepCommands,
  findAppUrl,
  isOpenable,
  openerCommands,
  osOf,
  parsePicked,
  pickedSummary,
  findRefs,
  pickerCommands,
  refContext,
  shouldBeep,
  toMentions,
} from './actions'
import { ANIM_STEP, BLACK, FRAME_MS } from './fx'
import { toRaster } from './grid'
import { CTX_CRIT, CTX_WARN, layout, layoutWithRefs } from './layout'
import type { HelperInfo, Model, Size } from './layout'
import {
  EMPTY_ACTIVITY,
  applyTodos,
  asTodoStatus,
  clip,
  countDone,
  fmtDuration,
  pruneAgents,
} from './logic'
import {
  describeAction,
  findingFromNote,
  friendlyTask,
  mergeFindings,
  roleName,
} from './humanize'
import type { FindingDraft } from './humanize'

const PANE = 'agent-dock'
const RASTER_KEY = 'dock'
const ALERT_MS = 60_000
const FLASH_MS = 4000
const HISTORY_MIN_MS = 3000
const MAX_HISTORY = 8
const MAX_FINDINGS = 30
/** Frames per slow cadence: about once a second at FRAME_MS = 33. */
const SLOW_EVERY = 30
/** Frames between clock refreshes, so the derived time cannot drift far from the real one. */
const CLOCK_EVERY = 10
const MIN_COLUMNS = 24
const MAX_COLUMNS = 512
const MAX_ROWS = 256
const LIVE = new Set(['pending', 'running', 'waiting'])
/** The helpers that keep the frame timer awake: a waiting one (held for a task or an approval) can sit for hours without moving. */
const BUSY = new Set(['pending', 'running'])
const ENDED = new Set(['completed', 'failed', 'killed'])
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const SEARCH_TOOLS = new Set(['Grep', 'Glob', 'WebSearch', 'WebFetch'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const EMPTY_STATS: Stats = { reads: 0, searches: 0, edits: 0, commands: 0, failures: 0 }

const todos = atom({ plugin: 'agent-dock', key: 'todos' } as const, [])
const planStartedAt = atom({ plugin: 'agent-dock', key: 'planStartedAt' } as const, null)
const todoTimes = atom({ plugin: 'agent-dock', key: 'todoTimes' } as const, [])
const main = atom({ plugin: 'agent-dock', key: 'main' } as const, EMPTY_ACTIVITY)
const agents = atom({ plugin: 'agent-dock', key: 'agents' } as const, {})
const isTurnRunning = atom({ plugin: 'agent-dock', key: 'isTurnRunning' } as const, false)
const turnTitle = atom({ plugin: 'agent-dock', key: 'turnTitle' } as const, '')
const turnStartedAt = atom({ plugin: 'agent-dock', key: 'turnStartedAt' } as const, null)
const turnEndedAt = atom({ plugin: 'agent-dock', key: 'turnEndedAt' } as const, null)
const turnHistory = atom({ plugin: 'agent-dock', key: 'turnHistory' } as const, [])
const findings = atom({ plugin: 'agent-dock', key: 'findings' } as const, [])
const stats = atom({ plugin: 'agent-dock', key: 'stats' } as const, EMPTY_STATS)
const agentRows = atom({ plugin: 'agent-dock', key: 'agentRows' } as const, [])
const ctxPercent = atom({ plugin: 'agent-dock', key: 'ctxPercent' } as const, null)
const flashUntil = atom({ plugin: 'agent-dock', key: 'flashUntil' } as const, 0)
const flashKind = atom({ plugin: 'agent-dock', key: 'flashKind' } as const, null)
const appUrl = atom({ plugin: 'agent-dock', key: 'appUrl' } as const, null)

/** Rows under the pane's text kept for the Add files / Open app row and a gap; Compact adds one more. */
const BUTTON_ROWS = 2
/** Tools whose output can show a dev server's address. */
const SERVER_OUTPUT_TOOLS = new Set(['Bash', 'PowerShell', 'BashOutput', 'Monitor', 'TaskOutput'])
const PAGE_FILES = ['index.html', 'dist/index.html', 'build/index.html', 'public/index.html']

/** The tool Claude records a finding with; KEY FINDINGS shows nothing else. */
const NOTE_NAME = 'note_finding'
const NOTE_TOOL = `mcp__agent-dock__${NOTE_NAME}`
/** Matches NOTE_TOOL; a RegExp because the engine's tool names are typed from the last load. */
const NOTE_MATCH = /^mcp__agent-dock__note_finding$/
const NOTE_SPEC = {
  name: NOTE_NAME,
  description:
    "Records one key finding in the user's side panel (KEY FINDINGS). Use it for what the user would want to " +
    'know even if they skip your final answer: an assumption you made where the request left a gap, a sign the ' +
    'app should be built or structured differently, something surprising you discovered about the code, a risk ' +
    'or limitation of the approach, or a follow-up worth doing. Never for routine progress, tool errors, test ' +
    'results or which files changed.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['assumption', 'design', 'surprise', 'risk', 'idea'],
        description:
          'assumption: you guessed at something the user did not specify. design: the app should be developed ' +
          'or structured differently. surprise: something unexpected about the code or data. risk: a limitation ' +
          'or danger in what was done. idea: a worthwhile next step.',
      },
      text: {
        type: 'string',
        description:
          'One plain sentence, at most 20 words, for the user (not a log line), naming the concrete thing: ' +
          '"Assumed race times are local Finnish time; nothing in the data says so."',
      },
    },
    required: ['kind', 'text'],
  },
  isDeferred: false,
} as const
const NOTE_SECTION = {
  id: 'agent-dock:findings',
  scope: 'session',
  text: [
    '# Key findings',
    `The user watches a KEY FINDINGS list in a side panel. Call ${NOTE_TOOL} as soon as you notice something they ` +
      'would want to know about their project, not at the end:',
    '- an assumption or guess you made because the request or code left it open',
    '- a sign the app should be developed, structured or modelled differently',
    '- something surprising about the code, data or behaviour (dead code, a hidden constraint, an inconsistency)',
    '- a risk or limitation of the approach taken, or a follow-up worth doing',
    'Most tasks warrant zero to three findings; skip the call when there is nothing worth the user’s attention. ' +
      'Never note routine progress, tool or command errors you worked around, test or build results, or the ' +
      'list of files changed. The list numbers its lines; "#2" in a later prompt refers to finding 2.',
  ].join('\n'),
} as const

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const asString = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Friendly status word for a helper row, with its age where that helps. */
const statusWords = (status: string, took: string): string => {
  switch (status) {
    case 'running':
      return `working ${took}`
    case 'pending':
      return 'starting'
    case 'waiting':
      return 'waiting'
    case 'completed':
      return `done in ${took}`
    case 'failed':
      return 'failed'
    case 'killed':
      return 'stopped'
    default:
      return 'idle'
  }
}

async function savePlan($: EngineInterface, next: readonly TodoItem[]) {
  const now = await $.clock.now()
  const plan = applyTodos(
    {
      todos: await read($, todos),
      planStartedAt: await read($, planStartedAt),
      todoTimes: await read($, todoTimes),
    },
    next,
    now,
  )
  await update($, todos, () => plan.todos)
  await update($, planStartedAt, () => plan.planStartedAt)
  await update($, todoTimes, () => plan.todoTimes)
}

/** Runs the first command that starts (a missing program rejects, so the next is tried); its stdout, or undefined if none started. */
async function runFirst(
  $: EngineInterface,
  commands: readonly (readonly string[])[],
  cwd: string,
): Promise<string | undefined> {
  for (const argv of commands) {
    try {
      const done = await $.process.run(argv, { cwd, timeoutMs: 600_000 })

      return done.stdout
    } catch {
      // not installed or would not start: try the next one
    }
  }

  return undefined
}

/** Two short beeps; silent (never an error) where the system has no way to play them. */
async function beepBeep($: EngineInterface): Promise<void> {
  try {
    const cwd = await $.session.cwd()
    await runFirst($, beepCommands(osOf(cwd)), cwd)
  } catch {
    // the alert is a nicety
  }
}

/** "Compact now" button: runs /compact as if typed. */
async function compactNow($: EngineInterface): Promise<void> {
  try {
    $.ui.toast('Compacting the conversation...')
    await $.command.run({ command: 'compact' })
  } catch {
    $.ui.toast('Could not start /compact. Type /compact yourself.')
  }
}

/** Context warnings already given (0 none, 1 warn, 2 critical), so each is raised once until compaction. */
let ctxWarned = 0

/** "Add files" button: a native file dialog; the chosen files go into the prompt as @-references. */
async function pickFiles($: EngineInterface): Promise<void> {
  try {
    const cwd = await $.session.cwd()
    const os = osOf(cwd)
    $.ui.toast('Choose files in the window that opens (it may be behind this one).')
    const out = await runFirst($, pickerCommands(os), cwd)
    if (out === undefined) {
      $.ui.toast('Could not open a file picker on this system.')

      return
    }
    const picked = parsePicked(out)
    if (picked.length === 0) {
      return
    }
    const filled = await $.prompt.fill({ text: toMentions(picked, cwd, os), mode: 'insert' })
    $.ui.toast(filled.isFilled ? pickedSummary(picked.length) : 'Could not write to the prompt right now.')
  } catch {
    $.ui.toast('The file picker failed.')
  }
}

/** "Open app" button: the dev server address seen in command output, else a page file in the project. */
async function openApp($: EngineInterface): Promise<void> {
  try {
    const cwd = await $.session.cwd()
    const os = osOf(cwd)
    let target: string | null = await read($, appUrl)
    if (target === null) {
      const base = cwd.replace(/[\\/]+$/, '')
      for (const name of PAGE_FILES) {
        const path = os === 'windows' ? `${base}\\${name.replace(/\//g, '\\')}` : `${base}/${name}`
        if (await $.fs.exists(path)) {
          target = path
          break
        }
      }
    }
    if (target === null || !isOpenable(target)) {
      $.ui.toast('No app found yet. Start your dev server and it will show up here.')

      return
    }
    const out = await runFirst($, openerCommands(target, os), cwd)
    $.ui.toast(out === undefined ? 'Could not open the app on this system.' : `Opened ${target}`)
  } catch {
    $.ui.toast('Could not open the app.')
  }
}

async function addFinding($: EngineInterface, draft: FindingDraft) {
  const at = await $.clock.now()
  await update($, findings, list => mergeFindings(list, draft, at, MAX_FINDINGS))
}

/**
 * One snapshot of the helpers (`$.agent.list()`) and the context fill, written
 * to atoms so drawing never calls out; also stamps when agents ended and
 * notifies for long ones. Returns whether any helper is still pending or running.
 */
async function pollAgents($: EngineInterface): Promise<boolean> {
  const now = await $.clock.now()
  let list: readonly AgentInfo[] | null = null
  try {
    list = await $.agent.list()
  } catch {
    list = null
  }

  let isLive = false
  if (list === null) {
    isLive = (await read($, agentRows)).some(a => BUSY.has(a.status))
  } else {
    const rows = list.map(a => ({ id: a.id, type: a.type, description: a.description, status: a.status }))
    isLive = rows.some(a => BUSY.has(a.status))
    const before = await read($, agentRows)
    if (JSON.stringify(before) !== JSON.stringify(rows)) {
      await update($, agentRows, () => rows)
    }

    const known = await read($, agents)
    const fixes = list.filter(a => {
      const seen = known[a.id]
      if (LIVE.has(a.status)) {
        return seen === undefined || seen.endedAt !== undefined
      }

      return ENDED.has(a.status) && seen?.endedAt === undefined
    })
    if (fixes.length > 0) {
      await update($, agents, current => {
        const out: Record<string, Activity> = { ...current }
        for (const a of fixes) {
          const seen = out[a.id] ?? { ...EMPTY_ACTIVITY, startedAt: now }
          out[a.id] = LIVE.has(a.status) ? { ...seen, endedAt: undefined } : { ...seen, endedAt: now }
        }

        return pruneAgents(out)
      })
      for (const a of fixes) {
        const seen = known[a.id]
        const took = seen === undefined ? 0 : now - seen.startedAt
        if (ENDED.has(a.status) && took >= ALERT_MS) {
          void $.ui
            .notify(
              `${roleName(a.type)}: ${friendlyTask(a.description, 60)} (${statusWords(a.status, fmtDuration(took))})`,
              { title: 'Helper finished' },
            )
            .catch(() => undefined)
        }
      }
    }
  }

  try {
    const usage = await $.session.usage()
    const raw = usage.context.percent
    const percent = typeof raw === 'number' && Number.isFinite(raw) ? raw : null
    if (percent !== (await read($, ctxPercent))) {
      await update($, ctxPercent, () => percent)
    }
    if (percent === null || percent < CTX_WARN - 10) {
      ctxWarned = 0
    } else {
      const level = percent >= CTX_CRIT ? 2 : percent >= CTX_WARN ? 1 : 0
      if (level > ctxWarned) {
        ctxWarned = level
        $.ui.toast(
          `Context is ${Math.round(percent)}% full. Press Compact now in the side pane (or run /compact).`,
        )
      }
    }
  } catch {
    // the context figure is a nicety; keep the last one
  }

  return isLive
}

/** Whether the model alone says the pane has something moving: a turn, a busy helper, a flash. */
const isModelActive = (model: Model, now: number): boolean =>
  model.isRunning ||
  model.helpers.some(h => BUSY.has(h.status)) ||
  (model.flashKind !== null && model.flashUntil > now)

/**
 * What the render hook and the frame timer share, per activation of the module
 * (a hot reload starts afresh). `beat` counts active frames; real time between
 * clock refreshes is derived from it so a frame never has to ask the engine.
 * `model`, `size` and `mounted` are what the render hook last drew: the Model
 * snapshot, the layout size and the mounted Raster size.
 */
type Dock = {
  isMainRunning: boolean
  hasLiveAgents: boolean
  flashEnd: number
  wasActive: boolean
  isBusy: boolean
  isShown: boolean
  beat: number
  nowBase: number
  nowBaseBeat: number
  timer: Timer | undefined
  model: Model | undefined
  size: Size | undefined
  mounted: Size | undefined
  lastCells: string
  /** The beat of the last redraw asked for after a denied blit. */
  denyBeat: number
  /** The finding texts as numbered on screen (index 0 is number 1): what "#3" in a prompt points at. */
  refs: readonly string[]
}

const newDock = (): Dock => ({
  isMainRunning: false,
  hasLiveAgents: false,
  flashEnd: 0,
  wasActive: false,
  isBusy: false,
  isShown: true,
  beat: 0,
  nowBase: 0,
  nowBaseBeat: 0,
  timer: undefined,
  model: undefined,
  size: undefined,
  mounted: undefined,
  lastCells: '',
  denyBeat: -SLOW_EVERY,
  refs: [],
})

const nowEst = (d: Dock): number => d.nowBase + (d.beat - d.nowBaseBeat) * FRAME_MS

/** Takes the engine's `now` as the time base; never moves the estimate backward. */
const resync = (d: Dock, now: number): void => {
  if (now >= nowEst(d)) {
    d.nowBase = now
    d.nowBaseBeat = d.beat
  }
}

/**
 * Composes one animation frame and blits it onto the mounted Raster. Identical
 * cells are not sent twice. A denied blit (closed pane, another size) stops the
 * painting and asks for a redraw, which mounts the pane afresh.
 */
async function paintFrame($: EngineInterface, d: Dock, now: number): Promise<void> {
  const { model, size, mounted } = d
  if (!d.isShown || model === undefined || size === undefined || mounted === undefined) {
    return
  }

  const cells = toRaster(layout(model, d.beat * ANIM_STEP, now, size), mounted.columns, mounted.rows)
  if (cells === d.lastCells) {
    return
  }

  d.lastCells = cells
  const result = await $.ui.blit({ requestId: PANE, key: RASTER_KEY, cells, columns: mounted.columns, rows: mounted.rows })
  if (result.deny !== undefined) {
    d.isShown = false
    d.lastCells = ''
    // at most one redraw request a second, so a denial that outlives a redraw cannot loop
    if (d.beat - d.denyBeat >= SLOW_EVERY) {
      d.denyBeat = d.beat
      $.ui.invalidate('ui.render')
    }
  }
}

/** Whether the pane is the one the surface shows; null when the engine cannot say. */
async function isPaneShown($: EngineInterface): Promise<boolean | null> {
  try {
    const panes = await $.ui.panes()

    return panes.some(p => p.id === PANE && p.isShown)
  } catch {
    return null
  }
}

/**
 * One frame. Idle (no turn, no busy helper, no flash) it paints one last frame
 * so the pane settles, then stops the timer: nothing wakes the sandbox while
 * idle. Active, it composes cells from the module snapshot and blits them with
 * no state reads or writes. Every CLOCK_EVERY-th frame refreshes the time base
 * and every SLOW_EVERY-th takes the once-a-second snapshot. At most one frame
 * runs at a time: a slow call makes the next frames skip, not pile up.
 */
async function frame($: EngineInterface, d: Dock): Promise<void> {
  if (d.isBusy) {
    return
  }

  d.isBusy = true
  try {
    if (!d.wasActive) {
      resync(d, await $.clock.now())
    }

    const est = nowEst(d)
    const isActive =
      d.isMainRunning ||
      d.hasLiveAgents ||
      d.flashEnd > est ||
      (d.isShown && d.model !== undefined && isModelActive(d.model, est))
    if (!isActive) {
      d.timer?.cancel()
      d.timer = undefined
      if (d.wasActive) {
        d.wasActive = false
        await paintFrame($, d, est)
      }

      return
    }

    d.wasActive = true
    d.beat += 1
    if (d.beat % CLOCK_EVERY === 0) {
      resync(d, await $.clock.now())
    }
    if (d.beat % SLOW_EVERY === 0) {
      d.hasLiveAgents = await pollAgents($)
      d.isShown = (await isPaneShown($)) ?? d.isShown
    }

    await paintFrame($, d, nowEst(d))
  } catch {
    // a dock bug must never reach the session
  } finally {
    d.isBusy = false
  }
}

/** Starts the frame timer unless it runs; activity edges call it, and a quiet frame stops it. */
function startFrames($: EngineInterface, d: Dock): void {
  if (d.timer === undefined) {
    d.timer = $.clock.every(FRAME_MS, () => {
      void frame($, d)
    })
  }
}

export const register: Register = on => {
  const d = newDock()
  let hasToasted = false

  on('session.start', async ($, e, next) => {
    try {
      d.isMainRunning = await read($, isTurnRunning)
      d.flashEnd = await read($, flashUntil)

      // Without the tool KEY FINDINGS just stays empty; the rest of the pane must still open.
      await $.tool.register(NOTE_SPEC).catch(() => undefined)

      await $.command.register({
        name: 'agent-dock',
        description: 'Toggle the side pane with the task, progress, helpers and key findings',
      })

      void $.ui.open({ id: PANE, title: 'Agents' }).then(opened => {
        if (!opened.isPlaced && !hasToasted) {
          hasToasted = true
          $.ui.toast(`agent-dock: pane not shown (${opened.reason}). Run /agent-dock.`)
        }
      })

      d.hasLiveAgents = await pollAgents($)
      const now = await $.clock.now()
      resync(d, now)
      if (d.isMainRunning || d.hasLiveAgents || d.flashEnd > now) {
        startFrames($, d)
      }
    } catch {
      // a dock bug must never reach the session; the next activity starts the timer
    }

    return next(e)
  })

  on('command.run', { command: 'agent-dock' }, async $ => {
    const isOpen = (await $.ui.panes()).some(p => p.id === PANE)
    if (isOpen) {
      await $.ui.close({ id: PANE })

      return { text: 'Agent dock closed.' }
    }
    await $.ui.open({ id: PANE, title: 'Agents' })

    return { text: 'Agent dock opened.' }
  })

  // Tells Claude what KEY FINDINGS is for, so it notes insights instead of the pane guessing at them.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (composed.sections.some(x => x.id === NOTE_SECTION.id)) {
      return composed
    }

    return { sections: [...composed.sections, NOTE_SECTION] }
  })

  // Recording a finding changes nothing outside the pane, so it never asks for permission.
  on('tool.check', { tool: NOTE_MATCH }, () => ({ decision: 'allow' }))

  on('tool.call', { tool: NOTE_MATCH }, async ($, e) => {
    try {
      const draft = findingFromNote(asRecord(e as unknown))
      if (draft === null) {
        return { deny: 'Nothing recorded: give the finding as one plain sentence in `text`.' }
      }
      await addFinding($, draft)

      return { result: 'Noted in KEY FINDINGS.' }
    } catch {
      return { result: 'Not recorded (the side panel had a problem); carry on.' }
    }
  })

  // "#3" or "finding 3" in a prompt points at that numbered line of KEY FINDINGS: the
  // model gets what it says as a hidden note, so the user never has to explain it.
  on('prompt.submit', async ($, e, next) => {
    try {
      const note = refContext(findRefs(e.text, d.refs.length), d.refs)
      if (note !== undefined) {
        return next({ ...e, context: [...(e.context ?? []), note] })
      }
    } catch {
      // a dock bug must never reach the session
    }

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    try {
      const now = await $.clock.now()
      resync(d, now)
      d.isMainRunning = true
      d.flashEnd = 0
      await update($, isTurnRunning, () => true)
      await update($, turnTitle, () => clip(asString(e.text), 120))
      await update($, turnStartedAt, () => now)
      await update($, turnEndedAt, () => null)
      await update($, main, () => EMPTY_ACTIVITY)
      await update($, stats, () => EMPTY_STATS)
      await update($, flashUntil, () => 0)
      await update($, flashKind, () => null)
      startFrames($, d)
    } catch {
      // a dock bug must never reach the session
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }

    try {
      const now = await $.clock.now()
      const startedAt = await read($, turnStartedAt)
      d.isMainRunning = false
      await update($, isTurnRunning, () => false)
      await update($, turnEndedAt, () => now)

      resync(d, now)

      const took = startedAt === null ? 0 : now - startedAt
      if (e.reason === 'answer' && took > HISTORY_MIN_MS) {
        await update($, turnHistory, past => [...past, took].slice(-MAX_HISTORY))
      }
      if (e.reason !== 'aborted') {
        d.flashEnd = now + FLASH_MS
        await update($, flashUntil, () => d.flashEnd)
        await update($, flashKind, () => (e.reason === 'answer' ? 'done' : 'fail'))
      }
      startFrames($, d)

      if (shouldBeep(took, e.reason)) {
        void beepBeep($)
      }
      await pollAgents($)

      if (e.reason === 'answer' && took >= ALERT_MS) {
        const list = await read($, todos)
        const plan = list.length > 0 ? `, ${countDone(list)}/${list.length} tasks` : ''
        void $.ui
          .notify(`Finished in ${fmtDuration(took)}${plan}`, { title: 'Claude Code' })
          .catch(() => undefined)
      }
    } catch {
      // a dock bug must never reach the session
    }

    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    try {
      if (result.deny === undefined && result.agentId !== undefined) {
        const id = result.agentId
        const now = await $.clock.now()
        const spawned = typeof result.model === 'string' && result.model !== '' ? result.model : undefined
        await update($, agents, current =>
          pruneAgents({ ...current, [id]: { ...EMPTY_ACTIVITY, startedAt: now, model: spawned } }),
        )
        await pollAgents($)
        d.hasLiveAgents = true
        startFrames($, d)
      }
    } catch {
      // a dock bug must never reach the session
    }

    return result
  })

  on('tool.call', async ($, e, next) => {
    const input = asRecord(e)
    const isMain = e.agentId === undefined

    try {
      if (e.tool === 'TodoWrite' && isMain) {
        const planned = e.todos.map((t, i) => ({
          id: String(i),
          content: t.content,
          activeForm: t.activeForm,
          status: asTodoStatus(t.status),
        }))
        await savePlan($, planned)
      }

      if (e.tool === 'TaskUpdate' && isMain) {
        const current = await read($, todos)
        const updated = current
          .map(t =>
            t.id !== e.taskId
              ? t
              : {
                  ...t,
                  content: e.subject ?? t.content,
                  activeForm: e.activeForm ?? t.activeForm,
                  status: e.status === undefined || e.status === 'deleted' ? t.status : asTodoStatus(e.status),
                },
          )
          .filter(t => !(t.id === e.taskId && e.status === 'deleted'))
        await savePlan($, updated)
      }

      const phrase = describeAction(e.tool, input)
      const now = await $.clock.now()
      if (isMain) {
        await update($, main, a => ({ ...a, lastTool: e.tool, lastDetail: phrase, tools: a.tools + 1 }))
      } else {
        const id = e.agentId ?? ''
        d.hasLiveAgents = true
        startFrames($, d)
        await update($, agents, current => {
          const seen = current[id] ?? { ...EMPTY_ACTIVITY, startedAt: now }

          return pruneAgents({
            ...current,
            [id]: { ...seen, lastTool: e.tool, lastDetail: phrase, tools: seen.tools + 1 },
          })
        })
      }
    } catch {
      // a dock bug must never reach the session
    }

    const ran = await next(e)

    try {
      if (e.tool === 'TaskCreate' && isMain && ran.deny === undefined) {
        const created = (ran.result as { task?: { id?: string; subject?: string } } | undefined)?.task
        if (created?.id !== undefined) {
          const current = await read($, todos)
          await savePlan($, [
            ...current,
            {
              id: created.id,
              content: created.subject ?? e.subject,
              activeForm: e.activeForm ?? created.subject ?? e.subject,
              status: 'pending',
            },
          ])
        }
      }

      if (ran.deny === undefined) {
        const text = asString(ran.text)
        const isRejected = ran.isError === true && /doesn't want to proceed|tool use was rejected/i.test(text)
        const isFailed = ran.isError === true && !isRejected
        const result = ran.isError === true ? {} : asRecord(ran.result)

        if (isMain && SERVER_OUTPUT_TOOLS.has(e.tool) && text.includes('://')) {
          const url = findAppUrl(text)
          if (url !== undefined) {
            await update($, appUrl, () => url)
          }
        }

        if (isMain) {
          const isUnchanged = e.tool === 'Read' && result.type === 'file_unchanged'
          await update($, stats, s => {
            if (isFailed) {
              return { ...s, failures: s.failures + 1, commands: s.commands + (SHELL_TOOLS.has(e.tool) ? 1 : 0) }
            }
            if (isRejected || ran.isError === true) {
              return s
            }
            if (e.tool === 'Read') {
              return isUnchanged ? s : { ...s, reads: s.reads + 1 }
            }
            if (SEARCH_TOOLS.has(e.tool)) {
              return { ...s, searches: s.searches + 1 }
            }
            if (EDIT_TOOLS.has(e.tool)) {
              return { ...s, edits: s.edits + 1 }
            }
            if (SHELL_TOOLS.has(e.tool)) {
              return { ...s, commands: s.commands + 1 }
            }

            return s
          })
        }
      }
    } catch {
      // a dock bug must never reach the session
    }

    return ran
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      try {
        d.isMainRunning = false
        d.hasLiveAgents = false
        d.flashEnd = 0
        await update($, todos, () => [])
        await update($, planStartedAt, () => null)
        await update($, todoTimes, () => [])
        await update($, main, () => EMPTY_ACTIVITY)
        await update($, agents, () => ({}))
        await update($, isTurnRunning, () => false)
        await update($, turnTitle, () => '')
        await update($, turnStartedAt, () => null)
        await update($, turnEndedAt, () => null)
        await update($, findings, () => [])
        await update($, stats, () => EMPTY_STATS)
        await update($, agentRows, () => [])
        await update($, ctxPercent, () => null)
        await update($, flashUntil, () => 0)
        await update($, flashKind, () => null)
      } catch {
        // a dock bug must never reach the session
      }
    }

    return next(e)
  })

  // Draws the pane once per data change or resize: reads every atom once, builds
  // the Model snapshot the frame timer animates from, and draws the Raster with
  // the current frame. It reads no animation counter, so the 30 fps motion never
  // re-runs it (the timer blits instead).
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    // Raster exists on the terminal surface only; any other surface keeps what the chain below draws.
    if (e.surface !== 'terminal') {
      return next(e)
    }

    const { Box, Button, Raster } = $.ui.resolve(e)
    const columns = Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, Math.floor(e.props.bodyColumns || 38)))
    const bodyRows = Math.min(MAX_ROWS, Math.max(1, Math.floor(e.props.scroll.bodyRows || 24)))
    const [list, running, startedAt, endedAt, title, mainNow, plan, times, history] = await Promise.all([
      read($, todos),
      read($, isTurnRunning),
      read($, turnStartedAt),
      read($, turnEndedAt),
      read($, turnTitle),
      read($, main),
      read($, planStartedAt),
      read($, todoTimes),
      read($, turnHistory),
    ])
    const [seenAgents, rows, ctx, found, counts, flashAt, flashAs] = await Promise.all([
      read($, agents),
      read($, agentRows),
      read($, ctxPercent),
      read($, findings),
      read($, stats),
      read($, flashUntil),
      read($, flashKind),
    ])

    // Read after the atoms, so the clock is no older than the data it times.
    const now = await $.clock.now()

    const helpers: HelperInfo[] = rows.map(a => {
      const seen = seenAgents[a.id]

      return {
        id: a.id,
        type: a.type,
        description: a.description,
        status: a.status,
        model: seen?.model,
        startedAt: seen?.startedAt,
        endedAt: seen?.endedAt,
        lastDetail: seen?.lastDetail,
      }
    })
    const snapshot: Model = {
      todos: list,
      planStartedAt: plan,
      todoTimes: times,
      isRunning: running,
      turnTitle: title,
      turnStartedAt: startedAt,
      turnEndedAt: endedAt,
      mainDetail: mainNow.lastDetail,
      helpers,
      ctxPercent: ctx,
      findings: found,
      stats: counts,
      flashUntil: flashAt,
      flashKind: flashAs,
      turnHistory: history,
    }

    const isCtxHigh = ctx !== null && ctx >= CTX_WARN
    const layoutSize: Size = { columns, rows: Math.max(1, bodyRows - BUTTON_ROWS - (isCtxHigh ? 1 : 0)) }
    const { lines, refs } = layoutWithRefs(snapshot, d.beat * ANIM_STEP, now, layoutSize)
    const lineCount = Math.min(MAX_ROWS, Math.max(1, lines.length))
    const cells = toRaster(lines, columns, lineCount)

    d.model = snapshot
    d.size = layoutSize
    d.mounted = { columns, rows: lineCount }
    d.lastCells = cells
    d.refs = refs.map(f => f.text)
    d.isShown = true
    resync(d, now)

    return (
      <Box flexDirection="column" width={columns} minHeight={bodyRows} backgroundColor={BLACK}>
        <Raster key={RASTER_KEY} columns={columns} rows={lineCount} cells={cells} />
        <Box flexGrow={1} />
        {isCtxHigh && (
          <Box flexDirection="row" backgroundColor={BLACK}>
            <Button key="compact" hotkey="c" variant="primary" onPress={() => void compactNow($)}>
              Compact now
            </Button>
          </Box>
        )}
        <Box flexDirection="row" columnGap={2} backgroundColor={BLACK}>
          <Button key="add-files" hotkey="f" variant="primary" onPress={() => void pickFiles($)}>
            Add files
          </Button>
          <Button key="open-app" hotkey="o" variant="primary" onPress={() => void openApp($)}>
            Open app
          </Button>
        </Box>
      </Box>
    )
  })
}
