import type { AgentInfo } from 'claude-code'

type Given = Pick<AgentInfo, 'id' | 'type' | 'description' | 'status'>

/** A whole AgentInfo, as `$.agent.list()` returns it, from the fields a test cares about. */
export const agent = (given: Given): AgentInfo => ({
  kind: 'local_agent',
  taskStatus: given.status === 'waiting' || given.status === 'idle' ? 'completed' : given.status,
  label: given.description,
  hasRow: true,
  startTime: 0,
  cwd: 'C:/work',
  tokenCount: 0,
  tokenSamples: [],
  ...given,
})
