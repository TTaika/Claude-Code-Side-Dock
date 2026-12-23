export type TodoStatus = 'pending' | 'in_progress' | 'completed'

export type TodoItem = {
  id: string
  content: string
  activeForm: string
  status: TodoStatus
}

/** What one agent loop (a subagent, or the main loop) last did. */
export type Activity = {
  /** `$.clock.now()` when it was first seen running; 0 for the main loop. */
  startedAt: number
  /** Set once the agent's status is an ended one, cleared if it runs again. */
  endedAt?: number
  lastTool?: string
  lastDetail?: string
  tools: number
  /** The model the agent runs on, as `agent.spawn` resolved it (an id such as 'claude-haiku-5-5', or an alias). */
  model?: string
}

/**
 * What Claude noticed: an assumption it made where the ask left a gap, a sign the
 * app should be built differently, something surprising in the code, a risk or
 * limit of the chosen approach, or a follow-up worth doing.
 */
export type FindingKind = 'assumption' | 'design' | 'surprise' | 'risk' | 'idea'

/** One plain-English insight Claude recorded for the user, newest shown first. */
export type Finding = {
  id: string
  kind: FindingKind
  text: string
  /** `$.clock.now()` when it was recorded. */
  at: number
}

/** A snapshot row of `$.agent.list()`, polled by the timer so drawing never calls out. */
export type AgentRow = {
  id: string
  type: string
  description: string
  status: string
}

/** Running counts for the "stats" finding: what the main agent has done so far this turn. */
export type Stats = {
  reads: number
  searches: number
  edits: number
  commands: number
  failures: number
}

export type TabId = 'main' | 'rules' | 'files' | 'usage'

/** A file Claude's file tools touched; edits made by shell commands are not seen. */
export type FileEntry = { path: string; reads: number; edits: number }

/** What `$.session.usage()` last said, for the Usage tab. */
export type Usage = {
  usd: number | null
  tokens: number | null
  window: number
  startedAt: number
  limits: { kind: string; percent: number; resetsAt?: string }[]
}

declare module 'claude-code' {
  interface PluginState {
    'agent-dock': {
      /** Insights Claude recorded with its note_finding tool, oldest first, capped; the pane shows the newest. */
      findings: Finding[]
      stats: Stats
      /** Latest `$.agent.list()` snapshot (polled once a second while active). */
      agentRows: AgentRow[]
      /** Context window fill, 0 to 100; null until known. */
      ctxPercent: number | null
      /** A celebration/alarm flash lasts until this `$.clock.now()` time. */
      flashUntil: number
      flashKind: 'done' | 'fail' | null
      /** The model's current plan: TodoWrite's list, or the Task* tools'. */
      todos: TodoItem[]
      /** When the plan began (first non-empty list, or a fresh list after a finished one). */
      planStartedAt: number | null
      /** One timestamp per completed item, in order: what the ETA is made of. */
      todoTimes: number[]
      /** The main loop's last tool call. */
      main: Activity
      /** Subagent activity by agent id (statuses come from `$.agent.list()`). */
      agents: Record<string, Activity>
      isTurnRunning: boolean
      turnTitle: string
      turnStartedAt: number | null
      turnEndedAt: number | null
      /**
       * Durations (ms) of the last few finished main turns, oldest first, at most 8:
       * the basis of the "typical turn" time estimate when there is no task list.
       */
      turnHistory: number[]
      /** The newest local dev-server address seen in command output (what "Open app" opens); null until one shows. */
      appUrl: string | null
      /** The tab chosen at the top of the pane. */
      tab: TabId
      /** Standing rules the user gave in chat, as Claude recorded them, oldest first. */
      rules: string[]
      /** Files read or changed this session, latest touched last, at most 200. */
      files: FileEntry[]
      usage: Usage | null
    }
  }
}
