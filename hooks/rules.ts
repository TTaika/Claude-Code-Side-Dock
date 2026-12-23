// Pure: the standing rules the user gave in chat ("use at most 30% of the
// GPU"), as Claude records them with its chat_rule tool. No `$`, no clock.

/** Rules kept. Past this Claude is told so: a rule is never dropped silently. */
export const MAX_RULES = 40
const MAX_CHARS = 200

export type RuleChange = { rules: string[]; said: string } | { problem: string }

const tidy = (raw: unknown): string => {
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : ''

  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}…` : text
}

const fold = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}%]+/gu, ' ').trim()

/** "1. ...\n2. ..." as Claude reads the list. */
export const numbered = (rules: readonly string[]): string =>
  rules.length === 0 ? '(no rules)' : rules.map((r, i) => `${i + 1}. ${r}`).join('\n')

/** The list after one chat_rule call: `{ action: add | change | remove, text?, number? }`. */
export const changeRules = (
  rules: readonly string[],
  input: Readonly<Record<string, unknown>>,
): RuleChange => {
  const { action } = input
  const text = tidy(input.text)
  const at = Number(input.number) - 1
  const isListed = Number.isInteger(at) && at >= 0 && at < rules.length

  if (action !== 'add' && action !== 'change' && action !== 'remove') {
    return { problem: '`action` must be add, change or remove.' }
  }
  if (action !== 'add' && !isListed) {
    return { problem: `Give the \`number\` of a listed rule. The list now:\n${numbered(rules)}` }
  }
  if (action === 'remove') {
    return { rules: rules.filter((_, i) => i !== at), said: 'Removed.' }
  }
  if (text === '') {
    return { problem: 'Give the rule as one short sentence in `text`.' }
  }
  if (action === 'change') {
    return { rules: rules.map((r, i) => (i === at ? text : r)), said: 'Changed.' }
  }
  if (rules.some(r => fold(r) === fold(text))) {
    return { rules: [...rules], said: 'Already listed.' }
  }
  if (rules.length >= MAX_RULES) {
    return { problem: `The list is full (${MAX_RULES}). Merge or remove rules first:\n${numbered(rules)}` }
  }

  return { rules: [...rules, text], said: 'Added.' }
}

const REMINDER_START = 'Standing rules the user gave earlier in this conversation, still in force'

/** What Claude is reminded of once a compaction has summarized the chat the rules were given in. */
export const rulesReminder = (rules: readonly string[]): string =>
  `${REMINDER_START} (the RULES list in their side panel):\n${numbered(rules)}`

/** The conversation after a compaction with one current reminder right behind the summary; none without rules. */
export const withReminder = <T extends { text?: unknown }>(
  messages: readonly T[],
  rules: readonly string[],
  build: (text: string) => T,
): T[] => {
  const kept = messages.filter(m => !(typeof m.text === 'string' && m.text.startsWith(REMINDER_START)))

  return rules.length === 0 ? kept : [...kept.slice(0, 1), build(rulesReminder(rules)), ...kept.slice(1)]
}

const RULE_REF = /\brules?\s+#?(\d{1,2})(?!\d)/gi

/** The rules a prompt mentions as "rule 2" or "rule #2", and the prompt without those mentions. */
export const ruleRefs = (text: string, count: number): { nums: number[]; rest: string } => {
  const nums = [...text.matchAll(RULE_REF)].map(m => Number(m[1])).filter(n => n >= 1 && n <= count)

  return { nums: [...new Set(nums)], rest: text.replace(RULE_REF, ' ') }
}

/** The hidden note that says which rules those numbers are; undefined when none. */
export const ruleContext = (nums: readonly number[], rules: readonly string[]): string | undefined =>
  nums.length === 0
    ? undefined
    : `The user numbers the RULES list in their side panel. In this message: ${nums
        .map(n => `rule ${n} = "${rules[n - 1] ?? ''}"`)
        .join('; ')}.`
